package expo.modules.documentpreview

import android.content.Context

/**
 * Supplies the SQLCipher key to the patched expo-sqlite module through reflection.
 * The returned buffer contains the key as hexadecimal ASCII and is cleared by the caller.
 */
object DatabaseKeyProvider {
  @JvmStatic
  fun databaseKeyHex(context: Context): ByteArray? {
    val key = try {
      VaultKeys.read(context, VaultKeyKind.DATABASE)
    } catch (_: Exception) {
      return null
    }
    val alphabet = "0123456789abcdef".toByteArray()
    val output = ByteArray(key.size * 2)
    key.forEachIndexed { index, byte ->
      val value = byte.toInt() and 0xff
      output[index * 2] = alphabet[value ushr 4]
      output[index * 2 + 1] = alphabet[value and 0x0f]
    }
    key.fill(0)
    return output
  }
}
