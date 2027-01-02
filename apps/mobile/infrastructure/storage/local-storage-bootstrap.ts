import { maximumDocumentBytes } from "@/application/storage/object-storage";

import type { LocalVaultNativeModule, VaultKeyKind, VaultKeyState } from "./local-vault";
import {
  databaseDirectoryName,
  databaseFileSuffixes,
  documentPreviewDirectoryName,
  encryptedDatabaseName,
  eraseCheckpointName,
  eraseKeysStage,
  eraseMarkerName,
  legacyDatabaseName,
  legacyObjectDirectoryName,
  managedObjectDirectories,
  migratingDatabaseName,
  vaultDirectoryName,
  vaultViewDirectoryName,
} from "./storage-layout";

/**
 * `locked`: protected data is unavailable until the device is unlocked.
 * `keys-lost`: encrypted data exists but its device-bound key is gone or damaged; it is unrecoverable.
 * `unavailable`: encrypted storage cannot be provided right now, so the application stays closed
 * and offers a retry, never an erase.
 */
export type LocalStorageFailureKind = "keys-lost" | "locked" | "unavailable";

export class LocalStorageError extends Error {
  constructor(
    readonly kind: LocalStorageFailureKind,
    options?: { cause?: unknown },
  ) {
    // Messages never include paths, keys or record content.
    super(`Local storage is ${kind}`, options);
    this.name = "LocalStorageError";
  }
}

export function localStorageFailureKind(error: unknown): LocalStorageFailureKind | null {
  return error instanceof LocalStorageError ? error.kind : null;
}

/** Paths are relative to a root: `document/...` or `cache/...`. */
export interface StorageFileSystem {
  delete(path: string): void;
  /** Removes a directory and its contents, throwing when absence cannot be confirmed. */
  deleteDirectory(path: string): void;
  exists(path: string): boolean;
  /** Names of the entries of a directory, or an empty list when it is missing. */
  list(path: string): readonly string[];
  /** Moves a file without replacing an existing destination. */
  move(fromPath: string, toPath: string): void;
  size(path: string): number;
  touch(path: string): void;
  uri(path: string): string;
}

export type SqliteConnection = Readonly<{
  closeAsync(): Promise<void>;
  databasePath: string;
  execAsync(source: string): Promise<void>;
  getAllAsync<T>(source: string): Promise<T[]>;
  getFirstAsync<T>(source: string): Promise<T | null>;
}>;

export type StorageBootstrapDependencies<Connection extends SqliteConnection = SqliteConnection> =
  Readonly<{
    files: StorageFileSystem;
    /** Opens a database in the default directory; keyed connections receive the native key. */
    openDatabase(name: string, keyed: boolean): Promise<Connection>;
    platform: string;
    vault(): LocalVaultNativeModule;
  }>;

const databasePath = (name: string) => `document/${databaseDirectoryName}/${name}`;
const vaultPath = (...parts: string[]) => ["document", vaultDirectoryName, ...parts].join("/");
const legacyObjectPath = (...parts: string[]) =>
  ["document", legacyObjectDirectoryName, ...parts].join("/");
const keyKinds: readonly VaultKeyKind[] = ["database", "files"];

/**
 * Prepares encrypted storage before any user data is opened: completes an interrupted erase,
 * provisions keys only when no dependent data would be orphaned, and moves plaintext data from
 * earlier releases into encrypted storage. Every step is restart-safe; plaintext originals are
 * removed only after their encrypted copies have been verified.
 */
export async function openEncryptedStorage<Connection extends SqliteConnection>(
  dependencies: StorageBootstrapDependencies<Connection>,
): Promise<Connection> {
  const vault = resolveVault(dependencies);
  await completePendingWipe(dependencies, vault);
  await ensureKeys(dependencies.files, vault);
  await migrateLegacyFiles(dependencies.files, vault);
  await migrateLegacyDatabase(dependencies);

  const connection = await guard(() => dependencies.openDatabase(encryptedDatabaseName, true));
  try {
    await verifyEncryptedConnection(connection);
    await excludeFromBackup(dependencies, vault);
    return connection;
  } catch (error) {
    await connection.closeAsync().catch(() => undefined);
    throw error;
  }
}

/** Records the user's request to erase everything; startup completes it before opening data. */
export function requestErase(files: StorageFileSystem): void {
  const marker = `document/${eraseMarkerName}`;
  // Invalidate any prior keys checkpoint even when the marker already exists, so an explicit
  // recovery erase can wipe a store whose key became unavailable before finish completed.
  const keys = `document/${eraseCheckpointName(eraseKeysStage)}`;
  if (files.exists(keys)) files.delete(keys);
  if (!files.exists(marker)) files.touch(marker);
}

