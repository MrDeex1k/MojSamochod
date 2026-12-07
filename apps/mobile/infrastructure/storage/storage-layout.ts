/** File names shared by encrypted storage, its upgrade path and erase recovery. */
export const databaseDirectoryName = "SQLite";
/** The plaintext database written by releases before local encryption. */
export const legacyDatabaseName = "moje_auto.db";
export const encryptedDatabaseName = "moje_auto.encrypted.db";
/** Holds an in-progress encrypted copy; it never becomes visible under the final name. */
export const migratingDatabaseName = "moje_auto.migrating.db";
export const databaseFileSuffixes = ["", "-wal", "-shm", "-journal"] as const;

/** Encrypted managed objects below the documents directory. */
export const vaultDirectoryName = "vault";
/** Plaintext managed objects written by releases before local encryption. */
export const legacyObjectDirectoryName = "managed-objects";
/** Short-lived plaintext views below the cache directory. */
export const vaultViewDirectoryName = "vault-view";
export const documentPreviewDirectoryName = "document-previews";
export const managedObjectDirectories = ["staging", "objects"] as const;

export const eraseMarkerName = "erase-data-pending";
/** Completed by startup once databases, files and keys are gone and no connection is open. */
export const eraseKeysStage = "keys";

export function eraseCheckpointName(stage: string): string {
  return `erase-data-completed-${stage}`;
}
