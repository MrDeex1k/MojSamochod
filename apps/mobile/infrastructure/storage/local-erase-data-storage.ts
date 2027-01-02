import { Directory, File, Paths } from "expo-file-system";
import { Image as ExpoImage } from "expo-image";
import {
  eraseStages,
  type EraseStage,
  type EraseDataStorage,
} from "@/application/storage/erase-all-data";
import type { AppDatabase } from "@/infrastructure/database/database";
import { clearUserData } from "@/infrastructure/database/clear-user-data";
import { clearTemporaryFiles } from "./local-vault";
import {
  eraseCheckpointName,
  eraseKeysStage,
  eraseMarkerName,
  legacyObjectDirectoryName,
  vaultDirectoryName,
} from "./storage-layout";

/**
 * Erases user data in restart-safe stages. The pending marker survives `finish` until the
 * storage bootstrap has removed the database files and rotated the vault keys while no
 * connection was open; a later `resume` then clears the remaining checkpoints.
 */
export class LocalEraseDataStorage implements EraseDataStorage {
  private readonly marker = new File(Paths.document, eraseMarkerName);
  constructor(private readonly database: AppDatabase) {}

  async isPending() {
    return this.marker.exists;
  }
  async begin() {
    if (this.marker.exists) return;
    // Checkpoints left by an interrupted finish must not skip work of a new erase.
    this.removeCheckpoints();
    this.marker.create();
  }
  async clearDatabase() {
    clearUserData(this.database);
  }
  async clearFiles() {
    for (const name of [vaultDirectoryName, legacyObjectDirectoryName]) {
      const managed = new Directory(Paths.document, name);
      managed.create({ idempotent: true, intermediates: true });
      managed.delete();
    }

    // The OS can purge the cache directory. Recreate it idempotently before listing:
    // Expo's exists also returns false for inaccessible paths, so do not skip errors.
    const cache = new Directory(Paths.cache);
    if (!cache.exists) cache.create({ idempotent: true });
    for (const entry of cache.list()) entry.delete();
    await ExpoImage.clearDiskCache();
    await ExpoImage.clearMemoryCache();
    await clearTemporaryFiles();
  }
  private checkpoint(stage: string) {
    return new File(Paths.document, eraseCheckpointName(stage));
  }
  async runStage(stage: EraseStage, work: () => Promise<void>) {
    const completed = this.checkpoint(stage);
    if (completed.exists) return;
    await work();
    completed.create();
  }
  private removeCheckpoints() {
    for (const stage of [...eraseStages, eraseKeysStage]) {
      const checkpoint = this.checkpoint(stage);
      if (checkpoint.exists) checkpoint.delete();
    }
  }
  async finish() {
    if (!this.checkpoint(eraseKeysStage).exists) return;
    this.removeCheckpoints();
    if (this.marker.exists) this.marker.delete();
  }
}