function resolveVault(dependencies: StorageBootstrapDependencies): LocalVaultNativeModule {
  try {
    return dependencies.vault();
  } catch (cause) {
    throw new LocalStorageError("unavailable", { cause });
  }
}

async function completePendingWipe(
  dependencies: StorageBootstrapDependencies,
  vault: LocalVaultNativeModule,
): Promise<void> {
  const { files } = dependencies;
  if (!files.exists(`document/${eraseMarkerName}`)) return;
  const checkpoint = `document/${eraseCheckpointName(eraseKeysStage)}`;
  if (files.exists(checkpoint)) return;

  try {
    for (const name of [legacyDatabaseName, encryptedDatabaseName, migratingDatabaseName])
      deleteDatabaseFiles(files, name);
    for (const directory of [
      `document/${vaultDirectoryName}`,
      `document/${legacyObjectDirectoryName}`,
      `cache/${vaultViewDirectoryName}`,
      `cache/${documentPreviewDirectoryName}`,
    ])
      files.deleteDirectory(directory);
  } catch (error) {
    throw asStorageError(error);
  }
  // Keys go last: until they are deleted, a repeated wipe can still finish every earlier step.
  await guard(() => vault.deleteKeys());
  files.touch(checkpoint);
}

async function ensureKeys(files: StorageFileSystem, vault: LocalVaultNativeModule) {
  const state = await guard(() => vault.keyState());
  if (state.database === "locked" || state.files === "locked")
    throw new LocalStorageError("locked");

  const dependents: Record<VaultKeyKind, boolean> = {
    database: files.exists(databasePath(encryptedDatabaseName)),
    files: managedObjectDirectories.some((directory) =>
      files.list(vaultPath(directory)).some(isVisibleEntry),
    ),
  };
  const unusable = (value: VaultKeyState) => value === "absent" || value === "invalid";
  if (keyKinds.some((kind) => unusable(state[kind]) && dependents[kind]))
    throw new LocalStorageError("keys-lost");

  if (keyKinds.some((kind) => state[kind] === "invalid")) {
    // Native key deletion removes both keys; only do it when neither protects existing data.
    if (dependents.database || dependents.files) throw new LocalStorageError("keys-lost");
    await guard(() => vault.deleteKeys());
    await guard(() => vault.createKeys(keyKinds));
    return;
  }
  const missing = keyKinds.filter((kind) => state[kind] === "absent");
  if (missing.length > 0) await guard(() => vault.createKeys(missing));
}

async function migrateLegacyFiles(files: StorageFileSystem, vault: LocalVaultNativeModule) {
  if (!files.exists(legacyObjectPath())) return;
  for (const directory of managedObjectDirectories) {
    for (const name of files.list(legacyObjectPath(directory))) {
      const source = legacyObjectPath(directory, name);
      if (!isVisibleEntry(name)) {
        files.delete(source);
        continue;
      }
      const byteSize = files.size(source);
      if (byteSize <= 0 || byteSize > maximumDocumentBytes) {
        // Only uncommitted staging copies can be invalid; committed objects are kept untouched.
        if (directory === "staging") files.delete(source);
        continue;
      }
      const target = vaultPath(directory, name);
      const imported = await guard(() =>
        vault.importFile(files.uri(source), files.uri(target), maximumDocumentBytes),
      );
      const verified = imported && (await guard(() => vault.inspectFile(files.uri(target))));
      if (
        !imported ||
        !verified ||
        imported.byteSize !== byteSize ||
        verified.byteSize !== byteSize ||
        verified.sha256 !== imported.sha256
      ) {
        if (files.exists(target)) files.delete(target);
        throw new LocalStorageError("unavailable");
      }
      files.delete(source);
    }
  }
  const remaining = managedObjectDirectories.some((directory) =>
    files.list(legacyObjectPath(directory)).some(isVisibleEntry),
  );
  if (!remaining) files.delete(legacyObjectPath());
}

