import { Directory, File, Paths } from "expo-file-system";
import { Platform } from "react-native";

import {
  maximumDocumentBytes,
  maximumVehiclePhotoBytes,
  objectStorageFailure,
  objectStorageSuccess,
  type ObjectStorage,
  type ObjectStorageResult,
  type StagedObject,
  type StagedObjectKey,
  type StoredObject,
} from "@/application/storage/object-storage";
import {
  byteSize,
  sha256Digest,
  storageObjectKey,
  isStagingKey,
} from "@/domain/files/managed-file";
import type { ManagedFileId } from "@/domain/shared/identifiers";

import { localVault } from "./local-vault";
import {
  documentPreviewDirectoryName,
  vaultDirectoryName,
  vaultViewDirectoryName,
} from "./storage-layout";

export { maximumDocumentBytes, maximumVehiclePhotoBytes };

export type ObjectDigest = Readonly<{ byteSize: number; sha256: string }>;

export interface ObjectStorageDriver {
  /** Encrypts a bounded source into a key. Returns null for empty or oversized sources. */
  importFrom(sourceUri: string, key: string, maximumBytes: number): Promise<ObjectDigest | null>;
  /** Authenticates an object and returns its plaintext metadata, or null when it was modified. */
  inspect(key: string): Promise<ObjectDigest | null>;
  /** Writes an authenticated plaintext view and returns its URI, or null when authentication fails. */
  materialize(key: string, scope: string): Promise<string | null>;
  releaseView(scope: string): Promise<void>;
  delete(key: string): Promise<void>;
  exists(key: string): boolean;
  list(prefix: string): readonly string[];
  move(fromKey: string, toKey: string): Promise<void>;
}

export class LocalObjectStorage implements ObjectStorage {
  constructor(private readonly driver: ObjectStorageDriver = new ExpoFileSystemDriver()) {}

  async stage(input: {
    extension: StagedObject["extension"];
    managedFileId: ManagedFileId;
    maximumBytes: number;
    sourceUri: string;
  }): Promise<ObjectStorageResult<StagedObject>> {
    const operation = "objectStorage.stage";
    const stagingKey = `staging/${input.managedFileId}.${input.extension}` as StagedObjectKey;

    try {
      const imported = await this.driver.importFrom(
        input.sourceUri,
        stagingKey,
        input.maximumBytes,
      );
      const length = imported?.byteSize ?? 0;
      if (!imported || length <= 0 || length > input.maximumBytes) {
        if (this.driver.exists(stagingKey)) await this.driver.delete(stagingKey);
        return objectStorageFailure("invalid-source", operation);
      }
      const size = byteSize(length);
      const hash = sha256Digest(imported.sha256);
      if (!size.ok || !hash.ok) {
        await this.driver.delete(stagingKey);
        return objectStorageFailure("integrity-failure", operation);
      }

      return objectStorageSuccess({
        byteSize: size.value,
        extension: input.extension,
        managedFileId: input.managedFileId,
        sha256: hash.value,
        stagingKey,
      });
    } catch (error) {
      await safelyDelete(this.driver, stagingKey);
      return objectStorageFailure("unavailable", operation, error);
    }
  }

  async commit(stagedObject: StagedObject): Promise<ObjectStorageResult<StoredObject>> {
    const operation = "objectStorage.commit";
    const keyResult = storageObjectKey(
      `objects/${stagedObject.managedFileId}.${stagedObject.extension}`,
    );
    if (!keyResult.ok || !isStagingKey(stagedObject.stagingKey, stagedObject.managedFileId))
      return objectStorageFailure("integrity-failure", operation);

    try {
      const destinationExists = this.driver.exists(keyResult.value);
      if (!destinationExists || !(await this.matches(keyResult.value, stagedObject))) {
        if (!this.driver.exists(stagedObject.stagingKey)) {
          return objectStorageFailure(
            destinationExists ? "integrity-failure" : "not-found",
            operation,
          );
        }
        if (!(await this.matches(stagedObject.stagingKey, stagedObject))) {
          return objectStorageFailure("integrity-failure", operation);
        }
        // Keep the verified staging copy until it can replace the damaged destination.
        if (destinationExists) await this.driver.delete(keyResult.value);
        await this.driver.move(stagedObject.stagingKey, keyResult.value);
      }
      return objectStorageSuccess({
        byteSize: stagedObject.byteSize,
        managedFileId: stagedObject.managedFileId,
        sha256: stagedObject.sha256,
        storageKey: keyResult.value,
      });
    } catch (error) {
      return objectStorageFailure("unavailable", operation, error);
    }
  }

  private async matches(key: string, expected: StagedObject): Promise<boolean> {
    const actual = await this.driver.inspect(key);
    return actual?.byteSize === expected.byteSize && actual.sha256 === expected.sha256;
  }

  async discard(stagingKey: StagedObjectKey): Promise<ObjectStorageResult<void>> {
    return this.remove(stagingKey, "objectStorage.discard");
  }

