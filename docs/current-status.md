# Current project status

Status as of 1 January 2027. The latest App Store Connect upload, iOS 0.8.2 (7), was built from
`def27d5` on 7 November 2026 and does not contain the later changes listed below.

## Application on main

The FREE scope from phases 0–7 is integrated. Users maintain one vehicle locally, including
service history, refuelling and consumption calculations, insurance and inspection deadlines,
and optional local notifications using the timezone retained when a deadline is saved.
Polish and English are supported, with English as the fallback language.

SQLite and Drizzle store records and file metadata. The database and managed files are encrypted
with device-bound keys; see [encrypted local storage](technology.md#encrypted-local-storage). Vehicle photos come from the gallery;
PDF, JPEG, and PNG documents can be imported and previewed inside the app. Confirmed data erasure
removes application records, managed file copies, and owned notifications while preserving
original gallery and provider files. JSON v4 remains an internal contract; there is no user-facing
database export, import, backup, or restore. See [product scope](product-scope.md) and
[privacy and permissions](privacy-and-permissions.md).

The application uses Expo 58.1.5 and React Native 0.88.2. Native configuration declares version
0.8.2, iOS build 7, and Android version code 1. The latest App Store Connect upload is
iOS 0.8.2 (7), accepted on 7 November and reported as processing by Apple. TestFlight availability
and installation of the uploaded build are not yet verified. The user explicitly requested skipping
the physical-device start check after automation failed. No public store release was submitted. See
[TestFlight history](testflight-preparation.md) and the [delivery plan](delivery-plan.md).

## Integrated changes

- `6e1088b`: adaptive foldable layouts, following the Android Material controls and shared
  phone/tablet navigation work.
- `12d621f`, audit sections 1–4: safer application/database shutdown and erasure, stricter domain
  and stored-data contracts, stable document pagination and search, and recoverable managed-file
  operations. Migration compatibility is described in
  [data safety requirements](technology.md#data-safety-requirements).
- `ade7a78`, sections 5–8: guarded form submissions, timestamp preservation, serialized document
  writes, cleanup failure handling, precise refuelling prices and overflow reporting, and reliable
  reminder reconciliation.
- `741a897`, sections 9–12: invalidation after in-flight reads, shared pagination requests,
  preservation of loaded refuelling ranges, split-view Back behavior, navigation guard cleanup,
  Android accessibility descriptions, alert dismissal isolation, and localized exact formatting.
- `8630435`, sections 13–15: profile-aware native preparation, pinned transitive Expo modules for
  clean installs, required native-module checks, consistent dark launch configuration, and updated
  native build and release documentation. See [native QA builds](native-qa-builds.md)
  and [Xcode project preparation](xcode-json-project-format.md).

After the 7 November upload:

- [#27](https://github.com/MrDeex1k/MojSamochod/pull/27): data-integrity and workspace-performance
  audit fixes.
- [#28](https://github.com/MrDeex1k/MojSamochod/pull/28) and
  [#29](https://github.com/MrDeex1k/MojSamochod/pull/29): web and native smoke tests.
- [#30](https://github.com/MrDeex1k/MojSamochod/pull/30): encryption of the database and managed files.
- January dependency refresh and storage fixes: no plaintext image cache, cleanup of iOS picker
  originals, retry for temporary key failures, photo selection without library access on iOS,
  corrected Android tablet navigation rail, and full-resolution rotated PDF pages on iOS.

## Latest verification

The January 2027 results, including the native smoke tests, are in
[SDK 58 migration](sdk58-migration.md#january-2027-refresh). Keychain and Keystore failures are
covered only by shared unit tests, and rotated PDF pages were checked with a PDFKit script rather
than in the application. No physical device was used.

Known minor findings remain open: main database files are deleted before their WAL sidecars, ISO
dates are sorted with `localeCompare`, and a document preview may race with the release of the same file.

## CI and release automation

The Quality GitHub Actions workflow was removed on 7 November at the user's request. The repository
has no CI/CD workflows. Run `nub run check` locally before committing or opening a pull request;
dependency installation continues to use the pinned toolchain and Socket Firewall.
Native builds, signing, and submission remain local; EAS is outside the accepted release setup.

## Open acceptance and release gates

On 4 November, the user confirmed manual TalkBack and Back-gesture testing on a physical Android
device. Individual results were not recorded, and emulator automation did not reliably establish
spoken content or reading order. These checks remain open:

- **TalkBack and VoiceOver:** with automation disconnected, traverse all tabs or rail items, a form
  with errors, date and time selectors, a discard dialog, and a PDF. Confirm labels, roles, selection
  state, focus confinement, and return of focus by listening on a device.
- **Predictive back:** on phone and tablet, confirm a visible destination preview linked to the
  gesture, and its cancellation. Earlier checks confirmed only navigation and the dirty-form
  confirmation; emulators showed the system arrow without a preview.
- **Foldables:** on a physical Galaxy Z Fold8, check the hinge, One UI, both split orientations, and
  TalkBack. Coverage so far uses the iPhone Duo simulator and a Pixel 9 Pro Fold emulator.
- **Performance:** run the [release-build comparison](native-ui-and-performance.md#release-performance-acceptance).

Release preparation still includes physical-device notification delivery, the unavailable registry
vulnerability audit, signing, store metadata, and acceptance of the intended release artifact.
The earlier isolated Android SQLite-initialization incident remains tracked as non-reproduced and
non-blocking; it has not been proven fixed. Phase 8 remains stabilization through user feedback.
See the [release gates](delivery-plan.md#recommended-next-step).
