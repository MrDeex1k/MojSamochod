const moves: { from: string; options: unknown; to: string }[] = [];
const directoryOperations: { action: string; options?: unknown; uri: string }[] = [];
let mockDirectoryExists = false;
let mockFailDirectoryCreate = false;
let mockFailDirectoryDelete = false;

jest.mock("expo-file-system", () => {
  class Entry {
    readonly uri: string;
    constructor(root: { uri: string } | string, ...parts: string[]) {
      this.uri = [typeof root === "string" ? root : root.uri, ...parts].join("/");
    }
    get exists() {
      return mockDirectoryExists;
    }
  }
  class Directory extends Entry {
    create(options?: unknown) {
      directoryOperations.push({ action: "create", options, uri: this.uri });
      if (mockFailDirectoryCreate) throw new Error("EACCES");
    }
    delete() {
      directoryOperations.push({ action: "delete", uri: this.uri });
      if (mockFailDirectoryDelete) throw new Error("Unable to delete directory");
    }
  }
  class File extends Entry {
    move() {
      throw new Error("The asynchronous move must not be used for database publishing");
    }
    moveSync(destination: Entry, options: unknown) {
      moves.push({ from: this.uri, options, to: destination.uri });
    }
  }
  return {
    Directory,
    File,
    Paths: { cache: { uri: "file:///cache" }, document: { uri: "file:///document" } },
  };
});

import { expoStorageFileSystem } from "./expo-storage-file-system";

describe("expoStorageFileSystem", () => {
  beforeEach(() => {
    moves.length = 0;
    directoryOperations.length = 0;
    mockDirectoryExists = false;
    mockFailDirectoryCreate = false;
    mockFailDirectoryDelete = false;
  });

  it("finishes a move before returning, without overwriting the destination", () => {
    expoStorageFileSystem.move(
      "document/SQLite/moje_auto.migrating.db",
      "document/SQLite/moje_auto.encrypted.db",
    );

    expect(moves).toEqual([
      {
        from: "file:///document/SQLite/moje_auto.migrating.db",
        options: { overwrite: false },
        to: "file:///document/SQLite/moje_auto.encrypted.db",
      },
    ]);
  });

  it("deletes directories without gating on exists so inaccessible directories fail closed", () => {
    expoStorageFileSystem.deleteDirectory("document/managed-objects");

    expect(directoryOperations).toEqual([
      {
        action: "create",
        options: { idempotent: true, intermediates: true },
        uri: "file:///document/managed-objects",
      },
      { action: "delete", uri: "file:///document/managed-objects" },
    ]);
  });

  it("propagates errors when deleting an inaccessible directory fails", () => {
    mockFailDirectoryDelete = true;
    expect(() => expoStorageFileSystem.deleteDirectory("document/managed-objects")).toThrow(
      "Unable to delete directory",
    );

    mockFailDirectoryDelete = false;
    mockFailDirectoryCreate = true;
    expect(() => expoStorageFileSystem.deleteDirectory("document/managed-objects")).toThrow(
      "EACCES",
    );

    mockFailDirectoryCreate = false;
    mockDirectoryExists = true;
    expect(() => expoStorageFileSystem.deleteDirectory("document/managed-objects")).toThrow(
      "Directory still exists after deletion",
    );
  });

  it("rejects paths that leave the application directories", () => {
    expect(() => expoStorageFileSystem.exists("document/../secrets")).toThrow(
      "Storage paths must stay inside an application directory",
    );
    expect(() => expoStorageFileSystem.exists("tmp/file")).toThrow("Unknown storage root");
  });
});
