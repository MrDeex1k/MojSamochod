/** @jest-environment node */
import { DatabaseSync } from "node:sqlite";

import type { LocalVaultNativeModule, VaultKeyKind } from "./local-vault";
import {
  LocalStorageError,
  openEncryptedStorage,
  requestErase,
  type SqliteConnection,
  type StorageBootstrapDependencies,
  type StorageFileSystem,
} from "./local-storage-bootstrap";

type FakeSchemaObject = Readonly<{
  name: string;
  sql: string | null;
  tbl_name: string;
  type: string;
}>;

type FakeRow = Readonly<Record<string, number | string | null>>;

// Synthetic fixtures only: rows and schema stand in for user records and keys are opaque labels.
type FakeDatabase = {
  corrupt?: boolean;
  key: string | null;
  schema?: FakeSchemaObject[];
  tables: Record<string, FakeRow[]>;
  userVersion: number;
};

class MemoryFileSystem implements StorageFileSystem {
  readonly entries = new Map<string, unknown>();
  readonly inaccessibleDirectories = new Set<string>();

  delete(path: string) {
    for (const key of this.entries.keys())
      if (key === path || key.startsWith(`${path}/`)) this.entries.delete(key);
  }
  deleteDirectory(path: string) {
    if (this.inaccessibleDirectories.has(path)) throw new Error("Directory is inaccessible");
    this.delete(path);
  }
  exists(path: string) {
    if (this.inaccessibleDirectories.has(path)) return false;
    return [...this.entries.keys()].some((key) => key === path || key.startsWith(`${path}/`));
  }
  list(path: string) {
    const names = new Set<string>();
    for (const key of this.entries.keys())
      if (key.startsWith(`${path}/`)) names.add(key.slice(path.length + 1).split("/")[0]!);
    return [...names];
  }
  move(fromPath: string, toPath: string) {
    if (this.entries.has(toPath)) throw new Error("Destination exists");
    if (!this.entries.has(fromPath)) throw new Error("Missing source");
    this.entries.set(toPath, this.entries.get(fromPath));
    this.entries.delete(fromPath);
  }
  size(path: string) {
    const value = this.entries.get(path);
    return value instanceof Uint8Array ? value.byteLength : 0;
  }
  touch(path: string) {
    this.entries.set(path, true);
  }
  uri(path: string) {
    return `file:///${path}`;
  }
  path(uri: string) {
    return uri.replace("file:///", "");
  }
}

type KeyValue = string | "invalid" | undefined;

class Harness {
  readonly files = new MemoryFileSystem();
  keys: Record<VaultKeyKind, KeyValue> = { database: undefined, files: undefined };
  locked = false;
  keyReadFailure: Error | null = null;
  cipherVersion = "4.17.0 community";
  failExport: Error | null = null;
  dropRowOnExport = false;
  tamperOnImport = false;
  readonly opened: string[] = [];
  private keySequence = 0;

  readonly vault: LocalVaultNativeModule = {
    createKeys: async (kinds) => {
      for (const kind of kinds) this.keys[kind] ??= `key-${kind}-${++this.keySequence}`;
    },
    decryptFile: async () => true,
    deleteKeys: async () => {
      this.keys = { database: undefined, files: undefined };
    },
    excludeFromBackup: jest.fn(async () => undefined),
    importFile: async (source, destination) => {
      const plaintext = this.files.entries.get(this.files.path(source));
      if (!(plaintext instanceof Uint8Array) || !this.keys.files) return null;
      this.files.entries.set(this.files.path(destination), {
        key: this.tamperOnImport ? "tampered" : this.keys.files,
        plaintext,
      });
      return { byteSize: plaintext.byteLength, sha256: digest(plaintext) };
    },
    inspectFile: async (path) => {
      const value = this.files.entries.get(this.files.path(path)) as
        | { key: string; plaintext: Uint8Array }
        | undefined;
      // Authentication fails closed for modified envelopes or a different key.
      if (!value || value.key !== this.keys.files) return null;
      return { byteSize: value.plaintext.byteLength, sha256: digest(value.plaintext) };
    },
    clearTemporaryFiles: async () => undefined,
    keyState: async () => {
      if (this.keyReadFailure) throw this.keyReadFailure;
      const state = (value: KeyValue) =>
        this.locked
          ? ("locked" as const)
          : value === undefined
            ? ("absent" as const)
            : value === "invalid"
              ? ("invalid" as const)
              : ("present" as const);
      return { database: state(this.keys.database), files: state(this.keys.files) };
    },
  };

