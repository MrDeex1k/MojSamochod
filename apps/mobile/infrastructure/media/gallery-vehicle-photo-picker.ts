import { Directory, File, Paths } from "expo-file-system";
import * as ImageManipulator from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { Platform } from "react-native";

import type {
  VehiclePhotoPicker,
  VehiclePhotoSelectionResult,
} from "@/application/storage/vehicle-photo-picker";
import { clearTemporaryFiles } from "@/infrastructure/storage/local-vault";
export type {
  VehiclePhotoPicker,
  VehiclePhotoSelectionResult,
} from "@/application/storage/vehicle-photo-picker";

const markerName = "vehicle-photo-picker-owner";
const markerLifetimeMs = 24 * 60 * 60 * 1000;

export class GalleryVehiclePhotoPicker implements VehiclePhotoPicker {
  private selecting = false;
  private detached = false;
  private detachPendingSelection?: () => void;
  private recovery?: Promise<void>;
  private recovered?: { owner: string; result: VehiclePhotoSelectionResult };

  private get marker() {
    return new File(Paths.cache, markerName);
  }

  async select(owner: string): Promise<VehiclePhotoSelectionResult> {
    if (this.selecting || this.detached) return { kind: "cancelled" };
    this.selecting = true;
    try {
      if (Platform.OS === "android") {
        await this.recovery;
        // Drain an older result before assigning the system picker to this form.
        await ImagePicker.getPendingResultAsync();
        if (this.detached) return { kind: "cancelled" };
        this.recovered = undefined;
        this.marker.write(owner);
      }
      const selection = ImagePicker.launchImageLibraryAsync({
        allowsEditing: true,
        aspect: [1, 1],
        mediaTypes: ["images"],
        quality: 1,
        selectionLimit: 1,
      });
      const result =
        Platform.OS === "android"
          ? await Promise.race([
              selection,
              new Promise<undefined>((resolve) => {
                this.detachPendingSelection = () => resolve(undefined);
              }),
            ])
          : await selection;
      if (!result) return { kind: "cancelled" };
      this.detachPendingSelection = undefined;
      return await processResult(result);
    } catch (cause) {
      return { cause, kind: "unavailable" };
    } finally {
      // The iOS picker leaves the unencrypted original in the temporary directory.
      if (Platform.OS === "ios") await clearTemporaryFiles().catch(() => undefined);
      // A native result can outlive the React surface that launched it. Keep its
      // marker until the replacement surface can read the Expo pending result.
      if (!this.detached || !this.detachPendingSelection) this.clearOwner();
      this.detachPendingSelection = undefined;
      this.selecting = false;
    }
  }

  detachSelection(): void {
    this.detached = true;
    this.detachPendingSelection?.();
  }

  /** Keeps picker inputs across bootstrap when Android has not dispatched its result yet. */
  async recoverBeforeCleanup(): Promise<boolean> {
    if (Platform.OS !== "android") return false;
    await this.recoverPending();
    try {
      return !!this.recovered || this.marker.exists;
    } catch {
      return !!this.recovered;
    }
  }

  async isRestoring(owner: string): Promise<boolean> {
    if (Platform.OS !== "android" || this.selecting) return false;
    await this.recoverPending();
    if (this.recovered) return this.recovered.owner === owner;
    try {
      const marker = this.marker;
      return marker.exists && marker.textSync() === owner;
    } catch {
      return false;
    }
  }

  async takeRecovered(
    owner: string,
    signal?: AbortSignal,
  ): Promise<VehiclePhotoSelectionResult | undefined> {
    await this.recoverPending();
    if (signal?.aborted || this.recovered?.owner !== owner) return undefined;
    const { result } = this.recovered;
    this.recovered = undefined;
    return result;
  }

  async abandonRecovery(owner: string): Promise<void> {
    if (Platform.OS !== "android" || this.selecting) return;
    await this.recovery;
    if (this.recovered?.owner === owner) this.recovered = undefined;
    const marker = this.marker;
    if (marker.exists && marker.textSync() === owner) this.clearOwner();
  }

  forgetRecovered(): void {
    this.recovered = undefined;
  }

  private recoverPending(): Promise<void> {
    if (Platform.OS !== "android" || this.selecting || this.recovered) return Promise.resolve();
    this.recovery ??= this.readPending().finally(() => {
      this.recovery = undefined;
    });
    return this.recovery;
  }

  private async readPending(): Promise<void> {
    let owner: string | undefined;
    try {
      const marker = this.marker;
      if (!marker.exists) return;
      if (
        marker.modificationTime !== null &&
        Date.now() - marker.modificationTime > markerLifetimeMs
      ) {
        this.clearOwner();
        return;
      }
      owner = marker.textSync();
      const pending = await ImagePicker.getPendingResultAsync();
      if (pending === null) return;
      this.clearOwner();
      this.recovered = {
        owner,
        result:
          "canceled" in pending
            ? await processResult(pending)
            : { kind: "unavailable", cause: pending },
      };
    } catch (cause) {
      this.clearOwner();
      if (owner) this.recovered = { owner, result: { kind: "unavailable", cause } };
    }
  }

  private clearOwner(): void {
    if (Platform.OS !== "android") return;
    try {
      const marker = this.marker;
      if (marker.exists) marker.delete();
    } catch {
      // Android can purge the cache while the picker is open.
    }
  }
}

async function processResult(
  result: ImagePicker.ImagePickerResult,
): Promise<VehiclePhotoSelectionResult> {
  if (result.canceled || !result.assets[0]) return { kind: "cancelled" };
  const asset = result.assets[0];
  const sourceSide = Math.min(asset.width, asset.height);
  if (sourceSide <= 0) throw new Error("Invalid photo dimensions");
  const side = Math.min(sourceSide, 2048);
  const processed = await ImageManipulator.manipulateAsync(
    asset.uri,
    [
      ...(asset.width === asset.height
        ? []
        : [
            {
              crop: {
                originX: Math.floor((asset.width - sourceSide) / 2),
                originY: Math.floor((asset.height - sourceSide) / 2),
                width: sourceSide,
                height: sourceSide,
              },
            },
          ]),
      { resize: { height: side, width: side } },
    ],
    { compress: 0.85, format: ImageManipulator.SaveFormat.JPEG },
  );
  discardPickerCopy(asset.uri);
  return {
    kind: "selected",
    mimeType: "image/jpeg",
    originalName: asset.fileName ?? "vehicle-photo.jpg",
    uri: processed.uri,
  };
}

/** Removes the picker's unencrypted intermediate copy; startup cleanup covers any failure. */
function discardPickerCopy(uri: string): void {
  try {
    const pickerCache = new Directory(Paths.cache, "ImagePicker").uri;
    const copy = new File(uri);
    if (copy.uri.startsWith(pickerCache) && copy.exists) copy.delete();
  } catch {
    // The original stays in the gallery; only the app-owned cache copy is removed.
  }
}
