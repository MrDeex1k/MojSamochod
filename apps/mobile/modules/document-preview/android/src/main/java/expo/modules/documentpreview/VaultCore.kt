package expo.modules.documentpreview

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import expo.modules.kotlin.exception.CodedException
import java.io.File
import java.io.InputStream
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.UUID
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

internal class VaultArgumentException : CodedException("ERR_VAULT_ARGUMENT", "The vault request is invalid", null)
internal class VaultKeyMissingException : CodedException("ERR_VAULT_KEY_MISSING", "The vault key is missing", null)
internal class VaultKeyInvalidException(cause: Throwable? = null) :
  CodedException("ERR_VAULT_KEY_INVALID", "The vault key cannot be unwrapped", cause)
internal class VaultKeyUnavailableException(cause: Throwable) :
  CodedException("ERR_VAULT_KEY_UNAVAILABLE", "The vault key cannot be read right now", cause)

internal enum class VaultKeyKind(val fileName: String) {
  DATABASE("database.key"),
  FILES("files.key");

  companion object {
    fun parse(name: String): VaultKeyKind = when (name) {
      "database" -> DATABASE
      "files" -> FILES
      else -> throw VaultArgumentException()
    }
  }
}

/**
 * Data keys are random 256-bit values wrapped with a non-exportable AES-GCM key in Android
 * Keystore (StrongBox when available). Wrapped keys live in no-backup storage and are never
 * replaced once created.
 */
internal object VaultKeys {
  private const val PROVIDER = "AndroidKeyStore"
  private const val ALIAS = "pl.jakubbatycki.mojeauto.vault.wrap.v1"
  private const val VERSION: Byte = 1
  private const val KEY_LENGTH = 32
  private val lock = Any()

  private fun directory(context: Context) = File(context.noBackupFilesDir, "vault-keys")
  private fun file(context: Context, kind: VaultKeyKind) = File(directory(context), kind.fileName)
  private fun associatedData(kind: VaultKeyKind) = "moje-auto.vault-key.v1:${kind.name}".toByteArray()

  private fun keyStore(): KeyStore = KeyStore.getInstance(PROVIDER).apply { load(null) }

  private fun wrappingKey(create: Boolean): SecretKey? {
    (keyStore().getKey(ALIAS, null) as? SecretKey)?.let { return it }
    if (!create) return null
    fun generate(strongBox: Boolean): SecretKey {
      val builder = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setKeySize(256)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setRandomizedEncryptionRequired(true)
      if (strongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) builder.setIsStrongBoxBacked(true)
      return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER).run {
        init(builder.build())
        generateKey()
      }
    }
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      try {
        generate(strongBox = true)
      } catch (_: StrongBoxUnavailableException) {
        generate(strongBox = false)
      }
    } else {
      generate(strongBox = false)
    }
  }

  /** Reports "invalid" only for permanent damage; a failure that may pass is thrown so startup can be retried. */
  fun state(context: Context, kind: VaultKeyKind): String = synchronized(lock) {
    if (!file(context, kind).exists()) return "absent"
    try {
      read(context, kind).fill(0)
      "present"
    } catch (_: VaultKeyInvalidException) {
      "invalid"
    }
  }

  fun read(context: Context, kind: VaultKeyKind): ByteArray = synchronized(lock) {
    val source = file(context, kind)
    if (!source.exists()) throw VaultKeyMissingException()
    try {
      val expectedSize = 1 + 12 + KEY_LENGTH + 16
      if (source.length() != expectedSize.toLong()) throw VaultKeyInvalidException()
      val wrapped = source.readBytes()
      if (wrapped.size != expectedSize || wrapped[0] != VERSION) throw VaultKeyInvalidException()
      val key = wrappingKey(create = false) ?: throw VaultKeyInvalidException()
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, wrapped, 1, 12))
      cipher.updateAAD(associatedData(kind))
      val value = cipher.doFinal(wrapped, 13, wrapped.size - 13)
      if (value.size != KEY_LENGTH) throw VaultKeyInvalidException()
      value
    } catch (error: VaultKeyInvalidException) {
      throw error
    } catch (error: Exception) {
      throw if (isPermanent(error)) VaultKeyInvalidException(error) else VaultKeyUnavailableException(error)
    }
  }

  /** Keystore wraps its errors, so the cause chain decides. Unknown failures count as temporary. */
  private fun isPermanent(error: Throwable): Boolean = generateSequence(error) { it.cause }
    .take(8)
    .any { it is AEADBadTagException || it is KeyPermanentlyInvalidatedException }

  fun create(context: Context, kind: VaultKeyKind) = synchronized(lock) {
    val target = file(context, kind)
    if (target.exists()) return@synchronized
    val directory = directory(context)
    check(directory.isDirectory || directory.mkdirs())
    val value = ByteArray(KEY_LENGTH).also { SecureRandom().nextBytes(it) }
    try {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.ENCRYPT_MODE, requireNotNull(wrappingKey(create = true)))
      cipher.updateAAD(associatedData(kind))
      val iv = cipher.iv
      check(iv.size == 12)
      val sealed = cipher.doFinal(value)
      writeAtomically(target, byteArrayOf(VERSION) + iv + sealed)
    } finally {
      value.fill(0)
    }
  }

  fun deleteAll(context: Context) = synchronized(lock) {
    VaultKeyKind.entries.forEach { kind ->
      val target = file(context, kind)
      if (target.exists() && !target.delete()) {
        throw IllegalStateException("Could not delete vault key file")
      }
      check(!target.exists()) { "Could not delete vault key file" }
    }
    directory(context).deleteRecursively()
    val store = keyStore()
    if (store.containsAlias(ALIAS)) store.deleteEntry(ALIAS)
  }

  fun fileKey(context: Context): SecretKeySpec {
    val bytes = read(context, VaultKeyKind.FILES)
    try {
      return SecretKeySpec(bytes, "AES")
    } finally {
      bytes.fill(0)
    }
  }
}