  database(name: string): FakeDatabase | undefined {
    return this.files.entries.get(`document/SQLite/${name}`) as FakeDatabase | undefined;
  }

  addDatabase(name: string, value: FakeDatabase) {
    this.files.entries.set(`document/SQLite/${name}`, value);
  }

  dependencies(): StorageBootstrapDependencies {
    return {
      files: this.files,
      openDatabase: async (name, keyed) => this.open(name, keyed),
      platform: "ios",
      vault: () => this.vault,
    };
  }

  private open(name: string, keyed: boolean): SqliteConnection {
    this.opened.push(`${name}:${keyed ? "keyed" : "plain"}`);
    const path = `document/SQLite/${name}`;
    // Stock SQLite ignores keys and therefore creates plaintext databases.
    const key = keyed && this.cipherVersion ? (this.keys.database ?? null) : null;
    if (!this.files.entries.has(path))
      this.files.entries.set(path, { key, tables: {}, userVersion: 0 } satisfies FakeDatabase);
    let attached: FakeDatabase | undefined;
    const current = () => this.files.entries.get(path) as FakeDatabase;
    const readable = () => {
      const database = current();
      if (database.key !== key) throw new Error("file is not a database (code 26)");
      return database;
    };
    return {
      closeAsync: async () => undefined,
      databasePath: `/data/${path}`,
      execAsync: async (source) => {
        if (source.startsWith("ATTACH")) {
          const match = /'\/data\/([^']+)'/.exec(source);
          attached = this.files.entries.get(match![1]!) as FakeDatabase;
        } else if (source.startsWith("DETACH")) attached = undefined;
        else if (source.startsWith("PRAGMA main.user_version"))
          readable().userVersion = Number(source.split("=")[1]);
      },
      getAllAsync: async <T>(source: string) => {
        const database = readable();
        if (source.includes("sqlite_master")) {
          const schema = database.schema ?? defaultSchema(database.tables);
          return [...schema].sort(compareSchemaObjects) as T[];
        }
        const tableInfoMatch = /PRAGMA main\.table_info\('([^']+)'\)/.exec(source);
        if (tableInfoMatch) {
          const tableName = tableInfoMatch[1]!.replaceAll("''", "'");
          const firstRow = database.tables[tableName]?.[0];
          const columns = firstRow ? Object.keys(firstRow) : ["id"];
          return columns.map((name) => ({ name })) as T[];
        }
        const fromMatch = /FROM main\."([^"]+)"/.exec(source);
        if (fromMatch) {
          const tableName = fromMatch[1]!.replaceAll('""', '"');
          const rows = database.tables[tableName] ?? [];
          const columns = rows[0] ? Object.keys(rows[0]) : ["id"];
          return rows.map((row) => encodeFakeRow(row, columns)) as T[];
        }
        return [] as T[];
      },
      getFirstAsync: async <T>(source: string) => {
        if (source === "PRAGMA cipher_version")
          return (this.cipherVersion ? { cipher_version: this.cipherVersion } : null) as T;
        if (source.startsWith("PRAGMA wal_checkpoint")) {
          readable();
          return { busy: 0 } as T;
        }
        const database = readable();
        if (source.includes("integrity_check"))
          return { integrity_check: database.corrupt ? "corrupt" : "ok" } as T;
        if (source.includes("user_version")) return { user_version: database.userVersion } as T;
        if (source.startsWith("SELECT sqlcipher_export")) {
          if (this.failExport) throw this.failExport;
          database.schema = attached!.schema ? [...attached!.schema] : undefined;
          database.tables = cloneTables(attached!.tables);
          if (this.dropRowOnExport && database.tables.vehicles)
            database.tables.vehicles = database.tables.vehicles.slice(1);
          return null;
        }
        if (source.includes("sqlite_master")) {
          const count = database.schema
            ? database.schema.length
            : Object.keys(database.tables).length;
          return { count } as T;
        }
        return { count: 0 } as T;
      },
    };
  }
}

function digest(value: Uint8Array): string {
  return [...value]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .padEnd(64, "0");
}

function defaultSchema(tables: Record<string, FakeRow[]>): FakeSchemaObject[] {
  return Object.keys(tables)
    .sort()
    .map((name) => ({
      name,
      sql: `CREATE TABLE "${name}" (id TEXT)`,
      tbl_name: name,
      type: "table",
    }));
}

