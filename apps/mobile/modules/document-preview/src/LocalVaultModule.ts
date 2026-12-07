import { requireOptionalNativeModule } from "expo";

export type VaultKeyState = "absent" | "invalid" | "locked" | "present";
export type VaultKeyKind = "database" | "files";
export type VaultFileDigest = Readonly<{ byteSize: number; sha256: string }>;

export type LocalVaultNativeModule = Readonly<{
  /** Reports whether each device-bound key exists and can be unwrapped. Key bytes stay native. */
  keyState(): Promise<Readonly<Record<VaultKeyKind, VaultKeyState>>>;
  /** Creates missing keys. Existing keys, including unreadable ones, are never replaced. */
  createKeys(kinds: readonly VaultKeyKind[]): Promise<void>;
  deleteKeys(): Promise<void>;
  /** Encrypts a bounded source into the vault. Returns null for empty or oversized sources. */
  importFile(
    source: string,
    destination: string,
    maximumBytes: number,
  ): Promise<VaultFileDigest | null>;
  /** Authenticates an encrypted object. Returns null when it is malformed or was modified. */
  inspectFile(path: string): Promise<VaultFileDigest | null>;
  /** Materializes an authenticated object as a short-lived plaintext view file. */
  decryptFile(path: string, destination: string): Promise<boolean>;
  excludeFromBackup(paths: readonly string[]): Promise<void>;
}>;

export default requireOptionalNativeModule<LocalVaultNativeModule>("LocalVault");
