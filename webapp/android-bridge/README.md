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

- Success: `{ "idm": "0123...", "serial": "", "balanceBdt": 425, "trips": [ ... ], "inTransit": null }`
  - Each trip: `txSeq`, `type` (`ride` or `topup`), `amountBdt`,
    `balanceAfterBdt`, `timestamp` (Unix ms), `midJourney` (true for a gate
    entry with no exit yet). Rides also carry `fromStationId`/`toStationId`
    when the station code is known, or `fromStationCode`/`toStationCode`
    otherwise.
  - `inTransit`: `{ fromStationId, fromStationCode, txSeq }` when Block 0 is a
    gate entry with exit code `0x00`, otherwise `null`.
  - `balanceBdt` is `null` when the history cannot be read.
- Failure: `{ "error": "timeout" | "removed" | "cancelled" | "read_failed" | "disabled" }`

`isEnabled()` returns whether NFC is present and turned on.
`cancelScan()` stops a waiting scan.

The frames follow the FeliCa / Android `NfcF` convention: the first byte of
every request and response is LEN, counting itself.

## Card layout

Rapid Pass (DTCA) and MRT Pass (DMTCL) use FeliCa with this layout:

- Polling `0x00` under system code `0x8008`, then wildcard `0xFFFF`.
- Service code `0x220F` (transaction history), read with Read Without
  Encryption `0x06`, up to 20 blocks of 16 bytes (`Block 0` = newest tap).
- Block bytes: `0-1` terminal/event type, `2-3` subtype, `4-5` packed date
  (7 bits year since 2000, 4 bits month, 5 bits day), `6` entry station code
  (`0x01` = Uttara North ... `0x10` = Motijheel), `7` exit station code
  (`0x00` = mid-journey), `10-12` balance in Taka (3 bytes little-endian),
  `13-15` sequence counter (3 bytes little-endian).
- The fare or top-up amount is the balance difference against the older block.
- Station codes live in `STATION_IDS` and must stay in step with
  `MRT_STATIONS` in `public/js/mrt-fare.js`.

Reading does not write to the card. It only sends Polling and Read Without
Encryption.
