# WalletPlanner Google Play Checklist

## App identity

- **App name:** WalletPlanner
- **Application ID:** `dev.pages.walletplanner`
- **Web app URL:** `https://walletplanner.pages.dev/`
- **Minimum Android version:** Android 7.0 (API 24), `minSdk = 24`
- **Target Android version:** Android 15 (API 35), `targetSdk = 35`
- **Compile SDK:** API 36 (current `flutter_inappwebview` plugins require it)

## Permissions and features

| Item | Value | Play Console note |
| --- | --- | --- |
| `INTERNET` | Required | Loads the WalletPlanner PWA and sync API |
| `ACCESS_NETWORK_STATE` | Required | Shows the native offline screen and network change state |
| `NFC` | Required | Reads MRT Pass / Rapid Pass FeliCa cards on supported phones |
| `CAMERA` | Optional | Receipt photo attachment |
| `android.hardware.nfc` | `required="false"` | Non-NFC phones can still install the app |
| `android.hardware.camera` | `required="false"` | Non-camera devices can install the app |
| Cleartext traffic | Disabled | `android:usesCleartextTraffic="false"`, HTTPS only |
| Backup | Disabled | `android:allowBackup="false"`, `android:fullBackupContent="false"` |

## Data Safety answers

Use these answers in **Play Console → App content → Data safety**:

- **Does the app collect or share user data?** Yes, the web app account and ledger sync with the user's WalletPlanner account on Cloudflare Workers/D1.
- **Data types collected:**
  - **Personal info:** Name, email address (account sign-in).
  - **Financial info:** User-entered transactions, wallets, budgets and Metro Card balance/trip history.
  - **Photos and videos:** Receipt images, only when the user attaches one.
  - **App activity / other:** No advertising ID, no third-party ad SDK, no analytics SDK.
- **Is the data encrypted in transit?** Yes, HTTPS only.
- **Can users request data deletion?** Yes, in the app account settings (and via support email).
- **Is data shared with third parties?** No. Data is processed by Cloudflare for hosting and sync only.
- **NFC card data:** The FeliCa card ID (`IDm`), balance and trip history are read on the device. They are stored in the user's own WalletPlanner ledger and synced to the user's Cloudflare account over HTTPS. NFC reads do not write to the card. No card data is sent to advertisers or other third parties.
- **No ads or tracking:** The app contains no ad SDK and no cross-app tracking.

## App Access notes for Google reviewers

Provide these steps in **App content → App access**:

1. Install the app and open it. It loads `https://walletplanner.pages.dev/`.
2. Use the reviewer test account:
   - Email: `REVIEWER_EMAIL`
   - Password: `REVIEWER_PASSWORD`
   - Replace these placeholders in the Play Console form; do not put real credentials in this file.
3. If Google Sign-In is required for review, provide a test account that uses email and password, or add a review note that the email/password sign-in path works without Google.
4. NFC testing: NFC hardware is **not required** to use the app. On a phone without NFC, or when opened in a browser, the Metro Card screen falls back to manual setup and the Line-6 fare calculator. A reviewer without an MRT card can use the manual path.
5. The native **Scan MRT Card Offline** card on the offline error screen works only on a physical NFC Android phone. The emulator reports `This device cannot read FeliCa cards.` as expected.
6. No login is required to view the offline first-load screen. Data entry and sync require sign-in.

## Build and signing

1. Generate an upload keystore (keep it outside the repository):
   ```bash
   keytool -genkeypair -v -keystore ~/keys/walletplanner-upload-key.jks \
     -keyalg RSA -keysize 2048 -validity 10000 -alias walletplanner
   ```
2. Copy the example file and fill in the real values:
   ```bash
   cp android/key.properties.example android/key.properties
   ```
   `storeFile` must point to the keystore path. Do not commit `key.properties` or the `.jks` file.
3. Build the release App Bundle:
   ```bash
   flutter pub get
   flutter build appbundle --release
   # Output: build/app/outputs/bundle/release/app-release.aab
   ```
4. Optional release APK for local testing:
   ```bash
   flutter build apk --release
   # Output: build/app/outputs/flutter-apk/app-release.apk
   ```
5. If `key.properties` is missing, the release build falls back to debug signing so `flutter run --release` still works. Use a real upload key for Play Console uploads.

The release build enables R8 code shrinking and resource shrinking. `proguard-rules.pro` keeps `MrtFelicaReader`, `MainActivity` and the `flutter_inappwebview` classes.

## Manual release checks

- [ ] `flutter analyze` passes with zero errors.
- [ ] `flutter test` passes.
- [ ] `flutter build appbundle --release` succeeds.
- [ ] Install the bundle/APK on a physical NFC phone and open the app online.
- [ ] Flip the Dashboard balance card to the Metro Card and tap a real MRT Pass / Rapid Pass card. Check the balance and trips import.
- [ ] Re-scan the same card and confirm trips are not duplicated.
- [ ] Turn on airplane mode, force-stop the app, open it again and confirm the saved app and offline ledger work.
- [ ] Clear app data with airplane mode on and confirm the native **You are offline** screen shows **Retry** and **Scan MRT Card Offline**.
- [ ] Check that a receipt photo can be selected from the file input.
- [ ] Export a JSON/CSV/XLS backup and confirm the Android share sheet opens.
- [ ] Export the WalletPlanner report PDF and confirm the shared file is a real A4 PDF with selectable text and the page header/footer on every page.
- [ ] Check external links (`mailto:`, `rapidpass.com.bd`) open outside the app.
- [ ] Confirm the hardware Back button goes back in the WebView and asks to close only at the root page.
- [ ] Confirm the APK does not declare NFC as a required feature:
  ```bash
  $ANDROID_HOME/build-tools/36.0.0/aapt dump badging build/app/outputs/flutter-apk/app-release.apk | grep -i nfc
  ```

## Web deployment note

The Flutter shell loads the live web app at `https://walletplanner.pages.dev/`. Deploy `webapp/` before publishing the Android build so the new bridge listener (`initPassiveMrtScanListener`) and the updated Metro Card integration are live. The shell is backward compatible with the earlier bridge contract (`scanCardAsync` / `takeScanResult` / `isEnabled`).
