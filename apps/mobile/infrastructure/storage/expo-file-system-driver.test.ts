const mockExistingDirectories = new Set<string>();
const mockCalls: string[] = [];

jest.mock("expo-file-system", () => {
  class Entry {
    readonly uri: string;
    constructor(root: { uri: string } | string, ...parts: string[]) {
      this.uri = [typeof root === "string" ? root : root.uri, ...parts].join("/");
    }
    get name() {
      return this.uri.split("/").pop() ?? "";
    }
  }
  class Directory extends Entry {
    get exists() {
      return mockExistingDirectories.has(this.uri);
    }
    create() {
      mockExistingDirectories.add(this.uri);
      mockCalls.push(`mkdir:${this.uri}`);
    }
    list() {
      return [];
    }
  }
  class File extends Entry {
    get exists() {
      return false;
    }
  }
  return {
    Directory,
    File,
    Paths: { cache: { uri: "file:///cache" }, document: { uri: "file:///document" } },
  };
});

const mockExcludeFromBackup = jest.fn(async (paths: readonly string[]) => {
  mockCalls.push(`exclude:${paths.join(",")}`);
});
const mockImportFile = jest.fn(async (_source: string, destination: string) => {
  mockCalls.push(`import:${destination}`);
  return { byteSize: 3, sha256: "ab".repeat(32) };
});

jest.mock("./local-vault", () => ({
  localVault: () => ({
    excludeFromBackup: mockExcludeFromBackup,
    importFile: mockImportFile,
  }),
}));

import { Platform } from "react-native";

import { ExpoFileSystemDriver } from "./local-object-storage";

describe("ExpoFileSystemDriver", () => {
  const originalPlatform = Platform.OS;

  beforeEach(() => {
    mockExistingDirectories.clear();
    mockCalls.length = 0;
    mockExcludeFromBackup.mockClear();
    mockImportFile.mockClear();
    Object.defineProperty(Platform, "OS", { configurable: true, value: "ios" });
  });

  afterAll(() => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: originalPlatform });
  });

  it("excludes the vault directory from iOS backup before writing the first object and after erase", async () => {
    const driver = new ExpoFileSystemDriver();

    await driver.importFrom(
      "file:///source.jpg",
      "staging/018f47e2-7b31-7658-b336-34613389d00f.jpg",
      64,
    );

    expect(mockCalls).toEqual([
      "mkdir:file:///document/vault",
      "mkdir:file:///document/vault/staging",
      "mkdir:file:///document/vault/objects",
      "exclude:file:///document/vault",
      "import:file:///document/vault/staging/018f47e2-7b31-7658-b336-34613389d00f.jpg",
    ]);

    // Simulate an erase removing the vault directory and recreating it on the next import.
    mockExistingDirectories.clear();
    mockCalls.length = 0;

    await driver.importFrom(
      "file:///second.jpg",
      "staging/018f47e2-7b31-7658-b336-34613389d00f.jpg",
      64,
    );

    expect(mockCalls.indexOf("exclude:file:///document/vault")).toBeGreaterThan(-1);
    expect(mockCalls.indexOf("exclude:file:///document/vault")).toBeLessThan(
      mockCalls.indexOf(
        "import:file:///document/vault/staging/018f47e2-7b31-7658-b336-34613389d00f.jpg",
      ),
    );
  });

  it("does not create the vault directory when listing an absent prefix", () => {
    const driver = new ExpoFileSystemDriver();

    expect(driver.list("staging")).toEqual([]);
    expect(mockExistingDirectories.size).toBe(0);
    expect(mockCalls).toEqual([]);
  });

  it("skips iOS backup exclusion calls on Android", async () => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "android" });
    const driver = new ExpoFileSystemDriver();

    await driver.importFrom(
      "file:///source.jpg",
      "staging/018f47e2-7b31-7658-b336-34613389d00f.jpg",
      64,
    );

    expect(mockExcludeFromBackup).not.toHaveBeenCalled();
    expect(mockImportFile).toHaveBeenCalledTimes(1);
  });
});
