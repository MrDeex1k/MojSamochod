import type { LocalVaultNativeModule } from "./LocalVaultModule";

// The web development surface has no device-bound key storage, so the vault is unavailable.
const LocalVault: LocalVaultNativeModule | null = null;
export default LocalVault;
