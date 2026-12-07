const mockDigest = jest.fn();

jest.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digest: (...arguments_: unknown[]) => mockDigest(...arguments_),
}));

import { managedFileIdFromUuidV7 } from "@/domain/shared/identifiers";

import {
  LocalObjectStorage,
  maximumVehiclePhotoBytes,
  type ObjectStorageDriver,
} from "./local-object-storage";

const managedFileId = managedFileIdFromUuidV7("018f47e2-7b31-7658-b336-34613389d00f");

describe("LocalObjectStorage", () => {
  beforeEach(() => {
    mockDigest.mockResolvedValue(new Uint8Array(32).fill(0xab).buffer);
  });

  it("stages a private copy with deterministic integrity metadata", async () => {
    const driver = new MemoryDriver(new Uint8Array([1, 2, 3]));
    const storage = new LocalObjectStorage(driver);

    const result = await storage.stage({
      extension: "jpg",
      managedFileId,
      maximumBytes: maximumVehiclePhotoBytes,
      sourceUri: "file:///selected.jpg",
    });

    expect(result).toEqual({
      ok: true,
      value: {
        byteSize: 3,
        extension: "jpg",
        managedFileId,
        sha256: "ab".repeat(32),
        stagingKey: `staging/${managedFileId}.jpg`,
      },
    });
    expect(driver.copiedSources).toEqual(["file:///selected.jpg"]);
  });

  it.each([
    [0, false],
    [64, true],
    [65, false],
  ] as const)(
    "validates the actual size of a document with unknown length (%i bytes)",
    async (size, valid) => {
      const driver = new MemoryDriver(new Uint8Array(size));
      const result = await new LocalObjectStorage(driver).stage({
        extension: "pdf",
        managedFileId,
        maximumBytes: 64,
        sourceUri: "content://provider/document",
      });

      expect(result.ok).toBe(valid);
      expect(driver.files.size).toBe(valid ? 1 : 0);
      if (!valid) expect(result).toMatchObject({ error: { kind: "invalid-source" } });
    },
  );

  it("cleans up an incomplete stream when the native import reports a size failure", async () => {
    const driver = new MemoryDriver(new Uint8Array());
    jest.spyOn(driver, "importFrom").mockImplementation(async (_uri, key) => {
      driver.files.set(key, new Uint8Array(64));
      return null;
    });

    const result = await new LocalObjectStorage(driver).stage({
      extension: "pdf",
      managedFileId,
      maximumBytes: 64,
      sourceUri: "document-bookmark:example",
    });
    expect(result).toMatchObject({ ok: false, error: { kind: "invalid-source" } });
    expect(driver.files.size).toBe(0);
  });

  it("removes a staged photo that exceeds the final size limit", async () => {
    const driver = new MemoryDriver(new Uint8Array(maximumVehiclePhotoBytes + 1));
    const storage = new LocalObjectStorage(driver);

    const result = await storage.stage({
      extension: "jpg",
      managedFileId,
      maximumBytes: maximumVehiclePhotoBytes,
      sourceUri: "file:///large.jpg",
    });

    expect(result).toMatchObject({ error: { kind: "invalid-source" }, ok: false });
    expect(driver.files.size).toBe(0);
  });

  it("commits idempotently and treats repeated deletion as success", async () => {
    const driver = new MemoryDriver(new Uint8Array([1]));
    const storage = new LocalObjectStorage(driver);
    const staged = await storage.stage({
      extension: "jpg",
      managedFileId,
      maximumBytes: maximumVehiclePhotoBytes,
      sourceUri: "file:///selected.jpg",
    });
    if (!staged.ok) throw new Error("Expected staged object");

    const first = await storage.commit(staged.value);
    const second = await storage.commit(staged.value);
    if (!first.ok) throw new Error("Expected stored object");

    expect(second).toEqual(first);
    await expect(storage.delete(first.value.storageKey)).resolves.toEqual({
      ok: true,
      value: undefined,
    });
    await expect(storage.delete(first.value.storageKey)).resolves.toEqual({
      ok: true,
      value: undefined,
    });
  });

  it("cleans up a partial copy after a disk-full failure without touching the original", async () => {
    const driver = new MemoryDriver(new Uint8Array([1, 2, 3]));
    const importFrom = driver.importFrom.bind(driver);
    const cause = new Error("ENOSPC");
    driver.importFrom = async (uri, key, maximumBytes) => {
      await importFrom(uri, key, maximumBytes);
      throw cause;
    };
    const remove = jest.spyOn(driver, "delete");
    const storage = new LocalObjectStorage(driver);

    const result = await storage.stage({
      extension: "jpg",
      managedFileId,
      maximumBytes: maximumVehiclePhotoBytes,
      sourceUri: "file:///original.jpg",
    });

    expect(result).toMatchObject({ ok: false, error: { cause, kind: "unavailable" } });
    expect(driver.files.size).toBe(0);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith(`staging/${managedFileId}.jpg`);
  });

  it("leaves failed cleanup discoverable and retries it after storage is available", async () => {
    const driver = new MemoryDriver(new Uint8Array([1]));
    const storage = new LocalObjectStorage(driver);
    mockDigest.mockRejectedValueOnce(new Error("Read interrupted"));
    const remove = jest.spyOn(driver, "delete").mockRejectedValueOnce(new Error("I/O error"));

    const result = await storage.stage({
      extension: "jpg",
      managedFileId,
      maximumBytes: maximumVehiclePhotoBytes,
      sourceUri: "file:///original.jpg",
    });
    expect(result.ok).toBe(false);
    const reopened = new LocalObjectStorage(driver);
    const pending = await reopened.listStagedKeys();
    expect(pending).toEqual({ ok: true, value: [`staging/${managedFileId}.jpg`] });
    if (!pending.ok) throw new Error("Expected pending cleanup");
    remove.mockRestore();
    await expect(reopened.discard(pending.value[0]!)).resolves.toEqual({
      ok: true,
      value: undefined,
    });
    expect(driver.files.size).toBe(0);
  });

  it("materializes a committed photo as a scoped view after the storage service is recreated", async () => {
    const driver = new MemoryDriver(new Uint8Array([1, 2, 3]));
    const firstStorage = new LocalObjectStorage(driver);
    const staged = await firstStorage.stage({
      extension: "jpg",
      managedFileId,
      maximumBytes: maximumVehiclePhotoBytes,
      sourceUri: "file:///selected.jpg",
    });
    if (!staged.ok) throw new Error("Expected staged object");
    const committed = await firstStorage.commit(staged.value);
    if (!committed.ok) throw new Error("Expected committed object");

    const reopenedStorage = new LocalObjectStorage(driver);

    await expect(
      reopenedStorage.openView(committed.value.storageKey, managedFileId),
    ).resolves.toEqual({
      ok: true,
      value: `file:///vault-view/${managedFileId}/${managedFileId}.jpg`,
    });
    expect(driver.views.has(managedFileId)).toBe(true);
    await reopenedStorage.releaseView(managedFileId);
    expect(driver.views.has(managedFileId)).toBe(false);
  });

  it("does not release plaintext for an object that fails authentication", async () => {
    const driver = new MemoryDriver(new Uint8Array([1, 2, 3]));
    const storage = new LocalObjectStorage(driver);
    const staged = await storage.stage({
      extension: "pdf",
      managedFileId,
      maximumBytes: 100,
      sourceUri: "file:///selected.pdf",
    });
    if (!staged.ok) throw new Error("Expected staged object");
    const committed = await storage.commit(staged.value);
    if (!committed.ok) throw new Error("Expected committed object");
    driver.tampered.add(committed.value.storageKey);

    await expect(
      storage.openView(committed.value.storageKey, managedFileId),
    ).resolves.toMatchObject({
      ok: false,
      error: { kind: "integrity-failure" },
    });
    expect(driver.views.size).toBe(0);
  });

  it("rejects view scopes that could leave the private view directory", async () => {
    const driver = new MemoryDriver(new Uint8Array([1]));
    const storage = new LocalObjectStorage(driver);
    const materialize = jest.spyOn(driver, "materialize");

    await expect(
      storage.openView(`objects/${managedFileId}.jpg` as never, "../outside"),
    ).resolves.toMatchObject({ ok: false, error: { kind: "integrity-failure" } });
    expect(materialize).not.toHaveBeenCalled();
  });
});

