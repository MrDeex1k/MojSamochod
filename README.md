# Moje Auto

Edukacyjna aplikacja mobilna do prowadzenia historii samochodu, rozwijana dla telefonów i tabletów z Androidem oraz urządzeń z iOS i iPadOS.

Repozytorium jest lekkim monorepo zarządzanym wyłącznie przez NUB. Obecnie zawiera jeden pakiet: aplikację React Native z Expo i TypeScript.

## Dokumentacja produktu

- [Krótka prezentacja aplikacji](./docs/app-showcase.md)
- [Założenia produktu](./docs/README.md)
- [Zakres MVP i mapa ekranów](./docs/product-scope.md)
- [Technologie i architektura](./docs/technology.md)
- [Kierunek designu](./docs/design-direction.md)
- [Fazy realizacji](./docs/delivery-plan.md)

## Aktualny stos

- Expo SDK 58 (`expo` 58.1.5),
- React Native 0.88.2,
- React 19.3.0,
- NativeWind 5 release candidate,
- Tailwind CSS 4,
- Expo Router,
- TypeScript 7,
- Oxlint i Oxfmt.

NativeWind 5 pozostaje wersją przedprodukcyjną. Projekt korzysta z niej świadomie, aby pracować z integracją Tailwind CSS 4 i `react-native-css`.

## Struktura

```text
.
├── apps/
│   └── mobile/       # aplikacja React Native + Expo
├── .github/          # issue forms and pull request template
├── package.json      # skrypty główne i konfiguracja workspace
└── nub.lock          # local generated NUB lockfile (ignored by Git)
```

## Wymagania

- NUB 0.9.3 (`package.json`),
- Node.js 24.18.0 (`.node-version`),
- Xcode 27.2+ for local Apple builds,
- Android Studio, Android SDK i JDK 17 do uruchamiania aplikacji na Androidzie.

## Uruchomienie

Wszystkie polecenia wykonujemy z katalogu głównego repozytorium:

```sh
nub run deps:install
nub run dev
```

Po uruchomieniu Expo można wybrać platformę w terminalu albo skorzystać z dedykowanych poleceń:

```sh
nub run ios
nub run android
nub run web
```

Kontrola jakości:

```sh
nub run lint
nub run format:check
nub run typecheck
nub run check
```

Run repository checks locally before committing or opening a pull request. The repository has no
CI/CD workflows; native builds and publication are performed locally.
See [local native QA builds](./docs/native-qa-builds.md) for simulator and emulator verification.

Run the optional [Flashwright](https://github.com/xcodebeast/flashwright) smoke tests for the
Expo Web development server:

```sh
nub run test:web:install
nub run test:web
```

These tests check the initial HTML and browser bundle on the home and documents routes.
Verify application flows that use native storage, pickers, or notifications on iOS and Android.

Run the [native e2e smoke test](./docs/native-qa-builds.md#automated-native-smoke-test) on a local
QA build to verify that a vehicle created through the app survives a cold restart.

Automatyczne poprawki i formatowanie:

```sh
nub run lint:fix
nub run format
```

Nie używamy npm, pnpm, Yarn ani Bun do instalowania zależności lub uruchamiania skryptów projektu.

## Commity

Husky i commitlint wymagają formatu Conventional Commits:

```text
typ(opcjonalny-zakres): krótki opis
```

Przykłady:

```text
feat(mobile): add vehicle form
fix(mobile): preserve odometer value
docs: update development setup
chore(repo): update tooling
```

## Współpraca i bezpieczeństwo

- Błędy: [GitHub Issues](https://github.com/MrDeex1k/MojSamochod/issues)
- Pomysły i pytania: [GitHub Discussions](https://github.com/MrDeex1k/MojSamochod/discussions)
- Podatności: [GitHub Private Vulnerability Reporting](https://github.com/MrDeex1k/MojSamochod/security/advisories/new)

Projekt nie przyjmuje kodu z zewnątrz: pull requesty mogą otwierać tylko właściciel i zaproszeni współpracownicy. Zasady zgłoszeń opisuje [CONTRIBUTING.md](./CONTRIBUTING.md), a zgłaszania podatności [SECURITY.md](./SECURITY.md).

## Licencja

Repozytorium jest publicznie widoczne, ale nie jest projektem open source. Kod można przeglądać, a uruchamiać lokalnie tylko w celu przygotowania zgłoszenia dotyczącego projektu. Inne użycie wymaga pisemnej zgody właściciela. Wiążące warunki znajdują się w [LICENSE](./LICENSE).

Copyright © 2026 Jakub Batycki. All rights reserved.
