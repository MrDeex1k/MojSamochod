import type { ByteSize, Sha256Digest, StorageObjectKey } from "@/domain/files/managed-file";
import type { ManagedFileId } from "@/domain/shared/identifiers";

declare const stagedObjectKeyBrand: unique symbol;

export const maximumDocumentBytes = 20 * 1024 * 1024;
export const maximumVehiclePhotoBytes = 5 * 1024 * 1024;

export type StagedObjectKey = string & { readonly [stagedObjectKeyBrand]: true };

export type ObjectStorageErrorKind =
  | "integrity-failure"
  | "invalid-source"
  | "not-found"
  | "unavailable";

export type ObjectStorageError = Readonly<{
  cause?: unknown;
  kind: ObjectStorageErrorKind;
  operation: string;
}>;

export type ObjectStorageResult<T> =
  | Readonly<{ error: ObjectStorageError; ok: false }>
  | Readonly<{ ok: true; value: T }>;

export type StagedObject = Readonly<{
  byteSize: ByteSize;
  extension: "jpg" | "pdf" | "png";
  managedFileId: ManagedFileId;
  sha256: Sha256Digest;
  stagingKey: StagedObjectKey;
}>;

export type StoredObject = Readonly<{
  byteSize: ByteSize;
  managedFileId: ManagedFileId;
  sha256: Sha256Digest;
  storageKey: StorageObjectKey;
}>;

export interface ObjectStorage {
  /** Encrypts an external URI into private staging storage and records plaintext integrity metadata. */
  stage(
    input: Readonly<{
      extension: StagedObject["extension"];
      managedFileId: ManagedFileId;
      maximumBytes: number;
      sourceUri: string;
    }>,
  ): Promise<ObjectStorageResult<StagedObject>>;

  /** Makes a staged object durable. Repeating the same commit must return the same stored object. */
  commit(stagedObject: StagedObject): Promise<ObjectStorageResult<StoredObject>>;

  /** Removes an uncommitted object. Missing staging objects are treated as successfully discarded. */
  discard(stagingKey: StagedObjectKey): Promise<ObjectStorageResult<void>>;

  /** Lists private staging objects so reconciliation can remove copies without database metadata. */
  listStagedKeys(): Promise<ObjectStorageResult<readonly StagedObjectKey[]>>;

  /** Removes a durable object. Missing objects are treated as successfully deleted. */
  delete(storageKey: StorageObjectKey): Promise<ObjectStorageResult<void>>;

  /**
   * Decrypts an authenticated durable object into a private, short-lived view file for native
   * rendering. Views share a scope so a caller can release every plaintext copy it requested.
   */
  openView(storageKey: StorageObjectKey, scope: string): Promise<ObjectStorageResult<string>>;

  /** Removes the plaintext view files of a scope. Missing views are treated as released. */
  releaseView(scope: string): Promise<void>;
}

export function objectStorageFailure<T = never>(
  kind: ObjectStorageErrorKind,
  operation: string,
  cause?: unknown,
): ObjectStorageResult<T> {
  return { error: { cause, kind, operation }, ok: false };
}

export function objectStorageSuccess<T>(value: T): ObjectStorageResult<T> {
  return { ok: true, value };
}