  async listStagedKeys(): Promise<ObjectStorageResult<readonly StagedObjectKey[]>> {
    const operation = "objectStorage.listStagedKeys";
    try {
      return objectStorageSuccess(
        this.driver.list("staging").map((key) => `staging/${key}` as StagedObjectKey),
      );
    } catch (error) {
      return objectStorageFailure("unavailable", operation, error);
    }
  }

  async delete(
    storageKey: Parameters<ObjectStorage["delete"]>[0],
  ): Promise<ObjectStorageResult<void>> {
    return this.remove(storageKey, "objectStorage.delete");
  }

  async openView(
    storageKey: Parameters<ObjectStorage["openView"]>[0],
    scope: string,
  ): Promise<ObjectStorageResult<string>> {
    const operation = "objectStorage.openView";
    try {
      if (!viewScopePattern.test(scope))
        return objectStorageFailure("integrity-failure", operation);
      if (!this.driver.exists(storageKey)) return objectStorageFailure("not-found", operation);
      const uri = await this.driver.materialize(storageKey, scope);
      return uri ? objectStorageSuccess(uri) : objectStorageFailure("integrity-failure", operation);
    } catch (error) {
      return objectStorageFailure("unavailable", operation, error);
    }
  }

  async releaseView(scope: string): Promise<void> {
    if (!viewScopePattern.test(scope)) return;
    try {
      await this.driver.releaseView(scope);
    } catch {
      // View caches are also removed at startup, shutdown and erase.
    }
  }

  private async remove(key: string, operation: string): Promise<ObjectStorageResult<void>> {
    try {
      if (this.driver.exists(key)) await this.driver.delete(key);
      return objectStorageSuccess(undefined);
    } catch (error) {
      return objectStorageFailure("unavailable", operation, error);
    }
  }
}

/** Stores managed files encrypted with the device-bound file key; plaintext stays in views. */
export class ExpoFileSystemDriver implements ObjectStorageDriver {
  private readonly root = new Directory(Paths.document, vaultDirectoryName);
  private readonly views = new Directory(Paths.cache, vaultViewDirectoryName);

  private async ensureDirectories(): Promise<void> {
    this.root.create({ idempotent: true, intermediates: true });
    new Directory(this.root, "staging").create({ idempotent: true, intermediates: true });
    new Directory(this.root, "objects").create({ idempotent: true, intermediates: true });
    // Exclude the vault directory before writing any object, including on first creation and after erase.
    if (Platform.OS === "ios") await localVault().excludeFromBackup([this.root.uri]);
  }

  async importFrom(
    sourceUri: string,
    key: string,
    maximumBytes: number,
  ): Promise<ObjectDigest | null> {
    await this.ensureDirectories();
    return localVault().importFile(sourceUri, this.file(key).uri, maximumBytes);
  }

  inspect(key: string): Promise<ObjectDigest | null> {
    return localVault().inspectFile(this.file(key).uri);
  }

  async materialize(key: string, scope: string): Promise<string | null> {
    const source = this.file(key);
    const directory = new Directory(this.views, scope);
    directory.create({ idempotent: true, intermediates: true });
    const target = new File(directory, source.name);
    return (await localVault().decryptFile(source.uri, target.uri)) ? target.uri : null;
  }

  async releaseView(scope: string): Promise<void> {
    const directory = new Directory(this.views, scope);
    if (directory.exists) directory.delete();
  }

  async delete(key: string): Promise<void> {
    this.file(key).delete();
  }

  exists(key: string): boolean {
    return this.file(key).exists;
  }

  list(prefix: string): readonly string[] {
    const directory = new Directory(this.root, prefix);
    return directory.exists
      ? directory
          .list()
          .map((entry) => entry.name)
          .filter((name) => !name.startsWith("."))
      : [];
  }

  async move(fromKey: string, toKey: string): Promise<void> {
    await this.file(fromKey).move(this.file(toKey), { overwrite: false });
  }

  private file(key: string): File {
    if (!storageObjectKey(key).ok || !/^(staging|objects)\/[^/.][^/]*$/.test(key)) {
      throw new Error("Managed object key must remain inside its storage directory");
    }
    return new File(this.root, ...key.split("/"));
  }
}

async function safelyDelete(driver: ObjectStorageDriver, key: string): Promise<void> {
  try {
    if (driver.exists(key)) await driver.delete(key);
  } catch {
    // Reconciliation retries cleanup after an interrupted or failed staging operation.
  }
}

export function cleanTransientDocumentFiles(preservePicker = false): void {
  for (const name of transientFileDirectories) {
    if (preservePicker && (name === "ImagePicker" || name === "ImageManipulator")) continue;
    try {
      const directory = new Directory(Paths.cache, name);
      if (directory.exists) directory.delete();
    } catch {
      // Cache cleanup is retried at the next start and must not block usable records.
    }
  }
}

const viewScopePattern = /^[A-Za-z0-9-]{1,64}$/;

export const transientFileDirectories = [
  vaultViewDirectoryName,
  documentPreviewDirectoryName,
  "document-exports",
  "DocumentPicker",
  "ImagePicker",
  "ImageManipulator",
  // Disk caches of expo-image on iOS and Android, written by releases that did not disable them.
  "com.hackemist.SDImageCache",
  "image_manager_disk_cache",
] as const;
