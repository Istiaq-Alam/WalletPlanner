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

## iOS build

### Quick steps

When you build on your Mac:

1. Run `flutter pub get`.
2. Run `cd ios && pod install`.
3. Open `Runner.xcworkspace` in Xcode.
4. Select your Apple Team and a unique bundle ID if needed.
5. Build and run on an iPhone.
6. Open the login page and tap **Continue with Google**.

### Detailed steps

1. Install Xcode from the Mac App Store. Open it once and accept the license.
2. Install Flutter and CocoaPods on the Mac. Run `flutter doctor` and fix any red items.
3. Open Terminal in the `androidapp` folder:

```bash
cd androidapp
flutter pub get
cd ios
pod install
```

4. Open `ios/Runner.xcworkspace` in Xcode. Use the `.xcworkspace` file, not `.xcodeproj`.
5. In Xcode, select the Runner target → Signing & Capabilities → choose your Apple Developer Team. The bundle ID is `dev.pages.walletplanner`. Change it if it is already taken.
6. Connect your iPhone with a USB cable. Trust the phone. Select it in Xcode and press Run. For the simulator, select an iPhone simulator and press Run.
7. For a release build, run:

```bash
flutter build ipa --release
```

The IPA file goes to `androidapp/build/ios/ipa/`. Upload it to App Store Connect with Xcode Organizer or Transporter.

Notes

- The `ios/Podfile` is missing in the repo right now. The iOS plugins need CocoaPods. If `pod install` says there is no Podfile, tell me and I will add one.
- The iOS app loads `https://walletplanner.pages.dev/`. Deploy the web changes first.
- Native MRT FeliCa card scan is Android-only. On iOS, the app uses manual mode.
- Camera permission text is already in `Info.plist`. The iOS target is 13.0.
- App Store and TestFlight need an Apple Developer Program account. A free Apple ID can test on your own iPhone for 7 days.