function compareSchemaObjects(left: FakeSchemaObject, right: FakeSchemaObject): number {
  for (const field of ["type", "name", "tbl_name", "sql"] as const) {
    const a = left[field] ?? "";
    const b = right[field] ?? "";
    if (a !== b) return a < b ? -1 : 1;
  }
  return 0;
}

function cloneTables(tables: Record<string, FakeRow[]>): Record<string, FakeRow[]> {
  return Object.fromEntries(
    Object.entries(tables).map(([name, rows]) => [name, rows.map((row) => ({ ...row }))]),
  );
}

function encodeFakeRow(row: FakeRow, columns: readonly string[]): Record<string, string | null> {
  const encoded: Record<string, string | null> = {};
  columns.forEach((column, index) => {
    const value = row[column] ?? null;
    if (value === null) {
      encoded[`t${index}`] = "null";
      encoded[`v${index}`] = null;
    } else if (typeof value === "number") {
      encoded[`t${index}`] = Number.isInteger(value) ? "integer" : "real";
      encoded[`v${index}`] = Buffer.from(String(value), "utf8").toString("hex").toUpperCase();
    } else {
      encoded[`t${index}`] = "text";
      encoded[`v${index}`] = Buffer.from(value, "utf8").toString("hex").toUpperCase();
    }
  });
  return encoded;
}

const legacyDatabase = (): FakeDatabase => ({
  key: null,
  tables: {
    __drizzle_migrations: [
      { id: 1, hash: "m1" },
      { id: 2, hash: "m2" },
    ],
    vehicle_documents: [
      { id: "doc-1", name: "Policy" },
      { id: "doc-2", name: "Invoice" },
    ],
    vehicles: [{ id: "veh-1", make: "Volvo", model: "V60" }],
  },
  userVersion: 0,
});

async function expectFailure(harness: Harness, kind: LocalStorageError["kind"]) {
  const result = openEncryptedStorage(harness.dependencies());
  await expect(result).rejects.toBeInstanceOf(LocalStorageError);
  await expect(result).rejects.toMatchObject({ kind });
}

