# expo-sqlite resolves the SQLCipher key provider by name at runtime.
-keep class expo.modules.documentpreview.DatabaseKeyProvider {
  public static byte[] databaseKeyHex(android.content.Context);
}
