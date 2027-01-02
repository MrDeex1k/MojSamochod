import CryptoKit
import ExpoModulesCore
import Foundation
import Security

// Keeps the device-bound keys of the local vault in native code. JavaScript only sees
// key states, file paths and plaintext digests; key bytes never cross the bridge.
public class LocalVaultModule: Module {
  public func definition() -> ModuleDefinition {
    Name("LocalVault")

    AsyncFunction("keyState") { () throws -> [String: String] in
      [
        "database": try VaultKeychain.state(.database).rawValue,
        "files": try VaultKeychain.state(.files).rawValue,
      ]
    }

    AsyncFunction("createKeys") { (kinds: [String]) in
      for name in kinds {
        guard let kind = VaultKeyKind(name: name) else { throw VaultArgumentException() }
        try VaultKeychain.create(kind)
      }
    }

    AsyncFunction("deleteKeys") {
      try VaultKeychain.deleteAll()
    }

    AsyncFunction("importFile") { (source: String, destination: String, maximumBytes: Int) -> [String: Any]? in
      let target = try VaultPaths.managedObject(destination)
      guard maximumBytes > 0, maximumBytes <= VaultFormat.maximumPlaintextBytes else {
        throw VaultArgumentException()
      }
      guard var plaintext = try readSource(source, limit: maximumBytes) else { return nil }
      defer { plaintext.resetBytes(in: 0..<plaintext.count) }
      let key = try VaultKeychain.fileKey()
      let envelope = try VaultFormat.seal(plaintext, key: key, name: target.lastPathComponent)
      try FileManager.default.createDirectory(at: VaultPaths.vault, withIntermediateDirectories: true)
      try excludeFromBackup(VaultPaths.vault)
      try VaultPaths.writeAtomically(envelope, to: target, protection: .completeFileProtectionUntilFirstUserAuthentication)
      return ["byteSize": plaintext.count, "sha256": hexDigest(plaintext)]
    }

    AsyncFunction("inspectFile") { (path: String) -> [String: Any]? in
      let source = try VaultPaths.managedObject(path)
      guard var plaintext = try openObject(source) else { return nil }
      defer { plaintext.resetBytes(in: 0..<plaintext.count) }
      return ["byteSize": plaintext.count, "sha256": hexDigest(plaintext)]
    }

    AsyncFunction("decryptFile") { (path: String, destination: String) -> Bool in
      let source = try VaultPaths.managedObject(path)
      let target = try VaultPaths.viewFile(destination)
      guard var plaintext = try openObject(source) else { return false }
      defer { plaintext.resetBytes(in: 0..<plaintext.count) }
      try VaultPaths.writeAtomically(plaintext, to: target, protection: .completeFileProtection)
      return true
    }

    AsyncFunction("excludeFromBackup") { (paths: [String]) in
      for path in paths {
        guard let url = URL(string: path), url.isFileURL,
          VaultPaths.isInsideApplicationData(url) else { throw VaultArgumentException() }
        guard FileManager.default.fileExists(atPath: url.path) else { continue }
        try excludeFromBackup(url)
      }
    }

    // The system photo picker leaves the selected original in the app's temporary directory.
    AsyncFunction("clearTemporaryFiles") {
      let manager = FileManager.default
      let entries = try manager.contentsOfDirectory(
        at: manager.temporaryDirectory,
        includingPropertiesForKeys: nil,
        options: [.skipsHiddenFiles]
      )
      var failure: Error?
      for entry in entries where !entry.lastPathComponent.hasPrefix("com.apple.") {
        do {
          try manager.removeItem(at: entry)
        } catch let error as CocoaError where error.code == .fileNoSuchFile {
          // The system may have removed the entry already; keep clearing the others.
        } catch let error as POSIXError where error.code == .ENOENT {
          // Same race surfaced as a POSIX error.
        } catch {
          failure = error
        }
      }
      if let failure { throw failure }
    }
  }
}

private func excludeFromBackup(_ url: URL) throws {
  var target = url
  var values = URLResourceValues()
  values.isExcludedFromBackup = true
  try target.setResourceValues(values)
}

/// Supplies the SQLCipher key to the patched expo-sqlite module through the Objective-C runtime.
/// The returned buffer contains the key as hexadecimal ASCII and is cleared by the caller.
@objc(MojeAutoDatabaseKeyProvider)
public final class MojeAutoDatabaseKeyProvider: NSObject {
  @objc public static func databaseKeyHex() -> NSMutableData? {
    guard var key = try? VaultKeychain.read(.database) else { return nil }
    defer { key.resetBytes(in: 0..<key.count) }
    let alphabet = Array("0123456789abcdef".utf8)
    let output = NSMutableData(length: key.count * 2)!
    let bytes = output.mutableBytes.assumingMemoryBound(to: UInt8.self)
    for (index, byte) in key.enumerated() {
      bytes[index * 2] = alphabet[Int(byte >> 4)]
      bytes[index * 2 + 1] = alphabet[Int(byte & 0x0f)]
    }
    return output
  }
}

enum VaultKeyKind: String {
  case database = "database-key-v1"
  case files = "file-key-v1"

