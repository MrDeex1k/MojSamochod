/** @jest-environment node */

import {
  databaseDirectoryName,
  eraseCheckpointName,
  eraseKeysStage,
  eraseMarkerName,
  legacyObjectDirectoryName,
  vaultDirectoryName,
} from "@/infrastructure/storage/storage-layout";
import { eraseStages } from "@/application/storage/erase-all-data";

const {
  backupRules,
  dataExtractionRules,
  excludedFilePaths,
  setBackupAttributes,
} = require("./with-local-data-backup-exclusion.cjs");

describe("local data backup exclusion", () => {
  it("excludes every encrypted storage location and erase marker", () => {
    expect([...excludedFilePaths].sort()).toEqual(
      [
        `${databaseDirectoryName}/`,
        `${vaultDirectoryName}/`,
        `${legacyObjectDirectoryName}/`,
        eraseMarkerName,
        ...[...eraseStages, eraseKeysStage].map(eraseCheckpointName),
      ].sort(),
    );
  });

  it("applies the exclusions to legacy backups, cloud backups and device transfer", () => {
    const legacy = backupRules();
    const modern = dataExtractionRules();
    for (const entry of excludedFilePaths) {
      const rule = `<exclude domain="file" path="${entry}" />`;
      expect(legacy).toContain(rule);
      expect(modern.split(rule)).toHaveLength(3);
    }
    expect(modern).toMatch(/<cloud-backup>[\s\S]*<\/cloud-backup>/);
    expect(modern).toMatch(/<device-transfer>[\s\S]*<\/device-transfer>/);
    expect(legacy).not.toContain("<include");
    expect(modern).not.toContain("<include");
  });

  it("points the application at the generated rules and keeps other attributes", () => {
    const manifest = {
      manifest: { application: [{ $: { "android:name": ".MainApplication" } }] },
    };
    expect(setBackupAttributes(manifest).manifest.application[0].$).toEqual({
      "android:name": ".MainApplication",
      "android:fullBackupContent": "@xml/moje_auto_backup_rules",
      "android:dataExtractionRules": "@xml/moje_auto_data_extraction_rules",
    });
  });
});
