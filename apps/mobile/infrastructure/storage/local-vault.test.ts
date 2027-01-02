const mockClearTemporaryFiles = jest.fn(async () => undefined);
jest.mock("@/modules/document-preview/src/LocalVaultModule", () => ({
  __esModule: true,
  default: {
    clearTemporaryFiles: () => mockClearTemporaryFiles(),
  },
}));

import { Platform } from "react-native";

import { clearTemporaryFiles } from "./local-vault";

describe("clearTemporaryFiles", () => {
  afterEach(() => jest.restoreAllMocks());
  beforeEach(() => jest.clearAllMocks());

  it("clears native temporary files on iOS", async () => {
    jest.replaceProperty(Platform, "OS", "ios");
    await clearTemporaryFiles();
    expect(mockClearTemporaryFiles).toHaveBeenCalledTimes(1);
  });

  it("skips the native bridge call on Android", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    await clearTemporaryFiles();
    expect(mockClearTemporaryFiles).not.toHaveBeenCalled();
  });
});
