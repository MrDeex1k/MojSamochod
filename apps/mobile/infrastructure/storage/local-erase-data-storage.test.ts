const mockPaths = new Set<string>();
let mockFailDeletion = false;
let mockFailList = false;
jest.mock("expo-file-system", () => {
  class MockFile {
    path: string;
    constructor(...parts: string[]) {
      this.path = parts.join("/");
    }
    get exists() {
      return mockPaths.has(this.path);
    }
    create() {
      mockPaths.add(this.path);
    }
    delete() {
      mockPaths.delete(this.path);
    }
  }
  class MockDirectory {
    path: string;
    constructor(...parts: string[]) {
      this.path = parts.join("/");
    }
    get exists() {
      return (
        mockPaths.has(this.path) || [...mockPaths].some((path) => path.startsWith(this.path + "/"))
      );
    }
    list() {
      if (mockFailList || !this.exists) throw new Error("Could not list directory");
      const names = new Set(
        [...mockPaths]
          .filter((path) => path.startsWith(this.path + "/"))
          .map((path) => path.slice(this.path.length + 1).split("/")[0]),
      );
      return [...names].map((name) => {
        const path = `${this.path}/${name}`;
        return [...mockPaths].some((entry) => entry.startsWith(path + "/"))
          ? new MockDirectory(path)
          : new MockFile(path);
      });
    }
    create() {
      mockPaths.add(this.path);
    }
    delete() {
      if (mockFailDeletion && this.path === "/cache/DocumentPicker") throw new Error("I/O error");
      for (const path of mockPaths)
        if (path === this.path || path.startsWith(this.path + "/")) mockPaths.delete(path);
    }
  }
  return {
    Paths: { document: "/documents", cache: "/cache" },
    File: MockFile,
    Directory: MockDirectory,
  };
});
const mockClearDiskCache = jest.fn();
const mockClearMemoryCache = jest.fn();
jest.mock("expo-image", () => ({
  Image: {
    clearDiskCache: () => mockClearDiskCache(),
    clearMemoryCache: () => mockClearMemoryCache(),
  },
}));
jest.mock("@/infrastructure/database/clear-user-data", () => ({ clearUserData: jest.fn() }));
const mockClearTemporaryFiles = jest.fn();
jest.mock("./local-vault", () => ({ clearTemporaryFiles: () => mockClearTemporaryFiles() }));
import { LocalEraseDataStorage } from "./local-erase-data-storage";
import { EraseAllData } from "@/application/storage/erase-all-data";
import type { AppDatabase } from "@/infrastructure/database/database";

const make = () =>
  new EraseAllData(new LocalEraseDataStorage({} as AppDatabase), async () => ({ ok: true }));

const marker = "/documents/erase-data-pending";
const keysCheckpoint = "/documents/erase-data-completed-keys";
/** Simulates the storage bootstrap wiping databases and rotating keys with no open connection. */
const rotateKeys = () => mockPaths.add(keysCheckpoint);
const outsideErase = () =>
  [...mockPaths].filter(
    (path) => path !== "/cache" && path !== marker && !path.startsWith("/documents/erase-data-"),
  );

beforeEach(() => {
  mockPaths.clear();
  mockFailDeletion = false;
  mockFailList = false;
  mockClearDiskCache.mockReset().mockResolvedValue(true);
  mockClearMemoryCache.mockReset().mockResolvedValue(true);
  mockClearTemporaryFiles.mockReset().mockResolvedValue(undefined);
});

it("clears both disk and memory image caches before completing file erasure", async () => {
  mockClearMemoryCache.mockRejectedValueOnce(new Error("Cache error"));
  expect((await make().erase()).ok).toBe(false);
  expect(mockPaths.has("/documents/erase-data-completed-files")).toBe(false);
  expect((await make().resume()).ok).toBe(true);
  expect(mockClearDiskCache).toHaveBeenCalledTimes(2);
  expect(mockClearMemoryCache).toHaveBeenCalledTimes(2);
  expect(mockPaths.has("/documents/erase-data-completed-files")).toBe(true);
});

it("keeps the erase pending until temporary picker originals are removed", async () => {
  mockClearTemporaryFiles.mockRejectedValueOnce(new Error("I/O error"));
  expect((await make().erase()).ok).toBe(false);
  expect(mockPaths.has("/documents/erase-data-completed-files")).toBe(false);
  expect((await make().resume()).ok).toBe(true);
  expect(mockClearTemporaryFiles).toHaveBeenCalledTimes(2);
  expect(mockPaths.has("/documents/erase-data-completed-files")).toBe(true);
});

