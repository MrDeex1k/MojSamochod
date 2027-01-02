# Technology

## Platform targets

| Target          | Status           | Notes                                                                                           |
| --------------- | ---------------- | ----------------------------------------------------------------------------------------------- |
| iOS             | Supported        | Simulator and physical-device development are available.                                        |
| iPadOS          | Supported        | Adaptive layouts must be verified independently from iPhone layouts.                            |
| Android phones  | Supported        | Emulator QA and limited manual physical-device checks are recorded; release acceptance remains. |
| Android tablets | Supported        | Adaptive layouts must be verified independently from Android phone layouts.                     |
| Web             | Development only | It is not a product release target.                                                             |

Expo uses the default orientation policy. The workspace adapts to available window space and text
scale across rotation, split screen, and foldable displays. It displays a companion list only when
both panes fit: each needs at least 320 units, scaled up with text size above 100%, plus 48 for
gutters, in a window at least 500 units high. Otherwise one pane is shown.

Resizing must not unmount record details. The open document, page, zoom, drafts, and selection
survive folding and split-screen changes because only the companion list is added or removed.

## Current application stack

The application currently lives in `apps/mobile` inside a lightweight NUB workspace. Direct
dependencies are pinned exactly in the manifests. NUB generates a local `nub.lock` for resolved
transitive versions; Git ignores that file.

| Area                  | Current choice                                                                | Role                                                                        |
| --------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Application framework | Expo SDK 58 (`expo` 58.1.5)                                                   | Cross-platform runtime, native modules, and development workflow.           |
| UI runtime            | React Native 0.88.2 and React 19.3.0                                          | Shared Android phone/tablet, iOS, and iPadOS application code.              |
| Language              | TypeScript 7.1.2                                                              | Static typing for application and domain code.                              |
| Navigation            | Expo Router 58.1.2                                                            | File-based navigation and typed routes.                                     |
| Styling               | NativeWind 5.0.0-rc.2, Tailwind CSS 4.3.5, `react-native-css` 4.0.0-rc.1      | Shared utility styling and CSS interoperability.                            |
| Animation runtime     | React Native Reanimated 4.7.1 and React Native Worklets 0.13.3                | Performant native-thread interaction and motion where justified.            |
| Gestures              | React Native Gesture Handler 3.3.0                                            | Platform-aware touch interactions.                                          |
| System appearance     | Expo System UI 58.0.7                                                         | Applies the dark interface style consistently on Android.                   |
| Unit/component tests  | Jest 30.5.2, Jest Expo 58.0.18, React Native Testing Library 14.2.0           | Tests pure logic and user-visible component behavior.                       |
| Local database        | Expo SQLite 58.0.20 and Drizzle ORM 0.45.4                                    | Persistent SQLite access and typed queries.                                 |
| Database migrations   | Drizzle Kit 0.31.11                                                           | Generates reviewable SQL migrations bundled with the application.           |
| Record identifiers    | UUID 14.0.3 and Expo Crypto 58.0.9                                            | UUIDv7 generation backed by native secure randomness.                       |
| Document import       | Expo Document Picker 58.0.5                                                   | Native PDF/JPEG/PNG selection with platform-granted file access.            |
| In-app PDF preview    | Local `document-preview` Expo module, PDFKit/PdfRenderer and Expo File System | Bounded internal preview of one managed PDF; no outbound export or sharing. |

NativeWind 5 is intentionally a release candidate dependency. Upgrade NativeWind and `react-native-css`
together: each NativeWind candidate pins one exact engine version as its peer. Its compatibility with the active Expo SDK
must be rechecked before SDK upgrades and before a production release.

