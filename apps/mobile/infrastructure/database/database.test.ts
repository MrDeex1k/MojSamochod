const mockExecAsync = jest.fn();
const mockCloseAsync = jest.fn();
const mockOpenDatabaseAsync = jest.fn();
const mockDrizzle = jest.fn();
const mockMigrate = jest.fn();

jest.mock("expo-sqlite", () => ({
  openDatabaseAsync: (...arguments_: unknown[]) => mockOpenDatabaseAsync(...arguments_),
}));

jest.mock("drizzle-orm/expo-sqlite", () => ({
  drizzle: (...arguments_: unknown[]) => mockDrizzle(...arguments_),
}));

jest.mock("drizzle-orm/expo-sqlite/migrator", () => ({
  migrate: (...arguments_: unknown[]) => mockMigrate(...arguments_),
}));

const mockOpenEncryptedStorage = jest.fn();
jest.mock("@/infrastructure/storage/local-storage-bootstrap", () => ({
  openEncryptedStorage: (...arguments_: unknown[]) => mockOpenEncryptedStorage(...arguments_),
}));

jest.mock("./migrations/migrations", () => ({
  __esModule: true,
  default: { journal: { entries: [] }, migrations: {} },
}));

import { databaseName, initializeDatabase, storageDependencies } from "./database";

describe("initializeDatabase", () => {
  beforeEach(() => {
    mockExecAsync.mockResolvedValue(undefined);
    mockCloseAsync.mockResolvedValue(undefined);
    const connection = { closeAsync: mockCloseAsync, execAsync: mockExecAsync };
    mockOpenDatabaseAsync.mockResolvedValue(connection);
    mockOpenEncryptedStorage.mockResolvedValue(connection);
    mockDrizzle.mockReturnValue({ kind: "drizzle-database" });
    mockMigrate.mockResolvedValue(undefined);
  });

  it("opens only the verified encrypted database before configuring WAL and migrations", async () => {
    const handle = await initializeDatabase();

    expect(databaseName).toBe("moje_auto.encrypted.db");
    expect(mockOpenEncryptedStorage).toHaveBeenCalledWith(storageDependencies);
    expect(mockOpenDatabaseAsync).not.toHaveBeenCalled();
    expect(mockOpenEncryptedStorage.mock.invocationCallOrder[0]).toBeLessThan(
      mockExecAsync.mock.invocationCallOrder[0],
    );
    expect(mockExecAsync).toHaveBeenCalledWith(
      "PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;",
    );
    expect(mockMigrate).toHaveBeenCalledWith(
      { kind: "drizzle-database" },
      { journal: { entries: [] }, migrations: {} },
    );
    expect(mockExecAsync.mock.invocationCallOrder[0]).toBeLessThan(
      mockMigrate.mock.invocationCallOrder[0],
    );
    expect(handle.database).toEqual({ kind: "drizzle-database" });

    await handle.close();
    expect(mockCloseAsync).toHaveBeenCalledTimes(1);
  });

  it("supplies the native vault key only to keyed connections", async () => {
    await storageDependencies.openDatabase("moje_auto.encrypted.db", true);
    await storageDependencies.openDatabase("moje_auto.db", false);

    expect(mockOpenDatabaseAsync).toHaveBeenNthCalledWith(1, "moje_auto.encrypted.db", {
      useVaultKey: true,
    });
    expect(mockOpenDatabaseAsync).toHaveBeenNthCalledWith(2, "moje_auto.db", undefined);
  });

  it("does not open any database when encrypted storage is unavailable", async () => {
    const failure = new Error("Local storage is unavailable");
    mockOpenEncryptedStorage.mockRejectedValueOnce(failure);

    await expect(initializeDatabase()).rejects.toBe(failure);
    expect(mockExecAsync).not.toHaveBeenCalled();
    expect(mockMigrate).not.toHaveBeenCalled();
  });

  it("closes the SQLite connection when migration fails", async () => {
    mockMigrate.mockRejectedValue(new Error("Migration failed"));

    await expect(initializeDatabase()).rejects.toThrow("Migration failed");
    expect(mockCloseAsync).toHaveBeenCalledTimes(1);
  });

  it("preserves the migration error when closing the failed connection also fails", async () => {
    const migrationError = new Error("Migration failed");
    mockMigrate.mockRejectedValue(migrationError);
    mockCloseAsync.mockRejectedValue(new Error("Close failed"));

    await expect(initializeDatabase()).rejects.toBe(migrationError);
    expect(mockCloseAsync).toHaveBeenCalledTimes(1);
  });
});