class MemoryDriver implements ObjectStorageDriver {
  readonly copiedSources: string[] = [];
  readonly files = new Map<string, Uint8Array<ArrayBuffer>>();
  readonly tampered = new Set<string>();
  readonly views = new Set<string>();

  constructor(private readonly source: Uint8Array<ArrayBuffer>) {}

  async importFrom(sourceUri: string, key: string, maximumBytes: number) {
    this.copiedSources.push(sourceUri);
    // The native vault rejects empty and oversized sources before writing an object.
    if (this.source.byteLength <= 0 || this.source.byteLength > maximumBytes) return null;
    this.files.set(key, this.source);
    return this.inspect(key);
  }

  async inspect(key: string) {
    const value = this.files.get(key);
    if (!value || this.tampered.has(key)) return null;
    const hash = await mockDigest();
    return {
      byteSize: value.byteLength,
      sha256: [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join(""),
    };
  }

  async materialize(key: string, scope: string): Promise<string | null> {
    if (!(await this.inspect(key))) return null;
    this.views.add(scope);
    return `file:///vault-view/${scope}/${key.split("/")[1]}`;
  }

  async releaseView(scope: string): Promise<void> {
    this.views.delete(scope);
  }

  async delete(key: string): Promise<void> {
    this.files.delete(key);
  }

  exists(key: string): boolean {
    return this.files.has(key);
  }

  async move(fromKey: string, toKey: string): Promise<void> {
    const value = this.files.get(fromKey);
    if (!value) throw new Error("Missing source");
    this.files.set(toKey, value);
    this.files.delete(fromKey);
  }

  list(prefix: string): readonly string[] {
    const directory = `${prefix}/`;
    return [...this.files.keys()]
      .filter((key) => key.startsWith(directory))
      .map((key) => key.slice(directory.length));
  }
}

it("retains damaged copies when neither matches the staged metadata", async () => {
  mockDigest.mockResolvedValue(new Uint8Array(32).fill(0xab).buffer);
  const driver = new MemoryDriver(new Uint8Array([1, 2, 3]));
  const storage = new LocalObjectStorage(driver);
  const staged = await storage.stage({
    extension: "pdf",
    managedFileId,
    maximumBytes: 100,
    sourceUri: "file:///source.pdf",
  });
  if (!staged.ok) throw new Error("stage");
  const destination = `objects/${managedFileId}.pdf`;
  driver.files.set(destination, new Uint8Array([9]));
  driver.files.delete(staged.value.stagingKey);
  expect(await storage.commit(staged.value)).toMatchObject({
    ok: false,
    error: { kind: "integrity-failure" },
  });
  driver.files.set(destination, new Uint8Array([9, 9, 9]));
  driver.files.set(staged.value.stagingKey, new Uint8Array([8, 8, 8]));
  mockDigest.mockResolvedValue(new Uint8Array(32).fill(0xcd).buffer);
  expect(await storage.commit(staged.value)).toMatchObject({
    ok: false,
    error: { kind: "integrity-failure" },
  });
  expect(driver.files.get(destination)).toEqual(new Uint8Array([9, 9, 9]));
  expect(driver.files.get(staged.value.stagingKey)).toEqual(new Uint8Array([8, 8, 8]));
});

it("can recover from a failed replacement without losing the verified staging copy", async () => {
  mockDigest.mockResolvedValue(new Uint8Array(32).fill(0xab).buffer);
  const content = new Uint8Array([1, 2, 3]);
  const driver = new MemoryDriver(content);
  const storage = new LocalObjectStorage(driver);
  const staged = await storage.stage({
    extension: "pdf",
    managedFileId,
    maximumBytes: 100,
    sourceUri: "file:///source.pdf",
  });
  if (!staged.ok) throw staged.error;
  const destination = `objects/${managedFileId}.pdf`;
  driver.files.set(destination, new Uint8Array([9]));
  jest.spyOn(driver, "move").mockRejectedValueOnce(new Error("I/O error"));

  expect(await storage.commit(staged.value)).toMatchObject({
    ok: false,
    error: { kind: "unavailable" },
  });
  expect(driver.files.get(staged.value.stagingKey)).toEqual(content);
  expect(await storage.commit(staged.value)).toMatchObject({
    ok: true,
    value: { storageKey: destination },
  });
  expect(driver.files.get(destination)).toEqual(content);
});

it("rejects staging paths outside this file's private slot before touching the driver", async () => {
  mockDigest.mockResolvedValue(new Uint8Array(32).fill(0xab).buffer);
  const driver = new MemoryDriver(new Uint8Array([1]));
  const storage = new LocalObjectStorage(driver);
  const staged = await storage.stage({
    extension: "pdf",
    managedFileId,
    maximumBytes: 100,
    sourceUri: "file:///source.pdf",
  });
  if (!staged.ok) throw new Error("stage");
  const move = jest.spyOn(driver, "move");
  expect(
    await storage.commit({
      ...staged.value,
      stagingKey: "../outside.pdf" as typeof staged.value.stagingKey,
    }),
  ).toMatchObject({ ok: false, error: { kind: "integrity-failure" } });
  expect(move).not.toHaveBeenCalled();
});