  init?(name: String) {
    switch name {
    case "database": self = .database
    case "files": self = .files
    default: return nil
    }
  }
}

enum VaultKeyState: String {
  case present
  case absent
  case invalid
  case locked
}

final class VaultArgumentException: Exception {
  override var code: String { "ERR_VAULT_ARGUMENT" }
  override var reason: String { "The vault request is invalid" }
}

final class VaultKeyMissingException: Exception {
  override var code: String { "ERR_VAULT_KEY_MISSING" }
  override var reason: String { "The vault key is missing" }
}

final class VaultKeyInvalidException: Exception {
  override var code: String { "ERR_VAULT_KEY_INVALID" }
  override var reason: String { "The vault key is malformed" }
}

final class VaultLockedException: Exception {
  override var code: String { "ERR_VAULT_LOCKED" }
  override var reason: String { "The vault is unavailable until the device is unlocked" }
}

final class VaultKeychainException: GenericException<OSStatus> {
  override var code: String { "ERR_VAULT_KEYCHAIN" }
  override var reason: String { "The keychain rejected the vault request (\(param))" }
}

enum VaultKeychain {
  private static let service = "pl.jakubbatycki.mojeauto.vault"
  private static let keyLength = 32

  private static func query(_ kind: VaultKeyKind) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: kind.rawValue,
      kSecAttrSynchronizable as String: kCFBooleanFalse as Any,
      kSecUseDataProtectionKeychain as String: true,
    ]
  }

  /// Reports `invalid` only for a malformed key; a keychain failure that may pass is thrown so startup can be retried.
  static func state(_ kind: VaultKeyKind) throws -> VaultKeyState {
    do {
      var key = try read(kind)
      key.resetBytes(in: 0..<key.count)
      return .present
    } catch is VaultLockedException {
      return .locked
    } catch is VaultKeyMissingException {
      return .absent
    } catch is VaultKeyInvalidException {
      return .invalid
    }
  }

  static func read(_ kind: VaultKeyKind) throws -> Data {
    var request = query(kind)
    request[kSecReturnData as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: CFTypeRef?
    let status = SecItemCopyMatching(request as CFDictionary, &result)
    switch status {
    case errSecSuccess:
      guard let data = result as? Data, data.count == keyLength else { throw VaultKeyInvalidException() }
      return data
    case errSecItemNotFound:
      throw VaultKeyMissingException()
    case errSecInteractionNotAllowed:
      throw VaultLockedException()
    default:
      throw VaultKeychainException(status)
    }
  }

  /// Creates a key only when none exists. An existing key, even an unreadable one, is never replaced.
  static func create(_ kind: VaultKeyKind) throws {
    var bytes = [UInt8](repeating: 0, count: keyLength)
    defer { bytes.withUnsafeMutableBytes { _ = memset($0.baseAddress, 0, $0.count) } }
    guard SecRandomCopyBytes(kSecRandomDefault, keyLength, &bytes) == errSecSuccess else {
      throw VaultKeychainException(errSecAllocate)
    }
    var data = Data(bytes)
    defer { data.resetBytes(in: 0..<data.count) }
    var attributes = query(kind)
    attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    attributes[kSecValueData as String] = data
    let status = SecItemAdd(attributes as CFDictionary, nil)
    switch status {
    case errSecSuccess, errSecDuplicateItem: return
    case errSecInteractionNotAllowed: throw VaultLockedException()
    default: throw VaultKeychainException(status)
    }
  }

  static func deleteAll() throws {
    for kind in [VaultKeyKind.database, .files] {
      let status = SecItemDelete(query(kind) as CFDictionary)
      if status == errSecInteractionNotAllowed { throw VaultLockedException() }
      guard status == errSecSuccess || status == errSecItemNotFound else {
        throw VaultKeychainException(status)
      }
    }
  }

  static func fileKey() throws -> SymmetricKey {
    var data = try read(.files)
    defer { data.resetBytes(in: 0..<data.count) }
    return SymmetricKey(data: data)
  }
}

/// Version 1 envelope: "MAEF" | version | 12-byte nonce | AES-256-GCM ciphertext | 16-byte tag.
/// The header and the object name are authenticated, so a file cannot be swapped between records.
enum VaultFormat {
  static let magic = Data("MAEF".utf8)
  static let version: UInt8 = 1
  static let nonceLength = 12
  static let tagLength = 16
  static let headerLength = 4 + 1 + 12
  static let maximumPlaintextBytes = 32 * 1024 * 1024

  static func associatedData(header: Data, name: String) -> Data {
    header + Data("moje-auto.managed-file.v1:\(name)".utf8)
  }

  static func seal(_ plaintext: Data, key: SymmetricKey, name: String) throws -> Data {
    let nonce = AES.GCM.Nonce()
    let header = magic + Data([version]) + Data(nonce)
    let box = try AES.GCM.seal(plaintext, using: key, nonce: nonce, authenticating: associatedData(header: header, name: name))
    return header + box.ciphertext + box.tag
  }