it("removes picker and image-processing copies and retains the marker until every directory is cleared", async () => {
  for (const path of [
    "/documents/managed-objects/objects/doc.pdf",
    "/cache/DocumentPicker/doc.pdf",
    "/cache/ImagePicker/photo.jpg",
    "/cache/ImageManipulator/photo.jpg",
    "/cache/document-previews/page.png",
    "/cache/document-exports/old.json",
    "/cache/native-picker-copy.jpg",
    "/originals/doc.pdf",
  ])
    mockPaths.add(path);
  mockFailDeletion = true;
  expect((await make().erase()).ok).toBe(false);
  expect(mockPaths.has("/documents/erase-data-pending")).toBe(true);
  mockFailDeletion = false;
  expect((await make().resume()).ok).toBe(true);
  expect(outsideErase()).toEqual(["/originals/doc.pdf"]);
  rotateKeys();
  expect((await make().resume()).ok).toBe(true);
  expect([...mockPaths]).toEqual(["/originals/doc.pdf"]);
});

it("completes erasure when the OS has removed the cache directory", async () => {
  mockPaths.add("/documents/managed-objects/objects/doc.pdf");
  mockPaths.add("/documents/vault/objects/doc");
  expect((await make().erase()).ok).toBe(true);
  expect(outsideErase()).toEqual([]);
  expect(mockPaths.has(marker)).toBe(true);
});

it("retains the pending marker when cache listing fails and resumes when accessible", async () => {
  const pickerCopy = "/cache/native-picker-copy.jpg";
  mockPaths.add(pickerCopy);
  mockFailList = true;
  expect((await make().erase()).ok).toBe(false);
  expect(mockPaths.has("/documents/erase-data-pending")).toBe(true);
  expect(mockPaths.has(pickerCopy)).toBe(true);
  mockFailList = false;
  expect((await make().resume()).ok).toBe(true);
  rotateKeys();
  expect((await make().resume()).ok).toBe(true);
  expect(mockPaths.size).toBe(0);
});

it("resumes only outstanding stages after notification failure, including across a restart", async () => {
  const db = {} as AppDatabase;
  const storage = new LocalEraseDataStorage(db);
  const doc = "/documents/managed-objects/objects/doc.pdf";
  mockPaths.add(doc);
  const erase = new EraseAllData(storage, async () => {
    throw new Error("Native failure");
  });
  expect((await erase.erase()).ok).toBe(false);
  expect(mockPaths.has(doc)).toBe(false);
  rotateKeys();
  const restarted = new LocalEraseDataStorage(db);
  const removeFiles = jest.spyOn(restarted, "clearFiles");
  const clearDatabase = jest.spyOn(restarted, "clearDatabase");
  expect((await new EraseAllData(restarted, async () => ({ ok: true })).resume()).ok).toBe(true);
  expect(removeFiles).not.toHaveBeenCalled();
  expect(clearDatabase).not.toHaveBeenCalled();
  expect(mockPaths.has("/documents/erase-data-pending")).toBe(false);
});

it("keeps the marker until the bootstrap rotated keys, then clears every checkpoint", async () => {
  mockPaths.add("/documents/vault/objects/photo");
  expect((await make().erase()).ok).toBe(true);
  expect(mockPaths.has(marker)).toBe(true);
  expect(mockPaths.has("/documents/erase-data-completed-files")).toBe(true);
  rotateKeys();
  const restarted = new LocalEraseDataStorage({} as AppDatabase);
  const removeFiles = jest.spyOn(restarted, "clearFiles");
  expect((await new EraseAllData(restarted, async () => ({ ok: true })).resume()).ok).toBe(true);
  expect(removeFiles).not.toHaveBeenCalled();
  expect([...mockPaths]).toEqual(["/cache"]);
});

it("ignores checkpoints left by an interrupted finish when a new erase begins", async () => {
  rotateKeys();
  mockPaths.add("/documents/erase-data-completed-files");
  mockPaths.add("/documents/vault/objects/photo");
  expect((await make().erase()).ok).toBe(true);
  expect(mockPaths.has("/documents/vault/objects/photo")).toBe(false);
  expect(mockPaths.has(marker)).toBe(true);
  expect(mockPaths.has(keysCheckpoint)).toBe(false);
});