describe("openEncryptedStorage", () => {
  it("creates device keys and an encrypted database on a fresh installation", async () => {
    const harness = new Harness();

    await openEncryptedStorage(harness.dependencies());

    expect(harness.keys.database).toBeDefined();
    expect(harness.keys.files).toBeDefined();
    expect(harness.database("moje_auto.encrypted.db")?.key).toBe(harness.keys.database);
    expect(harness.vault.excludeFromBackup).toHaveBeenCalledWith(["file:///document/SQLite"]);
  });

  it("migrates the plaintext database, its WAL content and files before removing originals", async () => {
    const harness = new Harness();
    harness.addDatabase("moje_auto.db", legacyDatabase());
    harness.files.touch("document/SQLite/moje_auto.db-wal");
    const photo = new Uint8Array([1, 2, 3]);
    harness.files.entries.set("document/managed-objects/objects/photo.jpg", photo);

    await openEncryptedStorage(harness.dependencies());

    const encrypted = harness.database("moje_auto.encrypted.db");
    expect(encrypted).toMatchObject({
      key: harness.keys.database,
      tables: legacyDatabase().tables,
    });
    expect(harness.files.exists("document/SQLite/moje_auto.db")).toBe(false);
    expect(harness.files.exists("document/SQLite/moje_auto.db-wal")).toBe(false);
    expect(harness.files.exists("document/managed-objects")).toBe(false);
    expect(harness.files.entries.get("document/vault/objects/photo.jpg")).toEqual({
      key: harness.keys.files,
      plaintext: photo,
    });
  });

  it("verifies a copy published before an interruption and only then removes the legacy source", async () => {
    const harness = new Harness();
    await harness.vault.createKeys(["database", "files"]);
    harness.addDatabase("moje_auto.db", legacyDatabase());
    harness.addDatabase("moje_auto.encrypted.db", {
      ...legacyDatabase(),
      key: harness.keys.database!,
    });

    await openEncryptedStorage(harness.dependencies());

    expect(harness.opened).toContain("moje_auto.encrypted.db:keyed");
    expect(harness.files.exists("document/SQLite/moje_auto.db")).toBe(false);
  });

  it("replaces an empty encrypted database left beside the legacy source with a verified copy", async () => {
    const harness = new Harness();
    await harness.vault.createKeys(["database", "files"]);
    harness.addDatabase("moje_auto.db", legacyDatabase());
    harness.addDatabase("moje_auto.encrypted.db", {
      key: harness.keys.database!,
      tables: {},
      userVersion: 0,
    });

    await openEncryptedStorage(harness.dependencies());

    expect(harness.database("moje_auto.encrypted.db")).toMatchObject({
      key: harness.keys.database,
      tables: legacyDatabase().tables,
    });
    expect(harness.files.exists("document/SQLite/moje_auto.db")).toBe(false);
  });

  it("keeps an empty encrypted database and the legacy source when the key does not open it", async () => {
    const harness = new Harness();
    await harness.vault.createKeys(["database", "files"]);
    harness.addDatabase("moje_auto.db", legacyDatabase());
    const published = { key: "key-from-another-installation", tables: {}, userVersion: 0 };
    harness.addDatabase("moje_auto.encrypted.db", published);

    await expectFailure(harness, "keys-lost");

    expect(harness.database("moje_auto.db")).toEqual(legacyDatabase());
    expect(harness.database("moje_auto.encrypted.db")).toBe(published);
  });

  it("keeps both databases when the published copy cannot be read with the current key", async () => {
    const harness = new Harness();
    await harness.vault.createKeys(["database", "files"]);
    harness.addDatabase("moje_auto.db", legacyDatabase());
    const published = { ...legacyDatabase(), key: "key-from-another-installation" };
    harness.addDatabase("moje_auto.encrypted.db", published);

    await expectFailure(harness, "keys-lost");

    expect(harness.database("moje_auto.db")).toEqual(legacyDatabase());
    expect(harness.database("moje_auto.encrypted.db")).toBe(published);
  });

  it("keeps both databases when the published copy has a different row count", async () => {
    const harness = new Harness();
    await harness.vault.createKeys(["database", "files"]);
    harness.addDatabase("moje_auto.db", legacyDatabase());
    const published = {
      ...legacyDatabase(),
      key: harness.keys.database!,
      tables: { ...legacyDatabase().tables, vehicles: [] },
    };
    harness.addDatabase("moje_auto.encrypted.db", published);

    await expectFailure(harness, "unavailable");

    expect(harness.database("moje_auto.db")).toEqual(legacyDatabase());
    expect(harness.database("moje_auto.encrypted.db")).toBe(published);
  });

  it("keeps both databases when the published copy alters a field value with identical counts", async () => {
    const harness = new Harness();
    await harness.vault.createKeys(["database", "files"]);
    harness.addDatabase("moje_auto.db", legacyDatabase());
    const published = {
      ...legacyDatabase(),
      key: harness.keys.database!,
      tables: {
        ...legacyDatabase().tables,
        vehicles: [{ id: "veh-1", make: "Volvo", model: "XC60" }],
      },
    };
    harness.addDatabase("moje_auto.encrypted.db", published);

    await expectFailure(harness, "unavailable");

    expect(harness.database("moje_auto.db")).toEqual(legacyDatabase());
    expect(harness.database("moje_auto.encrypted.db")).toBe(published);
  });

  it("keeps both databases when the published copy schema differs from the legacy source", async () => {
    const harness = new Harness();
    await harness.vault.createKeys(["database", "files"]);
    const source = {
      ...legacyDatabase(),
      schema: [
        ...defaultSchema(legacyDatabase().tables),
        {
          name: "vehicles_make_index",
          sql: 'CREATE INDEX "vehicles_make_index" ON "vehicles" ("make")',
          tbl_name: "vehicles",
          type: "index",
        },
      ],
    };
    harness.addDatabase("moje_auto.db", source);
    const published = {
      ...legacyDatabase(),
      key: harness.keys.database!,
      schema: defaultSchema(legacyDatabase().tables),
    };
    harness.addDatabase("moje_auto.encrypted.db", published);

    await expectFailure(harness, "unavailable");

    expect(harness.database("moje_auto.db")).toEqual(source);
    expect(harness.database("moje_auto.encrypted.db")).toBe(published);
  });

  it("accepts a published copy whose rows match in a different order", async () => {
    const harness = new Harness();
    await harness.vault.createKeys(["database", "files"]);
    harness.addDatabase("moje_auto.db", legacyDatabase());
    harness.addDatabase("moje_auto.encrypted.db", {
      ...legacyDatabase(),
      key: harness.keys.database!,
      tables: {
        ...legacyDatabase().tables,
        vehicle_documents: [...legacyDatabase().tables.vehicle_documents!].reverse(),
      },
    });

    await openEncryptedStorage(harness.dependencies());

    expect(harness.files.exists("document/SQLite/moje_auto.db")).toBe(false);
  });

  it("fails closed with stock SQLite without creating or keeping plaintext copies", async () => {
    const harness = new Harness();
    harness.cipherVersion = "";
    harness.addDatabase("moje_auto.db", legacyDatabase());

    await expectFailure(harness, "unavailable");

    expect(harness.database("moje_auto.db")).toEqual(legacyDatabase());
    expect(harness.files.exists("document/SQLite/moje_auto.migrating.db")).toBe(false);
    expect(harness.files.exists("document/SQLite/moje_auto.encrypted.db")).toBe(false);
  });

  it("fails closed with stock SQLite even when an encrypted database already exists", async () => {
    const harness = new Harness();
    await harness.vault.createKeys(["database", "files"]);
    harness.cipherVersion = "";
    const encrypted = { ...legacyDatabase(), key: harness.keys.database! };
    harness.addDatabase("moje_auto.encrypted.db", encrypted);

    await expectFailure(harness, "unavailable");
    expect(harness.database("moje_auto.encrypted.db")).toBe(encrypted);
  });

  it.each([
    ["disk-full export", (harness: Harness) => (harness.failExport = new Error("SQLITE_FULL"))],
    ["incomplete export", (harness: Harness) => (harness.dropRowOnExport = true)],
  ])("discards the temporary copy and keeps the source after a %s", async (_name, arrange) => {
    const harness = new Harness();
    harness.addDatabase("moje_auto.db", legacyDatabase());
    arrange(harness);

    await expectFailure(harness, "unavailable");

    expect(harness.database("moje_auto.db")).toEqual(legacyDatabase());
    expect(harness.files.exists("document/SQLite/moje_auto.migrating.db")).toBe(false);
    expect(harness.files.exists("document/SQLite/moje_auto.encrypted.db")).toBe(false);

    harness.failExport = null;
    harness.dropRowOnExport = false;
    await openEncryptedStorage(harness.dependencies());
    expect(harness.database("moje_auto.encrypted.db")?.tables).toEqual(legacyDatabase().tables);
  });

  it("removes a stale temporary copy left by an interrupted migration", async () => {
    const harness = new Harness();
    harness.addDatabase("moje_auto.db", legacyDatabase());
    harness.addDatabase("moje_auto.migrating.db", { key: "stale", tables: {}, userVersion: 0 });
    harness.files.touch("document/SQLite/moje_auto.migrating.db-journal");

    await openEncryptedStorage(harness.dependencies());

    expect(harness.files.exists("document/SQLite/moje_auto.migrating.db")).toBe(false);
    expect(harness.files.exists("document/SQLite/moje_auto.migrating.db-journal")).toBe(false);
    expect(harness.database("moje_auto.encrypted.db")?.tables).toEqual(legacyDatabase().tables);
  });

  it("reports a locked device without creating keys", async () => {
    const harness = new Harness();
    harness.locked = true;
    await expectFailure(harness, "locked");
    expect(harness.keys).toEqual({ database: undefined, files: undefined });
  });

  it.each([["database", () => ({ ...legacyDatabase(), key: "lost" })]])(
    "never replaces a missing %s key that protects existing data",
    async (_kind, database) => {
      const harness = new Harness();
      harness.addDatabase("moje_auto.encrypted.db", database());

      await expectFailure(harness, "keys-lost");

      expect(harness.keys.database).toBeUndefined();
      expect(harness.database("moje_auto.encrypted.db")).toMatchObject({ key: "lost" });
    },
  );

  it.each(["ERR_VAULT_KEY_UNAVAILABLE", "ERR_VAULT_KEYCHAIN"])(
    "offers a retry instead of an erase when reading keys fails with %s",
    async (code) => {
      const harness = new Harness();
      await harness.vault.createKeys(["database", "files"]);
      const keys = { ...harness.keys };
      const stored = { ...legacyDatabase(), key: keys.database as string };
      harness.addDatabase("moje_auto.encrypted.db", stored);
      harness.keyReadFailure = Object.assign(new Error("Temporary failure"), { code });

      await expectFailure(harness, "unavailable");
      expect(harness.keys).toEqual(keys);
      expect(harness.database("moje_auto.encrypted.db")).toBe(stored);

      harness.keyReadFailure = null;
      await openEncryptedStorage(harness.dependencies());
      expect(harness.database("moje_auto.encrypted.db")?.tables).toEqual(legacyDatabase().tables);
    },
  );

  it("never replaces a missing file key that protects encrypted files", async () => {
    const harness = new Harness();
    harness.keys.database = "key-database";
    harness.files.entries.set("document/vault/objects/photo.jpg", { key: "lost", plaintext: [] });

    await expectFailure(harness, "keys-lost");
    expect(harness.keys.files).toBeUndefined();
    expect(harness.files.exists("document/vault/objects/photo.jpg")).toBe(true);
  });

  it("replaces unreadable keys only when no data depends on them", async () => {
    const harness = new Harness();
    harness.keys = { database: "invalid", files: "invalid" };
    await openEncryptedStorage(harness.dependencies());
    expect(harness.keys.database).toMatch(/^key-database/);

    const withData = new Harness();
    withData.keys = { database: "invalid", files: "invalid" };
    withData.files.entries.set("document/vault/staging/photo.jpg", { key: "old", plaintext: [] });
    await expectFailure(withData, "keys-lost");
    expect(withData.keys.files).toBe("invalid");
  });

  it("keeps a legacy file whose encrypted copy fails authentication", async () => {
    const harness = new Harness();
    harness.tamperOnImport = true;
    const document = new Uint8Array([9, 8, 7]);
    harness.files.entries.set("document/managed-objects/objects/invoice.pdf", document);

    await expectFailure(harness, "unavailable");

    expect(harness.files.entries.get("document/managed-objects/objects/invoice.pdf")).toBe(
      document,
    );
    expect(harness.files.exists("document/vault/objects/invoice.pdf")).toBe(false);
  });

  it("completes a requested erase before opening and then creates fresh keys", async () => {
    const harness = new Harness();
    await harness.vault.createKeys(["database", "files"]);
    const previousKey = harness.keys.database;
    harness.addDatabase("moje_auto.encrypted.db", { ...legacyDatabase(), key: previousKey! });
    harness.files.touch("document/SQLite/moje_auto.encrypted.db-wal");
    harness.files.entries.set("document/vault/objects/photo.jpg", { key: "old", plaintext: [] });
    harness.files.touch("cache/vault-view/photo/photo.jpg");
    harness.files.touch("document/external-original.pdf");
    requestErase(harness.files);

    await openEncryptedStorage(harness.dependencies());

    expect(harness.keys.database).not.toBe(previousKey);
    expect(harness.database("moje_auto.encrypted.db")).toEqual({
      key: harness.keys.database,
      tables: {},
      userVersion: 0,
    });
    expect(harness.files.exists("document/SQLite/moje_auto.encrypted.db-wal")).toBe(false);
    expect(harness.files.exists("document/vault")).toBe(false);
    expect(harness.files.exists("cache/vault-view")).toBe(false);
    expect(harness.files.exists("document/external-original.pdf")).toBe(true);
    expect(harness.files.exists("document/erase-data-completed-keys")).toBe(true);
  });

  it("does not wipe again once the erase key stage completed before a restart", async () => {
    const harness = new Harness();
    requestErase(harness.files);
    await openEncryptedStorage(harness.dependencies());
    const freshKey = harness.keys.database;
    harness.database("moje_auto.encrypted.db")!.tables = {
      vehicles: [{ id: "veh-1", make: "Volvo", model: "V60" }],
    };

    await openEncryptedStorage(harness.dependencies());

    expect(harness.keys.database).toBe(freshKey);
    expect(harness.database("moje_auto.encrypted.db")?.tables).toEqual({
      vehicles: [{ id: "veh-1", make: "Volvo", model: "V60" }],
    });
  });

  it("allows an explicit recovery erase to retry when keys are lost before finish clears the marker", async () => {
    const harness = new Harness();
    requestErase(harness.files);
    await openEncryptedStorage(harness.dependencies());
    const previousKey = harness.keys.database;
    // Simulate a crash before finish removed the marker/checkpoint, followed by losing the fresh key.
    harness.keys.database = undefined;
    await expectFailure(harness, "keys-lost");

    requestErase(harness.files);
    expect(harness.files.exists("document/erase-data-completed-keys")).toBe(false);
    expect(harness.files.exists("document/erase-data-pending")).toBe(true);

    await openEncryptedStorage(harness.dependencies());

    expect(harness.keys.database).toBeDefined();
    expect(harness.keys.database).not.toBe(previousKey);
    expect(harness.files.exists("document/erase-data-completed-keys")).toBe(true);
  });

  it("aborts a pending wipe without deleting keys or recording the checkpoint when managed-objects is inaccessible", async () => {
    const harness = new Harness();
    await harness.vault.createKeys(["database", "files"]);
    const previousKey = harness.keys.database;
    harness.files.inaccessibleDirectories.add("document/managed-objects");
    requestErase(harness.files);

    await expectFailure(harness, "unavailable");

    expect(harness.keys.database).toBe(previousKey);
    expect(harness.files.exists("document/erase-data-completed-keys")).toBe(false);
    expect(harness.files.exists("document/erase-data-pending")).toBe(true);
  });

  it("fails closed when the platform has no encrypted storage", async () => {
    const harness = new Harness();
    const result = openEncryptedStorage({
      ...harness.dependencies(),
      vault: () => {
        throw new Error("unavailable");
      },
    });
    await expect(result).rejects.toMatchObject({ kind: "unavailable" });
    expect(harness.files.entries.size).toBe(0);
  });
});

