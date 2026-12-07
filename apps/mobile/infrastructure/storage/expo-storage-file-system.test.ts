const moves: { from: string; options: unknown; to: string }[] = [];

jest.mock("expo-file-system", () => {
  class Entry {
    readonly uri: string;
    constructor(root: { uri: string } | string, ...parts: string[]) {
      this.uri = [typeof root === "string" ? root : root.uri, ...parts].join("/");
    }
    get exists() {
      return false;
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
    Directory: Entry,
    File,
    Paths: { cache: { uri: "file:///cache" }, document: { uri: "file:///document" } },
  };
});

import { expoStorageFileSystem } from "./expo-storage-file-system";

describe("expoStorageFileSystem", () => {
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

  it("rejects paths that leave the application directories", () => {
    expect(() => expoStorageFileSystem.exists("document/../secrets")).toThrow(
      "Storage paths must stay inside an application directory",
    );
    expect(() => expoStorageFileSystem.exists("tmp/file")).toThrow("Unknown storage root");
  });
});
