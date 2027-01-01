let mockOwner: string | undefined;
const mockPendingResult = jest.fn();
const mockDeletedCopies: string[] = [];
jest.mock("expo-file-system", () => ({
  Paths: { cache: "file:///cache" },
  Directory: class {
    uri: string;
    constructor(...parts: string[]) {
      this.uri = parts.join("/") + "/";
    }
  },
  File: class {
    uri: string;
    constructor(...parts: string[]) {
      this.uri = parts.join("/");
    }
    get exists() {
      if (this.uri.startsWith("file:///cache/ImagePicker/")) return true;
      return mockOwner !== undefined;
    }
    modificationTime = null;
    write(value: string) {
      mockOwner = value;
    }
    textSync() {
      return mockOwner;
    }
    delete() {
      if (this.uri.startsWith("file:///cache/ImagePicker/")) mockDeletedCopies.push(this.uri);
      else mockOwner = undefined;
    }
  },
}));

const mockClearTemporaryFiles = jest.fn(async () => undefined);
jest.mock("@/infrastructure/storage/local-vault", () => ({
  clearTemporaryFiles: () => mockClearTemporaryFiles(),
}));

const mockRequestPermission = jest.fn();
const mockLaunchImageLibrary = jest.fn();
const mockManipulate = jest.fn();

jest.mock("expo-image-picker", () => ({
  getPendingResultAsync: () => mockPendingResult(),
  launchImageLibraryAsync: (...arguments_: unknown[]) => mockLaunchImageLibrary(...arguments_),
  requestMediaLibraryPermissionsAsync: (...arguments_: unknown[]) =>
    mockRequestPermission(...arguments_),
}));

jest.mock("expo-image-manipulator", () => ({
  SaveFormat: { JPEG: "jpeg" },
  manipulateAsync: (...arguments_: unknown[]) => mockManipulate(...arguments_),
}));

import { GalleryVehiclePhotoPicker } from "./gallery-vehicle-photo-picker";
import { Platform } from "react-native";

describe("GalleryVehiclePhotoPicker", () => {
  afterEach(() => jest.restoreAllMocks());
  beforeEach(() => {
    jest.clearAllMocks();
    mockOwner = undefined;
    mockDeletedCopies.length = 0;
    mockPendingResult.mockResolvedValue(null);
    mockManipulate.mockResolvedValue({ uri: "file:///processed.jpg" });
  });

  it("opens the iOS picker without requesting access to the photo library", async () => {
    mockLaunchImageLibrary.mockResolvedValue({ assets: [], canceled: true });
    await new GalleryVehiclePhotoPicker().select("setup");
    expect(mockRequestPermission).not.toHaveBeenCalled();
    expect(mockLaunchImageLibrary).toHaveBeenCalledTimes(1);
  });

  it("clears the original left by the iOS picker after processing, without failing the selection", async () => {
    mockLaunchImageLibrary.mockResolvedValue({
      assets: [{ height: 100, uri: "file:///selected.jpg", width: 100 }],
      canceled: false,
    });
    mockClearTemporaryFiles.mockRejectedValueOnce(new Error("I/O error"));
    await expect(new GalleryVehiclePhotoPicker().select("setup")).resolves.toMatchObject({
      kind: "selected",
    });
    expect(mockClearTemporaryFiles.mock.invocationCallOrder[0]).toBeGreaterThan(
      mockManipulate.mock.invocationCallOrder[0]!,
    );
  });

  it("uses Android's selected-file grant without requesting library access", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    mockLaunchImageLibrary.mockResolvedValue({ assets: [], canceled: true });
    await expect(new GalleryVehiclePhotoPicker().select("setup")).resolves.toEqual({
      kind: "cancelled",
    });
    expect(mockRequestPermission).not.toHaveBeenCalled();
    expect(mockLaunchImageLibrary).toHaveBeenCalledTimes(1);
  });

  it("opens only the image gallery and creates a square JPEG within the size limit", async () => {
    mockLaunchImageLibrary.mockResolvedValue({
      assets: [
        {
          fileName: "my-car.heic",
          height: 3000,
          uri: "file:///selected.heic",
          width: 4000,
        },
      ],
      canceled: false,
    });

    await expect(new GalleryVehiclePhotoPicker().select("setup")).resolves.toEqual({
      kind: "selected",
      mimeType: "image/jpeg",
      originalName: "my-car.heic",
      uri: "file:///processed.jpg",
    });
    expect(mockLaunchImageLibrary).toHaveBeenCalledWith({
      allowsEditing: true,
      aspect: [1, 1],
      mediaTypes: ["images"],
      quality: 1,
      selectionLimit: 1,
    });
    expect(mockManipulate).toHaveBeenCalledWith(
      "file:///selected.heic",
      [
        { crop: { originX: 500, originY: 0, width: 3000, height: 3000 } },
        { resize: { height: 2048, width: 2048 } },
      ],
      { compress: 0.85, format: "jpeg" },
    );
  });

  it("removes the picker's cache copy once the processed photo exists", async () => {
    mockLaunchImageLibrary.mockResolvedValue({
      assets: [{ height: 100, uri: "file:///cache/ImagePicker/edited.jpg", width: 100 }],
      canceled: false,
    });
    await new GalleryVehiclePhotoPicker().select("setup");
    expect(mockDeletedCopies).toEqual(["file:///cache/ImagePicker/edited.jpg"]);
  });

  it("returns cancelled without processing an image", async () => {
    mockLaunchImageLibrary.mockResolvedValue({ assets: [], canceled: true });

    await expect(new GalleryVehiclePhotoPicker().select("setup")).resolves.toEqual({
      kind: "cancelled",
    });
    expect(mockManipulate).not.toHaveBeenCalled();
  });
});

it("recovers an Android selection only for its originating form and protects deferred picker files", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  mockOwner = "edit:vehicle";
  mockPendingResult
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: "file:///picked.jpg", height: 600, width: 600 }],
    });
  const picker = new GalleryVehiclePhotoPicker();
  await expect(picker.recoverBeforeCleanup()).resolves.toBe(true);
  await expect(picker.isRestoring("edit:vehicle")).resolves.toBe(true);
  await expect(picker.takeRecovered("setup")).resolves.toBeUndefined();
  await expect(picker.takeRecovered("edit:vehicle")).resolves.toMatchObject({
    kind: "selected",
    uri: "file:///processed.jpg",
  });
  await expect(picker.takeRecovered("edit:vehicle")).resolves.toBeUndefined();
  expect(mockOwner).toBeUndefined();
});

it("settles an abandoned Android selection without losing its owner for the replacement activity", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  const launched = Promise.withResolvers<void>();
  mockPendingResult.mockResolvedValue(null);
  mockLaunchImageLibrary.mockImplementationOnce(() => {
    launched.resolve();
    return new Promise(() => undefined);
  });
  const previous = new GalleryVehiclePhotoPicker();
  const selection = previous.select("edit:vehicle");
  await launched.promise;
  previous.detachSelection();
  await expect(selection).resolves.toEqual({ kind: "cancelled" });
  expect(mockOwner).toBe("edit:vehicle");
  mockPendingResult.mockResolvedValueOnce({
    canceled: false,
    assets: [{ uri: "file:///cropped.jpg", height: 500, width: 500 }],
  });
  const replacement = new GalleryVehiclePhotoPicker();
  await expect(replacement.recoverBeforeCleanup()).resolves.toBe(true);
  await expect(replacement.takeRecovered("edit:vehicle")).resolves.toMatchObject({
    kind: "selected",
  });
  expect(mockOwner).toBeUndefined();
});
