# Android FeliCa bridge

`MrtFelicaBridge.kt` is the reference Android class that lets the WalletPlanner
web app read a Dhaka MRT / Rapid Pass card over NFC. It exposes
`window.WalletPlannerNFC` to the WebView, and `public/js/mrt-nfc-bridge.js`
detects it at runtime. Without it the app stays in manual mode.

## Compile check

```bash
kotlinc -cp "$ANDROID_HOME/platforms/android-34/android.jar" \
  MrtFelicaBridge.kt -d build/mrtbridge
```

No other dependency is needed; `org.json` and the Android NFC classes come from
the platform.

## Manifest

```xml
<uses-permission android:name="android.permission.NFC" />
<uses-feature android:name="android.hardware.nfc" android:required="false" />

<activity
    android:name=".MainActivity"
    android:launchMode="singleTop"
    android:exported="true">
  <!-- ... -->
  <intent-filter>
    <action android:name="android.nfc.action.TECH_DISCOVERED" />
    <category android:name="android.intent.category.DEFAULT" />
  </intent-filter>
  <meta-data
      android:name="android.nfc.action.TECH_DISCOVERED"
      android:resource="@xml/nfc_tech_filter" />
</activity>
```

`res/xml/nfc_tech_filter.xml` limits the filter to FeliCa tags:

```xml
<?xml version="1.0" encoding="utf-8"?>
<resources xmlns:xliff="urn:oasis:names:tc:xliff:document:1.2">
  <tech-list>
    <tech>android.nfc.tech.NfcF</tech>
  </tech-list>
</resources>
```

## Activity wiring

```kotlin
private lateinit var nfcBridge: MrtFelicaBridge

override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // ... create the WebView with JavaScript enabled
    nfcBridge = MrtFelicaBridge(this)
    webView.addJavascriptInterface(nfcBridge, "WalletPlannerNFC")
    // Cold start from a tag tap: hand the intent to the bridge.
    if (savedInstanceState == null) nfcBridge.handleIntent(intent)
}

override fun onResume() {
    super.onResume()
    nfcBridge.enableForegroundDispatch()
}

override fun onPause() {
    super.onPause()
    nfcBridge.disableForegroundDispatch()
}

override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    nfcBridge.handleIntent(intent)
}
```

Load the app URL in the WebView. The page calls `WalletPlannerNFC.scanCardAsync()`
and then polls `takeScanResult()` until a card answers, the timeout runs out or
`cancelScan()` is called. These calls return at once, so the WebView stays
responsive and the "Card is scanning" state can paint. Older wrappers that only
expose `scanCard()` still work: that call waits on a background thread and
returns the same JSON string.

## Bridge contract

`scanCardAsync()` starts a scan and returns `true` when it starts.
`takeScanResult()` returns the JSON string below once, then `null` until the
next scan finishes. `scanCard()` returns the same JSON string directly, never
throws:

- Success: `{ "idm": "0123...", "serial": "", "balanceBdt": 425, "trips": [ ... ] }`
  - Each trip: `txSeq`, `type` (`ride` or `topup`), `amountBdt`,
    `balanceAfterBdt`, `timestamp` (Unix ms). Rides also carry
    `fromStationId`/`toStationId` when the station code is known, or
    `fromStationCode`/`toStationCode` otherwise.
- Failure: `{ "error": "timeout" | "removed" | "cancelled" | "read_failed" | "disabled" }`

`isEnabled()` returns whether NFC is present and turned on.
`cancelScan()` stops a waiting scan.

The frames follow the FeliCa / Android `NfcF` convention: the first byte of
every request and response is LEN, counting itself.

## Placeholders: verify before shipping

The card layout is not public. Edit these constants at the top of the class
after checking an authorized card dump:

- `SYSTEM_CODE` (currently `0xFFFF`, the polling wildcard)
- `SERVICE_PURSE` (`0x0009`) and `SERVICE_HISTORY` (`0x000B`)
- `HISTORY_BLOCKS` (`12`)
- The purse block layout (bytes 0-3) and the history entry layout and byte
  order in `parseHistory()`
- `STATION_CODES`, which must match `felicaCode` in
  `public/js/mrt-fare.js`

Reading does not write to the card. It only sends Polling and Read Without
Encryption.