async function migrateLegacyDatabase(dependencies: StorageBootstrapDependencies) {
  const { files } = dependencies;
  deleteDatabaseFiles(files, migratingDatabaseName);
  if (!files.exists(databasePath(legacyDatabaseName))) return;

  const legacy = await readLegacyDatabase(dependencies);
  if (files.exists(databasePath(encryptedDatabaseName))) {
    // An earlier attempt published a copy and stopped before cleanup. Existence is not proof:
    // the copy must open with the current key and match the plaintext source it replaces.
    // A mismatch keeps both databases and stops; neither is replaced or reset.
    if (!(await isEmptyEncryptedDatabase(dependencies, encryptedDatabaseName))) {
      await verifyDatabaseCopy(dependencies, encryptedDatabaseName, legacy.snapshot);
      deleteDatabaseFiles(files, legacyDatabaseName);
      return;
    }
    // A copy that opens with the current key but holds no schema carries no data, so the
    // plaintext source is copied again instead of blocking startup.
    deleteDatabaseFiles(files, encryptedDatabaseName);
  }

  const target = await guard(() => dependencies.openDatabase(migratingDatabaseName, true));
  try {
    await verifyEncryptedConnection(target);
    await target.execAsync(`ATTACH DATABASE ${sqlString(legacy.path)} AS legacy KEY ''`);
    try {
      await target.getFirstAsync("SELECT sqlcipher_export('main', 'legacy')");
      await target.execAsync(`PRAGMA main.user_version = ${legacy.snapshot.userVersion}`);
    } finally {
      await target.execAsync("DETACH DATABASE legacy").catch(() => undefined);
    }
    await target.closeAsync();
  } catch (error) {
    await target.closeAsync().catch(() => undefined);
    deleteDatabaseFiles(files, migratingDatabaseName);
    throw asStorageError(error);
  }

  try {
    await verifyDatabaseCopy(dependencies, migratingDatabaseName, legacy.snapshot);
  } catch (error) {
    deleteDatabaseFiles(files, migratingDatabaseName);
    throw error;
  }
  // Publishing the verified copy is the commit point. The published copy is verified again
  // before the only plaintext original is removed.
  files.move(databasePath(migratingDatabaseName), databasePath(encryptedDatabaseName));
  deleteDatabaseFiles(files, migratingDatabaseName);
  await verifyDatabaseCopy(dependencies, encryptedDatabaseName, legacy.snapshot);
  deleteDatabaseFiles(files, legacyDatabaseName);
}

async function readLegacyDatabase(
  dependencies: StorageBootstrapDependencies,
): Promise<Readonly<{ path: string; snapshot: Snapshot }>> {
  const legacy = await guard(() => dependencies.openDatabase(legacyDatabaseName, false));
  try {
    // Fold committed WAL content into the main file before copying it.
    const checkpoint = await legacy.getFirstAsync<{ busy: number }>(
      "PRAGMA wal_checkpoint(TRUNCATE)",
    );
    if (checkpoint && Number(checkpoint.busy) !== 0) throw new LocalStorageError("unavailable");
    return { path: legacy.databasePath, snapshot: await snapshot(legacy, "main") };
  } catch (error) {
    throw asStorageError(error);
  } finally {
    await legacy.closeAsync().catch(() => undefined);
  }
}

/** Opens a copy with the device key and requires it to match the plaintext source exactly. */
async function verifyDatabaseCopy(
  dependencies: StorageBootstrapDependencies,
  name: string,
  expected: Snapshot,
): Promise<void> {
  const copy = await guard(() => dependencies.openDatabase(name, true));
  try {
    await verifyEncryptedConnection(copy);
    const actual = await snapshot(copy, "main");
    if (!sameSnapshot(expected, actual)) throw new LocalStorageError("unavailable");
  } catch (error) {
    throw asStorageError(error);
  } finally {
    await copy.closeAsync().catch(() => undefined);
  }
}

/** True only when the database opens with the current key and contains no schema objects. */
async function isEmptyEncryptedDatabase(
  dependencies: StorageBootstrapDependencies,
  name: string,
): Promise<boolean> {
  const copy = await guard(() => dependencies.openDatabase(name, true));
  try {
    await verifyEncryptedConnection(copy);
    const objects = await copy.getFirstAsync<{ count: number }>(
      "SELECT count(*) AS count FROM main.sqlite_master",
    );
    const version = await copy.getFirstAsync<{ user_version: number }>("PRAGMA main.user_version");
    return Number(objects?.count ?? -1) === 0 && Number(version?.user_version ?? -1) === 0;
  } catch (error) {
    throw asStorageError(error);
  } finally {
    await copy.closeAsync().catch(() => undefined);
  }
}

type SchemaObject = Readonly<{
  name: string;
  sql: string | null;
  tbl_name: string;
  type: string;
}>;

type Snapshot = Readonly<{
  schema: readonly SchemaObject[];
  tables: Readonly<Record<string, readonly string[]>>;
  userVersion: number;
}>;

