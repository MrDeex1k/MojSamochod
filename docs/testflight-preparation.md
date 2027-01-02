# Przygotowanie TestFlight

Stan na 2027-01-02. Dystrybucja Androida pozostaje odłożona przez wydawcę.

## Tożsamość

- Nazwa sklepowa widoczna w App Store Connect: `My Car: Daily Drive`.
- Nazwa pod ikoną: `Moje Auto`.
- Bundle ID: `pl.jakubbatycki.mojeauto`; SKU: `mojeauto-ios`.
- Apple Team ID: `KV9BUW5GTH`.
- Ostatni wysłany build: `0.8.2 (9)`, Expo SDK 58.
- Wydawca ma aktywne członkostwo i zgłosił utworzenie rekordu aplikacji.
- Kontakt aplikacji: `mycar@mail.batycki.dev`.

## Historia buildów

| Build       | Data       | Stan                                                                                                     |
| ----------- | ---------- | -------------------------------------------------------------------------------------------------------- |
| `0.8.2 (9)` | 2027-01-02 | Przyjęty przez Apple, w trakcie przetwarzania. Zimny start na fizycznym iPhonie pominięty przed wysyłką. |
| `0.8.2 (8)` | 2026-11-25 | Wysłany (`9982fb7`); dalszy stan nie jest potwierdzony.                                                  |
| `0.8.2 (7)` | 2026-11-07 | Przyjęty przez Apple. Zimny start i dostępność w TestFlight nie są potwierdzone.                         |
| `0.8.2 (6)` | 2026-11-04 | Tylko lokalne archiwum; nie ustalono, czy było wysłane. Nie używać tego numeru.                          |
| `0.8.2 (5)` | 2026-10-12 | Przyjęty. Lokalny Release sprawdzony na fizycznym iPhonie 15 Pro.                                        |
| `0.8.1 (4)` | 2026-10-03 | Przyjęty. Nowy ekran startowy sprawdzony na fizycznym iPhonie.                                           |
| `0.8.1 (3)` | 2026-10-03 | Przyjęty. Pierwszy build na Expo SDK 58.                                                                 |
| `0.8.0 (2)` | 2026-10-01 | Przyjęty. Naprawia awarię przy starcie na iOS 27 (cykl życia UIScene).                                   |
| `0.8.0 (1)` | 2026-09-22 | Przyjęty, ale kończy się awarią przy starcie na iOS 27.                                                  |

Build `0.8.2 (9)` powstał z `main` (`de881e8`). Archiwum `MojeAuto-0.8.2-9-de881e8` jest w Organizerze
Xcode pod datą 2027-01-02. To pierwszy wysłany build z szyfrowaniem danych: przy pierwszym uruchomieniu
przenosi istniejącą bazę i pliki do zaszyfrowanego magazynu. Po przetworzeniu przez Apple należy zainstalować go z TestFlight,
sprawdzić zimny start i pracę na istniejących danych. Żadnego buildu nie zgłoszono do App Store.

## Lokalna procedura

Nie używamy EAS. Konfiguracja Expo jest źródłem Bundle ID, Team ID i numerów wersji.
Projekt `apps/mobile/ios` jest generowany i ignorowany przez Git.
Procedura dotyczy [SDK 58 i integracji SwiftPM](./sdk58-migration.md).
Nie stosować `MOJE_AUTO_NATIVE_QA=1` do archiwum przeznaczonego dla tej aplikacji sklepowej.

1. Odtworzyć zależności przez `nub run deps:install`. Lokalny `nub.lock` pozostaje ignorowany.
2. Uruchomić `nub run check`, audyt i Expo Doctor. Rozstrzygnąć ostrzeżenia, nie wyciszać ich.
3. W `apps/mobile` przygotować projekt i integrację SwiftPM:

   ```sh
   MOJE_AUTO_NATIVE_QA=0 CI=1 nub run ios:prepare
   ```

   Skrypt wykonuje potrzebny prebuild, autolinking i codegen, konfiguruje SwiftPM
   oraz zapisuje odciski wejściowe sprawdzane podczas kompilacji w Xcode.

4. Compare the Bundle ID and build number with the Expo configuration and the last uploaded build.
   For the next upload, use a build number that App Store Connect has not yet accepted.
5. Use the `NODE_BINARY` written to `ios/.xcode.env` by the preparation script.
   If `ios/.xcode.env.local` exists, verify that its override points to the same Node executable
   as `nub node which`.
6. Otworzyć `apps/mobile/ios/MojeAuto.xcodeproj` w Xcode, sprawdzić Team i automatyczne podpisywanie.
   Archiwizować Release dla urządzeń iOS, nie dla symulatora.
7. Zainstalować Release jako aktualizację na fizycznym iPhonie z docelowym iOS i wykonać zimny start.
   Udane testy, archiwum i upload nie potwierdzają, że aplikacja się uruchamia: build `0.8.0 (1)`
   przeszedł je wszystkie, a na iOS 27 kończył się awarią przy starcie.
8. Zweryfikować archiwum i dystrybuować przez Organizer do App Store Connect.
   Uzupełnić wymagane deklaracje zgodnie z faktycznym użyciem SDK i kryptografii.
   Nie traktować samego utworzenia archiwum jako potwierdzonego uploadu.
9. Po przetworzeniu buildu sprawdzić go najpierw wewnętrznie przez TestFlight.
   Udostępnienie zewnętrzne i Beta App Review są odrębnymi krokami.

Hasła, certyfikaty i klucze prywatne pozostają poza repozytorium i rozmową.

## Znane ostrzeżenia

- Upload zgłasza brak dSYM dla prekompilowanych bibliotek (Expo, React, Hermes, SDWebImage, libavif).
  Nie blokuje to przyjęcia pakietu, ale ogranicza czytelność raportów awarii z tych bibliotek.
- Po zmianie ekranu startowego iPhone może nadal pokazywać zapamiętany stary obraz. Pomaga restart
  urządzenia; zob. [Apple TN3118](https://developer.apple.com/documentation/technotes/tn3118-debugging-your-apps-launch-screen).