describe("openEncryptedStorage with real SQLite snapshot queries", () => {
  function sqliteConnection(database: DatabaseSync, path: string): SqliteConnection {
    return {
      closeAsync: async () => undefined,
      databasePath: path,
      execAsync: async (source) => {
        database.exec(source);
      },
      getAllAsync: async <T>(source: string) => database.prepare(source).all() as T[],
      getFirstAsync: async <T>(source: string) => {
        if (source === "PRAGMA cipher_version") return { cipher_version: "4.17.0 community" } as T;
        return (database.prepare(source).get() ?? null) as T | null;
      },
    };
  }

  function populate(database: DatabaseSync, model: string, includeIndex = true) {
    database.exec(`
      CREATE TABLE vehicles (id TEXT PRIMARY KEY, model TEXT, notes TEXT, mileage INTEGER, ratio REAL, raw BLOB);
      ${includeIndex ? "CREATE INDEX vehicles_model_idx ON vehicles (model);" : ""}
    `);
    database
      .prepare("INSERT INTO vehicles VALUES (?, ?, ?, ?, ?, ?)")
      .run("v1", model, null, 120000, 6.5, new Uint8Array([0, 1, 255]));
    database
      .prepare("INSERT INTO vehicles VALUES (?, ?, ?, ?, ?, ?)")
      .run("v2", "V90", "", 0, 0.0, new Uint8Array());
  }

  it("rejects a published copy with altered cell values or schema and accepts an exact match", async () => {
    const legacy = new DatabaseSync(":memory:");
    const modified = new DatabaseSync(":memory:");
    const matching = new DatabaseSync(":memory:");
    try {
      populate(legacy, "V60");
      populate(modified, "XC60");
      populate(matching, "V60");

      const runWith = async (encryptedDb: DatabaseSync) => {
        const files = new MemoryFileSystem();
        files.touch("document/SQLite/moje_auto.db");
        files.touch("document/SQLite/moje_auto.encrypted.db");
        const vault: LocalVaultNativeModule = {
          clearTemporaryFiles: async () => undefined,
          createKeys: async () => undefined,
          decryptFile: async () => true,
          deleteKeys: async () => undefined,
          excludeFromBackup: async () => undefined,
          importFile: async () => null,
          inspectFile: async () => null,
          keyState: async () => ({ database: "present", files: "present" }),
        };
        await openEncryptedStorage({
          files,
          openDatabase: async (name) =>
            sqliteConnection(name === "moje_auto.db" ? legacy : encryptedDb, `/mem/${name}`),
          platform: "android",
          vault: () => vault,
        });
        return files;
      };

      await expect(runWith(modified)).rejects.toMatchObject({ kind: "unavailable" });
      const filesAfterMatch = await runWith(matching);
      expect(filesAfterMatch.exists("document/SQLite/moje_auto.db")).toBe(false);
    } finally {
      legacy.close();
      modified.close();
      matching.close();
    }
  });
});