Compatible dependencies were refreshed for SDK 58 without changing the Node pin or NUB pin. Keep
the `lightningcss` 1.30.1 override: the
[NativeWind v5 installation guide](https://www.nativewind.dev/v5/getting-started/installation)
still requires it to avoid CSS deserialization failures. React/RN and native modules follow the
installed Expo compatibility matrix; Jest 30 matches the Jest 30 internals of `jest-expo` 58.0.18.
Newer registry versions alone are not a reason to bypass SDK compatibility.

Versioned `packageExtensions` give Expo Linking, Expo Constants, Expo File System and Expo DOM WebView
the same Expo Modules Core dependency used by the installed Expo SDK (currently 58.2.4).
Update these entries when the SDK's core dependency changes, then run `native:check` to
confirm that Apple and Android autolinking have no duplicate native modules.
The root overrides keep Expo Asset, Modules Core, and Modules JSI on the versions used by the
verified SDK 58 graph. Review them alongside the package extensions and patches during an Expo upgrade.

## Theme source of truth

The theme source of truth is `apps/mobile/styles/theme.css`, imported once by
`apps/mobile/global.css`. It exposes semantic Tailwind and NativeWind aliases for the dark product
appearance. Components must consume semantic names instead of raw palette values or hard-coded
colors so that a palette change remains centralized. Light appearance is outside the current scope.

The agreed racing-green, warm-ivory, and graphite palette and its alias rules are defined in
[Design Direction](./design-direction.md#color-token-architecture).

## Current repository tooling

- Node.js 24.18.0 is pinned in `.node-version`.
- NUB is the only Node.js package manager and script runner; the manifest pins 0.9.3.
  The local executable used during the stage 6 update reported 0.9.6. No toolchain pin was changed.
- NUB uses the hoisted `node_modules` layout required by the NativeWind 5 and React Native CSS
  Metro resolver.
- Socket Firewall protects dependency mutations and enforces a 3-hour dependency cooling period.
- Direct dependencies use exact versions; the locally generated `nub.lock` is ignored by Git.
- Oxlint provides static linting, including `@shadcn/lint` rules for theme colors, valid Tailwind
  classes, and allowed styling of shared UI components. Oxfmt provides formatting.
- The `@shadcn/lint` component contracts permit existing NativeWind theme utilities where the
  plugin's class grammar does not recognize their custom names. Native `style` values remain
  available for device-dependent dimensions, animation, and platform controls.
- Husky and commitlint enforce Conventional Commits.
- `nub run check` runs lint, formatting, native tooling tests, Expo autolinking checks, TypeScript,
  Drizzle migration checks, and Jest. Run it locally before committing or opening a pull request.
  The repository has no CI/CD workflows. Native builds, signing, and publication remain local.
- Tests are colocated with source files and prefer accessible roles, labels, and user interactions
  over implementation details.
- NativeWind theme lengths use `rem` values, while custom line heights remain unitless ratios. This
  avoids oversized native text boxes caused by length-based custom line-height tokens in the current
  NativeWind 5 and React Native CSS preview stack.
- Third-party components do not receive NativeWind `className` behavior automatically. The shared
  `expo-image` adapter maps `className` to the native `style` prop instead of relying on unsupported
  passthrough. It also fixes `cachePolicy` to `memory`, because images may be decrypted vault views.
  Render images through this adapter, never with `expo-image` directly. Storage cleanup may import
  `expo-image` only to clear its caches.
- Expo Doctor is required after Expo, native configuration, or dependency changes. React Doctor is
  required after React component changes.
- Release builds, signing and store submission run locally on the publisher's MacBook. The current
  release process does not configure or upload the project to EAS services; adopting EAS later
  requires a separate decision.

## Local-first architecture

The application should be split into layers so that presentation code does not own storage or
business rules:

```text
Expo Router screens
        ↓
application use cases
        ↓
domain models and calculations
        ↓
repositories
        ↓
local database and document storage
```

This boundary is important for testable fuel calculations, safe data migrations, entitlement
checks, and later synchronization.

## Localization and language strategy

The application must be localization-ready before the first production screen is implemented.
Polish is the first complete product language and English is the fallback and next complete
localization. User-facing copy must use stable translation keys instead of being embedded directly
in React components.

Localization has separate responsibilities that must not be collapsed into one mechanism:

| Responsibility                 | Planned approach                                                                                                                                            |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Device language and region     | Read locale preferences through `expo-localization`.                                                                                                        |
| Application translations       | Use `i18next`, `react-i18next`, and `expo-localization`; keep Polish and English catalogs outside screens and fall back to English.                         |
| Per-application language       | Declare supported locales through the `expo-localization` config plugin so iOS and Android system settings can select the app language.                     |
| Dates, numbers, and currencies | Format values at the presentation boundary with locale-aware `Intl` APIs.                                                                                   |
| Units                          | Keep distance, volume, and other unit preferences explicit; language or region may provide an initial default but must not silently overwrite user choices. |
| Native platform strings        | Localize application names, permission descriptions, and other native resources through Expo/native configuration.                                          |
| Store metadata                 | Manage localized descriptions, keywords, release notes, screenshots, and product information separately in App Store Connect and Google Play Console.       |

Changing the interface language must not modify persisted domain data. Vehicle details, notes,
document names, and other user-authored content remain exactly as entered. Historical monetary
amounts retain their recorded currency, and changing locale affects formatting rather than value.

The initial application should normally follow the per-app language selected in the operating
system. A custom in-app language selector is not required until product testing demonstrates a need
that the platform setting does not cover.

Phase 3 uses `i18next`, `react-i18next`, and `expo-localization`. Polish and English catalogs are
bundled with the application, the system locale selects between them, and unsupported locales fall
back to English. Translation resources stay outside screens and tests can select a locale
deterministically. Locale-sensitive numbers, currencies, and dates use `Intl`; changing locale never
changes stored domain values.

Phase 3 also uses `expo-image-picker` for gallery-only selection, `expo-image-manipulator` for square
JPEG processing, `expo-image` for native rendering, `expo-file-system` for private managed storage,
and `@react-native-community/datetimepicker` for separate native date and UTC-time controls. Direct
dependencies are pinned to Expo SDK-compatible versions in the application manifest.

Android uses `expo-document-picker` to select a document and retains its granted `content://` URI.
On iOS the system picker opens the file in place and returns a bookmark for scoped access on save.
The local Expo module streams either source into private staging with a 20 MiB limit and rejects
empty files before metadata changes. Phase 7 previews managed PDFs inside the application through the local
`document-preview` Expo module, using PDFKit on Apple and PdfRenderer on Android. Preview work is
bounded and temporary render files are cleaned up after use. The `expo-sharing` package and plugin
were removed because there are no outbound document sharing, export, download or automatic external
opening actions.

Pure TypeScript domain functions provide canonical distance and volume conversion, refuelling
validation, exact price derivation, and auditable fuel-consumption calculation. Vehicle
preferences control distance, fuel-volume, and consumption presentation without rewriting
historical source records. SQLite persists raw refuelling data, while the internal JSON v4 manifest
exposes those records without storing derived consumption values.

Reminder-domain rules, a vehicle-owned SQLite table and application services retain one current
deadline per vehicle and kind. The internal JSON v4 manifest includes reminder source data without
device notification state. `expo-notifications` 58.1.12 sits behind an application port with explicit
permission handling, an Android channel and one-shot absolute-time scheduling. The local-only
configuration removes the APNs entitlement introduced by the default plugin. Schedule
reconciliation and localized UI are implemented. See
[local-reminder-notifications.md](local-reminder-notifications.md).

## Encrypted local storage

The SQLite database uses SQLCipher through the patched `expo-sqlite`. Managed photos and documents
are AES-256-GCM envelopes in the application's `vault` directory. The local `document-preview`
module owns both keys: iOS keeps them in the device-only Keychain, and Android wraps them with a
non-exportable Keystore key. Key bytes never reach JavaScript. Encrypted data is excluded from
system backup and device transfer because the keys cannot leave the device.

Viewing a file writes a short-lived plaintext copy to the cache. Startup removes leftovers.

Storage startup fails closed and distinguishes three cases:

| Failure       | Meaning                                                                 | User action                 |
| ------------- | ----------------------------------------------------------------------- | --------------------------- |
| `locked`      | The device has not been unlocked yet.                                   | Retry                       |
| `unavailable` | A key or the database cannot be opened right now, for an unknown cause. | Retry                       |
| `keys-lost`   | The key is missing, damaged, or does not match existing data.           | Erase after a confirmation. |

Native code reports a key as invalid only for proven permanent damage. Any other error must stay
`unavailable`, so a temporary Keychain or Keystore failure never leads to an erase prompt.

## Planned capabilities and open selections

The following capabilities are part of the product direction but are not installed or implemented
yet. A short technical spike should confirm each choice before it becomes a production dependency.

| Capability              | Planned direction                                                           | Decision still required                                                          |
| ----------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Purchases               | Monthly and annual App Store and Google Play subscriptions                  | Purchase library, products, entitlement model, restore flow, receipt validation. |
| Premium synchronization | User-initiated, encrypted direct transfer established by scanning a QR code | Serverless transport, identity, encryption, conflicts, retries, and recovery.    |

No new library should be selected only because it is popular. It must support the active Expo SDK,
pass the repository's SFW policy, and demonstrate a clear maintenance and platform-compatibility
story.

The initial synchronization design must not depend on an account, cloud data store, background
service, automatic synchronization, or real-time synchronization server. WebRTC may be evaluated as
a transport candidate only if the QR exchange can establish the direct session within this
constraint. The application must not introduce signalling or relay infrastructure without an
explicit product-scope decision.

## Data safety requirements

- Use explicit, versioned database migrations from the first persisted schema.
- Use UUIDv7 for stable record identity, but store `createdAt`, `updatedAt`, and history-entry
  `occurredAt` independently as UTC timestamps. Never derive domain time from an identifier.
- Never delete vehicle records or documents implicitly during an upgrade.
- Migration `0003` was deliberately edited after release: databases with duplicate document hashes
  failed on the original. Triggers now reject new duplicates and keep historical ones. Migration
  `0008` applies the same policy to databases that already ran the original `0003`.
- Migrations that rebuild a table must recreate its handwritten triggers, including relation,
  hash, and write-validation triggers.
- Store money in minor currency units rather than floating-point values.
- Store normalized timestamps and preserve the user's timezone where deadline semantics require it.
- Keep odometer and fuel calculations in testable domain functions.
- Treat document metadata and file writes as one recoverable operation; detect and clean orphaned
  files safely.
- The first FREE release has no user-facing database export, import, backup or restore. Verify
  safe erase-all and interrupted-operation recovery instead; retain internal JSON contract tests.
  Review OS-managed backup/transfer separately and describe data-loss limitations accurately.
- Synchronization must not be added until stable identifiers and conflict rules exist.

Binary vehicle photos and documents live in app-managed file storage rather than SQLite BLOB
columns. SQLite stores their stable identifiers, storage keys, MIME types, original names, sizes,
SHA-256 digests, relations, states, and timestamps. Phase 4 extends the versioned JSON export with
document metadata while intentionally keeping `binaryFilesIncluded` equal to `false`; a portable
archive containing binaries remains production-hardening work.

## Verification matrix

### Native development on SDK 58

The current contract is Expo 58.1.5 and stable React Native 0.88.2. NativeWind and React Native CSS
still use preview releases. Use the application's own native builds, including its local
document-preview module. Rebuild after native dependency changes; Expo Go does not verify the
application's native integration.

On Apple platforms, use Swift Package Manager. Run `nub run ios` from the repository root, or
`nub run ios:prepare` from `apps/mobile` before opening `ios/MojeAuto.xcodeproj` in Xcode.
The preparation command creates the native project without installing Pods, runs React Native's
SwiftPM autolinking, and applies the SDK 58 JSI dependency wiring. Android uses Gradle through
`nub run android`. For isolated native acceptance builds, set `MOJE_AUTO_NATIVE_QA=1` when
prebuilding and preparing the project; the QA bundle identifier is `dev.mojeauto.qa`.

The prepared Apple project uses Xcode's `project.xcproj` JSON configuration.
Preparation requires Xcode 27.2 or later and retains a guarded compatibility layer
for Expo/RN tools that still require plist input. See
[Xcode JSON project format](xcode-json-project-format.md) before editing generated
native files or bypassing the repository's iOS entry points.

SwiftPM is experimental. Version-specific package patches provide manifests for community
modules and source-built Expo modules; see [dependency patches](../patches/README.md).
Reanimated uses the real JavaScript animation implementation in Jest, with native host wrappers
replaced by React Native's test components because the renderer has no native view instances.

Record the build, platform, device, and tested scope in verification notes. Signing and physical
device acceptance remain part of release preparation.

### Required targets and automated coverage

Every user-visible feature should be verified on:

- a representative iPhone simulator,
- an iPad simulator when layout or navigation can differ,
- an Android phone emulator,
- an Android tablet emulator when layout or navigation can differ,
- a physical iPhone during milestone and release testing,
- a physical Android phone and a representative Android tablet before public Android distribution.

Automated tests should prioritize domain calculations, validation, migrations, repository behavior,
premium gating, and synchronization conflict resolution.
