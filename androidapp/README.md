# WalletPlanner Flutter App

Cross-platform Flutter shell for the WalletPlanner PWA
(`https://walletplanner.pages.dev/`) with a native Android Sony FeliCa (`NfcF`)
reader for Dhaka MRT Pass and Rapid Pass cards.

## Structure

- `lib/main.dart` — app entry, mint-emerald theme and edge-to-edge system bars.
- `lib/screens/webview_shell.dart` — `flutter_inappwebview` host, origin-locked
  JavaScript bridge, downloads/share sheet, external links, camera permission
  and hardware Back handling.
- `lib/services/mrt_nfc_service.dart` — Dart side of
  `MethodChannel('dev.pages.walletplanner/nfc')`; returns unsupported on iOS,
  Windows, macOS and Linux.
- `lib/widgets/offline_screen.dart` — native first-load offline card with
  **Retry** and **Scan MRT Card Offline**.
- `android/app/src/main/kotlin/dev/pages/walletplanner/MrtFelicaReader.kt` —
  Android reader mode, FeliCa Polling/Read Without Encryption on service
  `0x220F` (blocks 0..19), station codes 10..90 and JSON result.
- `android/app/src/main/kotlin/dev/pages/walletplanner/MainActivity.kt` —
  MethodChannel wiring and reader lifecycle.

## Build

```bash
flutter pub get
flutter analyze
flutter test
flutter build apk --debug
# Debug APK: build/app/outputs/flutter-apk/app-debug.apk
```

For release signing and Play Store steps see `PLAY_STORE_CHECKLIST.md`.

## JavaScript bridge contract

Injected only on `https://walletplanner.pages.dev` at document start:

- `getStatus()` → `{ supported, enabled, platform }`
- `isEnabled()` → boolean
- `scanCard(options)` → Promise of scan payload or `{ error }`
- `scanCardAsync(options)` + `takeScanResult()` → non-blocking contract used by
  `webapp/public/js/mrt-nfc-bridge.js`
- `cancelScan()`, `openNfcSettings()`, `setPassiveScan(enabled)`

Ambient taps dispatch `window.dispatchEvent(new CustomEvent('wp:nfc-card-scanned',
{ detail: payload }))` while the foreground passive listener is active. The web
app listens with `initPassiveMrtScanListener()`.
