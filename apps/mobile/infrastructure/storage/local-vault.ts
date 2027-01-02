import { Platform } from "react-native";

import LocalVaultModule, {
  type LocalVaultNativeModule,
} from "@/modules/document-preview/src/LocalVaultModule";

export type {
  LocalVaultNativeModule,
  VaultFileDigest,
  VaultKeyKind,
  VaultKeyState,
} from "@/modules/document-preview/src/LocalVaultModule";

/** Signals that the platform cannot provide encrypted storage, so user data must stay closed. */
export class LocalVaultUnavailableError extends Error {
  constructor() {
    super("Encrypted local storage is unavailable on this platform");
    this.name = "LocalVaultUnavailableError";
  }
}

/** Returns the native vault or fails closed. Web and incomplete builds never fall back to plaintext. */
export function localVault(): LocalVaultNativeModule {
  if (!LocalVaultModule) throw new LocalVaultUnavailableError();
  return LocalVaultModule;
}

/** Removes unencrypted copies left in the iOS temporary directory; Android and web have none. */
export async function clearTemporaryFiles(): Promise<void> {
  if (Platform.OS !== "ios") return;
  await LocalVaultModule?.clearTemporaryFiles();
}