async function snapshot(connection: SqliteConnection, schema: "main"): Promise<Snapshot> {
  const integrity = await connection.getFirstAsync<{ integrity_check: string }>(
    `PRAGMA ${schema}.integrity_check`,
  );
  if (integrity?.integrity_check !== "ok") throw new LocalStorageError("unavailable");
  const objects = await connection.getAllAsync<SchemaObject>(
    `SELECT type, name, tbl_name, sql FROM ${schema}.sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name, tbl_name, COALESCE(sql, '')`,
  );
  const tables: Record<string, readonly string[]> = {};
  for (const object of objects) {
    if (object.type !== "table") continue;
    const columns = await connection.getAllAsync<{ name: string }>(
      `PRAGMA ${schema}.table_info(${sqlString(object.name)})`,
    );
    if (columns.length === 0) throw new LocalStorageError("unavailable");
    const projections = columns
      .map(
        ({ name }, index) =>
          `typeof(${sqlIdentifier(name)}) AS ${sqlIdentifier(`t${index}`)}, hex(CAST(${sqlIdentifier(name)} AS BLOB)) AS ${sqlIdentifier(`v${index}`)}`,
      )
      .join(", ");
    const rows = await connection.getAllAsync<Record<string, string | null>>(
      `SELECT ${projections} FROM ${schema}.${sqlIdentifier(object.name)}`,
    );
    tables[object.name] = rows
      .map((row) =>
        columns.map((_, index) => `${row[`t${index}`] ?? ""}:${row[`v${index}`] ?? ""}`).join(","),
      )
      .sort(compareCodeUnits);
  }
  const version = await connection.getFirstAsync<{ user_version: number }>(
    `PRAGMA ${schema}.user_version`,
  );
  return { schema: objects, tables, userVersion: Number(version?.user_version ?? 0) };
}

function sameSnapshot(expected: Snapshot, actual: Snapshot): boolean {
  const names = Object.keys(expected.tables);
  return (
    expected.userVersion === actual.userVersion &&
    expected.schema.length === actual.schema.length &&
    expected.schema.every((left, index) => {
      const right = actual.schema[index];
      return (
        right !== undefined &&
        left.type === right.type &&
        left.name === right.name &&
        left.tbl_name === right.tbl_name &&
        left.sql === right.sql
      );
    }) &&
    names.length === Object.keys(actual.tables).length &&
    names.every((name) => {
      const left = expected.tables[name];
      const right = actual.tables[name];
      return (
        left !== undefined &&
        right !== undefined &&
        left.length === right.length &&
        left.every((row, index) => row === right[index])
      );
    })
  );
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Fails closed unless SQLCipher is linked and the key decrypts the database. */
async function verifyEncryptedConnection(connection: SqliteConnection): Promise<void> {
  let version: { cipher_version?: string } | null;
  try {
    version = await connection.getFirstAsync<{ cipher_version?: string }>("PRAGMA cipher_version");
  } catch (cause) {
    throw new LocalStorageError("unavailable", { cause });
  }
  if (!version?.cipher_version) throw new LocalStorageError("unavailable");
  try {
    await connection.getFirstAsync("SELECT count(*) FROM sqlite_master");
  } catch (cause) {
    // SQLCipher reports a wrong key as an unreadable database.
    throw new LocalStorageError(isNotADatabase(cause) ? "keys-lost" : "unavailable", { cause });
  }
}

async function excludeFromBackup(
  dependencies: StorageBootstrapDependencies,
  vault: LocalVaultNativeModule,
): Promise<void> {
  // Android backup exclusions are declared by generated manifest rules.
  if (dependencies.platform !== "ios") return;
  const paths = [
    `document/${databaseDirectoryName}`,
    `document/${vaultDirectoryName}`,
    `document/${legacyObjectDirectoryName}`,
  ].filter((path) => dependencies.files.exists(path));
  if (paths.length > 0)
    await guard(() => vault.excludeFromBackup(paths.map((path) => dependencies.files.uri(path))));
}

function deleteDatabaseFiles(files: StorageFileSystem, name: string) {
  for (const suffix of databaseFileSuffixes) {
    const path = databasePath(`${name}${suffix}`);
    if (files.exists(path)) files.delete(path);
  }
}

function isVisibleEntry(name: string): boolean {
  return !name.startsWith(".");
}

async function guard<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw asStorageError(error);
  }
}

function asStorageError(error: unknown): LocalStorageError {
  if (error instanceof LocalStorageError) return error;
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ERR_VAULT_LOCKED") return new LocalStorageError("locked", { cause: error });
  if (code === "ERR_VAULT_KEY_MISSING" || code === "ERR_VAULT_KEY_INVALID")
    return new LocalStorageError("keys-lost", { cause: error });
  return new LocalStorageError("unavailable", { cause: error });
}

function isNotADatabase(error: unknown): boolean {
  return /not a database|SQLITE_NOTADB|code 26\b/i.test(String((error as Error)?.message ?? ""));
}

function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function sqlIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}
