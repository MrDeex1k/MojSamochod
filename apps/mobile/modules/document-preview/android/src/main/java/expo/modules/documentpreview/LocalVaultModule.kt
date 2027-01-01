package expo.modules.documentpreview

import android.net.Uri
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

// Keeps the device-bound keys of the local vault in native code. JavaScript only sees
// key states, file paths and plaintext digests; key bytes never cross the bridge.
class LocalVaultModule : Module() {
  private val context
    get() = requireNotNull(appContext.reactContext)

  override fun definition() = ModuleDefinition {
    Name("LocalVault")

    AsyncFunction("keyState") {
      mapOf(
        "database" to VaultKeys.state(context, VaultKeyKind.DATABASE),
        "files" to VaultKeys.state(context, VaultKeyKind.FILES),
      )
    }

    AsyncFunction("createKeys") { kinds: List<String> ->
      kinds.map(VaultKeyKind::parse).forEach { VaultKeys.create(context, it) }
    }

    AsyncFunction("deleteKeys") {
      VaultKeys.deleteAll(context)
    }

    AsyncFunction("importFile") { source: String, destination: String, maximumBytes: Int ->
      val target = VaultPaths.managedObject(context, destination)
      if (maximumBytes <= 0 || maximumBytes > VaultFormat.MAXIMUM_PLAINTEXT_BYTES) throw VaultArgumentException()
      val plaintext = readSource(source, maximumBytes) ?: return@AsyncFunction null
      try {
        val envelope = VaultFormat.seal(plaintext, VaultKeys.fileKey(context), target.name)
        writeAtomically(target, envelope)
        mapOf("byteSize" to plaintext.size, "sha256" to sha256Hex(plaintext))
      } finally {
        plaintext.fill(0)
      }
    }

    AsyncFunction("inspectFile") { path: String ->
      val plaintext = openObject(VaultPaths.managedObject(context, path)) ?: return@AsyncFunction null
      try {
        mapOf("byteSize" to plaintext.size, "sha256" to sha256Hex(plaintext))
      } finally {
        plaintext.fill(0)
      }
    }

    AsyncFunction("decryptFile") { path: String, destination: String ->
      val source = VaultPaths.managedObject(context, path)
      val target = VaultPaths.viewFile(context, destination)
      val plaintext = openObject(source) ?: return@AsyncFunction false
      try {
        writeAtomically(target, plaintext)
        true
      } finally {
        plaintext.fill(0)
      }
    }

    // Only iOS frameworks leave copies in a separate temporary directory.
    AsyncFunction("clearTemporaryFiles") { }

    // Android backup exclusions are declared in the manifest rules generated at prebuild.
    AsyncFunction("excludeFromBackup") { _: List<String> -> }
  }

  private fun openObject(file: File): ByteArray? {
    if (!file.isFile) throw VaultArgumentException()
    if (file.length() > VaultFormat.MAXIMUM_ENVELOPE_BYTES) return null
    return VaultFormat.open(file.readBytes(), VaultKeys.fileKey(context), file.name)
  }

  private fun readSource(source: String, limit: Int): ByteArray? {
    val uri = Uri.parse(source)
    return when (uri.scheme) {
      "content" -> context.contentResolver.openInputStream(uri)?.use { readBounded(it, limit) }
      "file" -> {
        val file = File(uri.path ?: return null).canonicalFile
        if (!VaultPaths.isInsideApplicationData(context, file) || !file.isFile) return null
        file.inputStream().use { readBounded(it, limit) }
      }
      else -> null
    }
  }
}
