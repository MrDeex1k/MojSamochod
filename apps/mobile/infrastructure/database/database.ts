import { drizzle, type ExpoSQLiteDatabase } from "drizzle-orm/expo-sqlite";
import { migrate } from "drizzle-orm/expo-sqlite/migrator";
import { openDatabaseAsync, type SQLiteDatabase, type SQLiteOpenOptions } from "expo-sqlite";
import { Platform } from "react-native";

import { expoStorageFileSystem } from "@/infrastructure/storage/expo-storage-file-system";
import {
  openEncryptedStorage,
  type StorageBootstrapDependencies,
} from "@/infrastructure/storage/local-storage-bootstrap";
import { localVault } from "@/infrastructure/storage/local-vault";
import { encryptedDatabaseName } from "@/infrastructure/storage/storage-layout";

import migrations from "./migrations/migrations";
import * as schema from "./schema";

export const databaseName = encryptedDatabaseName;

export type AppDatabase = ExpoSQLiteDatabase<typeof schema>;

export type DatabaseHandle = {
  close: () => Promise<void>;
  database: AppDatabase;
};

/** The patched expo-sqlite applies the device-bound SQLCipher key before any page is read. */
type VaultOpenOptions = SQLiteOpenOptions & { useVaultKey?: boolean };

export const storageDependencies: StorageBootstrapDependencies<SQLiteDatabase> = {
  files: expoStorageFileSystem,
  openDatabase: (name, keyed) =>
    openDatabaseAsync(name, keyed ? ({ useVaultKey: true } as VaultOpenOptions) : undefined),
  platform: Platform.OS,
  vault: localVault,
};

export async function initializeDatabase(
  dependencies: StorageBootstrapDependencies<SQLiteDatabase> = storageDependencies,
): Promise<DatabaseHandle> {
  const sqliteDatabase = await openEncryptedStorage(dependencies);

  try {
    await sqliteDatabase.execAsync("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");

    const database = drizzle(sqliteDatabase, { schema });
    await migrate(database, migrations);

    return {
      close: () => sqliteDatabase.closeAsync(),
      database,
    };
  } catch (error) {
    try {
      await sqliteDatabase.closeAsync();
    } catch {
      // Preserve the initialization error; it explains why the application cannot continue.
    }
    throw error;
  }
}
