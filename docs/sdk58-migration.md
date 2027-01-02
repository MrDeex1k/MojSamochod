# Expo SDK 58 migration

## Version contract

The current version contract pins Expo 58.1.5, React Native 0.88.2, and React 19.3.0.
React Native 0.88 now uses its stable release rather than a release candidate. Apple
dependency integration uses experimental Swift Package Manager support.
Expo libraries follow SDK 58's bundled native version set. Node 24.18.0,
the repository's NUB version, and TypeScript 7.1.2 remain intentional choices.

## Native preparation

The October 17 refresh follows Expo's official bundled native dependency contract.
Upgrade Helper did not yet list React Native 0.88.0; the maintainer explicitly
approved using Expo's template and prebuild instead of waiting for that template.
The three-hour release-age gate remains enabled. Node and NUB pins are unchanged.
React 19.3.0 and Gesture Handler 3.3.0 remain SDK-aligned rather than using
registry-latest React 19.3.1 and Gesture Handler 3.4.0.

Expo UI's new mixed Swift/Objective-C++ sources require an additional source
manifest because its published package has no Apple prebuilt artifact. The
Screens manifest also includes the new navigation-bar, tab-item coordinator,
and bottom-accessory wrapper sources. Screens now fixes detached Android
headers upstream, so that local code patch has been removed.

Native preparation now fingerprints the mobile dependency manifest as well as
app configuration, ensuring dependency changes trigger template regeneration.
Safe Area Context 5.10.1 now supplies its own manifest, so the former local
manifest patch is removed. A smaller header-only patch guards its edge/mode
declarations against repeated Clang imports. The former React Native CSS patch for
`AssetRegistry` is removed because 4.0.0-rc.1 contains the fix.

Screens 4.31.0 publishes its own `Package.swift`. The Screens patch must modify that file;
creating it as a new file concatenates both manifests and breaks iOS package resolution.

Install dependencies with `nub run deps:install`. NUB applies the checked-in
dependency patches through Socket Firewall; the dependency cooling period is
three hours. `nub.lock` is generated locally and remains ignored.

Run `nub run ios` from the repository root. To prepare before opening Xcode,
run `nub run ios:prepare` in `apps/mobile`, then open `ios/MojeAuto.xcodeproj`.
Preparation regenerates native configuration when it changes, runs SwiftPM
autolinking and codegen, applies generated consumption fixes, and records input
fingerprints. Expo prebuild may call `pod deintegrate` to remove its template's
CocoaPods integration; dependency resolution and compilation use SwiftPM.
Xcode fails with preparation instructions if dependency or native inputs change.
The prepared Xcode project uses `project.xcproj` JSON. Xcode 27.2 or later is
required for conversion; the preparation and Expo CLI entry points preserve
compatibility with legacy Expo/React Native tooling. See
[Xcode JSON project format](xcode-json-project-format.md).

For isolated acceptance builds, set `MOJE_AUTO_NATIVE_QA=1` when preparing either
platform. This uses `dev.mojeauto.qa` and preserves production app storage.
Android uses `nub run android` and Gradle. For a direct Gradle build, run
`nub run android:prepare` from `apps/mobile` with the intended profile first.
The SDK 58 debug configuration explicitly
enables development support in the React host so precompiled React does not
accidentally select an embedded JavaScript asset in a Metro development build.

Start Metro on localhost. Android emulators can use an ADB reverse for port 8081.
When IPv6 localhost binding prevents an emulator from reaching Metro, use
`NODE_OPTIONS=--dns-result-order=ipv4first` with `expo start --localhost` through NUB.

## Application adjustments

- Update React Native component refs and nullable list slot types for the new typings.
- Use DateTimePicker's separate `onValueChange` and `onDismiss` callbacks.
- Omit `sound` from the Android notification channel. SDK 58 treats an explicit `"default"` as a
  missing custom file, while omitting it keeps the system sound.
- Use SDK 58's scene lifecycle and verify its generated scene delegate.
- Register the local Document Preview module with an explicit package and SwiftPM manifest.
- Preserve Jest's real JavaScript Reanimated implementation while replacing native
  host wrappers with test components; use Worklets' resolver and mock.
- Keep one version of Expo Modules Core in the native autolinking graph through
  explicit NUB package extensions.

SwiftPM compatibility patches are described in [dependency patches](../patches/README.md).
Review them when upgrading either framework; they are tied to these prerelease versions.

## Verification

### January 2027 refresh

On January 2, 2027, `nub run check` passes 89 suites and 663 tests, with 28 Apple and 27 Android
Expo modules and no duplicates. Expo Doctor passes 18 of 20 checks; the remaining diagnostics are
the unrecognized `nub.lock` and the intentional TypeScript 7 version.

Android and iOS Release QA builds succeed, the latter with Xcode 27.3. The native smoke test passes
on Pixel Tablet (Android 17), iPad (A16), iPhone 18 Pro and iPhone Duo (iOS 27.3). It also passed on
Pixel 9 after the dependency refresh, before the storage fixes. After the final storage changes on
January 2, it was repeated on Pixel Tablet and iPhone 18 Pro only.

Earlier failures on the two iPhones came from the test, not the application. On iPhone 18 Pro it
tapped to dismiss the keyboard before the keyboard appeared. On iPhone Duo it tried to fill a field
of which only a sliver was visible at the screen edge. The test now waits for the keyboard and
scrolls such fields into view. Creating a vehicle by hand on iPhone Duo also works, including a restart.

React Native, React, Reanimated, Worklets, Gesture Handler and DateTimePicker stay on the
versions supported by SDK 58.

### October 2026 migration

The migration was checked on 12 and 17 October with debug and Release QA builds on Pixel 9, Pixel
Tablet, iPhone 18 Pro and iPad Pro 13-inch (M5): navigation, record editing, document import and
preview, and persistence after relaunch. Notification channels and alarms were checked on Android;
delivery of a future notification was not.

## Remaining preview limitations

Precompiled Expo Modules Core does not export `ExpoModulesWorkletsAdapter` as a
SwiftPM product. The generator omits that optional Expo/Worklets bridge. The current
app uses React Native Reanimated/Worklets directly; adding an Expo module that needs
the adapter requires revisiting this integration.

Simulator and emulator checks do not establish physical-device acceptance,
production signing, or release/archive readiness.
See [the TestFlight notes](./testflight-preparation.md) for uploaded builds and their limits.