  /// Returns nil for any malformed, truncated or tampered envelope before releasing plaintext.
  static func open(_ envelope: Data, key: SymmetricKey, name: String) -> Data? {
    guard envelope.count >= headerLength + tagLength,
      envelope.count <= headerLength + tagLength + maximumPlaintextBytes,
      envelope.prefix(4) == magic,
      envelope[envelope.startIndex + 4] == version else { return nil }
    let header = envelope.prefix(headerLength)
    let body = envelope.dropFirst(headerLength)
    guard let nonce = try? AES.GCM.Nonce(data: header.suffix(nonceLength)),
      let box = try? AES.GCM.SealedBox(nonce: nonce, ciphertext: body.dropLast(tagLength), tag: body.suffix(tagLength))
    else { return nil }
    return try? AES.GCM.open(box, using: key, authenticating: associatedData(header: Data(header), name: name))
  }
}

enum VaultPaths {
  static var documents: URL { FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0] }
  static var caches: URL { FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0] }
  static var vault: URL { documents.appendingPathComponent("vault", isDirectory: true) }
  static var view: URL { caches.appendingPathComponent("vault-view", isDirectory: true) }

  private static func canonical(_ url: URL) -> String {
    url.standardizedFileURL.resolvingSymlinksInPath().path
  }

  /// Accepts only `vault/staging/<name>` or `vault/objects/<name>`.
  static func managedObject(_ path: String) throws -> URL {
    guard let url = URL(string: path), url.isFileURL else { throw VaultArgumentException() }
    let parent = canonical(url.deletingLastPathComponent())
    guard [canonical(vault.appendingPathComponent("staging")), canonical(vault.appendingPathComponent("objects"))].contains(parent),
      !url.lastPathComponent.hasPrefix(".") else { throw VaultArgumentException() }
    return url
  }

  /// Accepts only files in a scope directory directly below the decrypted view cache.
  static func viewFile(_ path: String) throws -> URL {
    guard let url = URL(string: path), url.isFileURL else { throw VaultArgumentException() }
    let scope = url.deletingLastPathComponent()
    guard canonical(scope.deletingLastPathComponent()) == canonical(view),
      !url.lastPathComponent.hasPrefix(".") else { throw VaultArgumentException() }
    return url
  }

  static func isInsideApplicationData(_ url: URL) -> Bool {
    let path = canonical(url)
    return [canonical(documents), canonical(caches)].contains { path.hasPrefix($0 + "/") }
  }

  /// Writes through a private temporary file so an interruption never leaves a partial object.
  static func writeAtomically(_ data: Data, to target: URL, protection: Data.WritingOptions) throws {
    let directory = target.deletingLastPathComponent()
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let temporary = directory.appendingPathComponent(".\(UUID().uuidString).partial")
    do {
      try data.write(to: temporary, options: [.withoutOverwriting, protection])
      if FileManager.default.fileExists(atPath: target.path) {
        _ = try FileManager.default.replaceItemAt(target, withItemAt: temporary)
      } else {
        try FileManager.default.moveItem(at: temporary, to: target)
      }
    } catch {
      try? FileManager.default.removeItem(at: temporary)
      throw error
    }
  }
}

private let bookmarkPrefix = "document-bookmark:"

private func openObject(_ url: URL) throws -> Data? {
  guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path) else {
    throw VaultArgumentException()
  }
  let size = (attributes[.size] as? NSNumber)?.intValue ?? 0
  guard size <= VaultFormat.headerLength + VaultFormat.tagLength + VaultFormat.maximumPlaintextBytes else { return nil }
  let key = try VaultKeychain.fileKey()
  return VaultFormat.open(try Data(contentsOf: url), key: key, name: url.lastPathComponent)
}

/// Reads at most `limit` bytes from a picker bookmark or an app-owned file URL.
/// Returns nil for empty, oversized or unreadable sources.
private func readSource(_ source: String, limit: Int) throws -> Data? {
  if source.hasPrefix(bookmarkPrefix) {
    guard let bookmark = Data(base64Encoded: String(source.dropFirst(bookmarkPrefix.count))) else { return nil }
    var stale = false
    let url = try URL(resolvingBookmarkData: bookmark, options: [], relativeTo: nil, bookmarkDataIsStale: &stale)
    let scoped = url.startAccessingSecurityScopedResource()
    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
    var coordinationError: NSError?
    var result: Result<Data?, Error>?
    NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &coordinationError) { coordinated in
      result = Result { try readBounded(coordinated, limit: limit) }
    }
    if let coordinationError { throw coordinationError }
    return try result?.get() ?? nil
  }
  guard let url = URL(string: source), url.isFileURL, VaultPaths.isInsideApplicationData(url) else { return nil }
  return try readBounded(url, limit: limit)
}

private func readBounded(_ url: URL, limit: Int) throws -> Data? {
  let input = try FileHandle(forReadingFrom: url)
  defer { try? input.close() }
  var output = Data()
  while let bytes = try input.read(upToCount: min(65536, limit - output.count + 1)), !bytes.isEmpty {
    if bytes.count > limit - output.count {
      output.resetBytes(in: 0..<output.count)
      return nil
    }
    output.append(bytes)
  }
  return output.isEmpty ? nil : output
}

private func hexDigest(_ data: Data) -> String {
  SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}