/** Version 1 envelope: "MAEF" | version | 12-byte nonce | AES-256-GCM ciphertext | 16-byte tag. */
internal object VaultFormat {
  private val MAGIC = "MAEF".toByteArray()
  private const val VERSION: Byte = 1
  private const val NONCE_LENGTH = 12
  private const val TAG_LENGTH = 16
  const val HEADER_LENGTH = 4 + 1 + NONCE_LENGTH
  const val MAXIMUM_PLAINTEXT_BYTES = 32 * 1024 * 1024
  const val MAXIMUM_ENVELOPE_BYTES = HEADER_LENGTH + TAG_LENGTH + MAXIMUM_PLAINTEXT_BYTES

  private fun associatedData(header: ByteArray, name: String) =
    header + "moje-auto.managed-file.v1:$name".toByteArray()

  fun seal(plaintext: ByteArray, key: SecretKeySpec, name: String): ByteArray {
    val nonce = ByteArray(NONCE_LENGTH).also { SecureRandom().nextBytes(it) }
    val header = MAGIC + byteArrayOf(VERSION) + nonce
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(TAG_LENGTH * 8, nonce))
    cipher.updateAAD(associatedData(header, name))
    return header + cipher.doFinal(plaintext)
  }

  /** Returns null for malformed, truncated or tampered envelopes; GCM releases no plaintext before the tag verifies. */
  fun open(envelope: ByteArray, key: SecretKeySpec, name: String): ByteArray? {
    if (envelope.size < HEADER_LENGTH + TAG_LENGTH || envelope.size > MAXIMUM_ENVELOPE_BYTES) return null
    if (!envelope.copyOfRange(0, 4).contentEquals(MAGIC) || envelope[4] != VERSION) return null
    val header = envelope.copyOfRange(0, HEADER_LENGTH)
    return try {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_LENGTH * 8, envelope, 5, NONCE_LENGTH))
      cipher.updateAAD(associatedData(header, name))
      cipher.doFinal(envelope, HEADER_LENGTH, envelope.size - HEADER_LENGTH)
    } catch (_: AEADBadTagException) {
      null
    }
  }
}

internal object VaultPaths {
  fun vault(context: Context) = File(context.filesDir, "vault")
  fun view(context: Context) = File(context.cacheDir, "vault-view")

  private fun fileFrom(path: String): File {
    val uri = android.net.Uri.parse(path)
    if (uri.scheme != "file") throw VaultArgumentException()
    return File(uri.path ?: throw VaultArgumentException()).canonicalFile
  }

  /** Accepts only `vault/staging/<name>` or `vault/objects/<name>`. */
  fun managedObject(context: Context, path: String): File {
    val file = fileFrom(path)
    val roots = listOf("staging", "objects").map { File(vault(context), it).canonicalFile }
    if (file.parentFile !in roots || file.name.startsWith(".")) throw VaultArgumentException()
    return file
  }

  /** Accepts only files in a scope directory directly below the decrypted view cache. */
  fun viewFile(context: Context, path: String): File {
    val file = fileFrom(path)
    if (file.parentFile?.parentFile != view(context).canonicalFile || file.name.startsWith(".")) {
      throw VaultArgumentException()
    }
    return file
  }

  fun isInsideApplicationData(context: Context, file: File): Boolean {
    val path = file.canonicalPath
    return listOf(context.filesDir, context.cacheDir).any { path.startsWith(it.canonicalPath + File.separator) }
  }
}

/** Writes through a private temporary file so an interruption never leaves a partial object. */
internal fun writeAtomically(target: File, bytes: ByteArray) {
  val directory = requireNotNull(target.parentFile)
  check(directory.isDirectory || directory.mkdirs())
  val temporary = File(directory, ".${UUID.randomUUID()}.partial")
  try {
    temporary.outputStream().use { output ->
      output.write(bytes)
      output.fd.sync()
    }
    check(temporary.renameTo(target))
  } catch (error: Exception) {
    temporary.delete()
    throw error
  }
}

/** Reads at most `limit` bytes. Returns null for empty or oversized input. */
internal fun readBounded(input: InputStream, limit: Int): ByteArray? {
  val output = java.io.ByteArrayOutputStream()
  val buffer = ByteArray(64 * 1024)
  try {
    while (true) {
      val count = input.read(buffer, 0, minOf(buffer.size, limit - output.size() + 1))
      if (count < 0) break
      if (count > limit - output.size()) return null
      output.write(buffer, 0, count)
    }
    return if (output.size() == 0) null else output.toByteArray()
  } finally {
    buffer.fill(0)
  }
}

internal fun sha256Hex(bytes: ByteArray): String =
  MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
