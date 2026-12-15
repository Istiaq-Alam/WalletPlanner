package com.walletplanner.mrt

import android.app.Activity
import android.content.Context
import android.nfc.NfcAdapter
import android.nfc.Tag
import android.nfc.tech.NfcF
import android.webkit.JavascriptInterface
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * Reference FeliCa bridge for the optional WalletPlanner Android wrapper.
 *
 * The class is exposed to the WebView as `window.WalletPlannerNFC`:
 *
 *   webView.addJavascriptInterface(MrtFelicaBridge(activity), "WalletPlannerNFC")
 *
 * The host Activity must forward `onNewIntent(intent)` to [handleIntent] and
 * call [enableForegroundDispatch] in `onResume` / [disableForegroundDispatch]
 * in `onPause`. `scanCard()` blocks a WebView background thread until a card
 * answers or [cancelScan] is called, and always returns a JSON string:
 *
 *   { "idm": "...", "serial": "MRT-XXXX", "balanceBdt": 425, "trips": [ ... ] }
 *   { "error": "timeout" | "removed" | "cancelled" | "read_failed" | "disabled" }
 *
 * DMTCL MRT Pass and Rapid Pass cards are Sony FeliCa (NfcF) with a 8-byte IDm
 * and a stored-value block on their transit system. The service code and block
 * layout below are placeholders kept in one place; verify them against a card
 * dump from an authorized card before shipping an APK.
 */
class MrtFelicaBridge(private val activity: Activity) {

    companion object {
        private const val TIMEOUT_MS = 15_000L
        private const val BLOCK_BYTES = 16

        /** Transit system service code (little-endian) for the MRT pass purse. */
        private const val SERVICE_PURSE = 0x0009

        /** Tap history: 20 recent entries, written as a ring buffer by the gate. */
        private const val SERVICE_HISTORY = 0x000B
        private const val HISTORY_BLOCKS = 12

        /** Station codes must match `felicaCode` in public/js/mrt-fare.js. */
        private val STATION_CODES = mapOf(
            0x1001 to "uttara_north", 0x1002 to "uttara_center", 0x1003 to "uttara_south",
            0x1004 to "pallabi", 0x1005 to "mirpur_11", 0x1006 to "mirpur_10",
            0x1007 to "kazipara", 0x1008 to "shewrapara", 0x1009 to "agargaon",
            0x100A to "bijoy_sarani", 0x100B to "farmgate", 0x100C to "karwan_bazar",
            0x100D to "shahbagh", 0x100E to "dhaka_university", 0x100F to "secretariat",
            0x1010 to "motijheel",
        )
    }

    private val adapter: NfcAdapter? = NfcAdapter.getDefaultAdapter(activity)
    @Volatile private var currentLatch: CountDownLatch? = null
    private val currentResult = AtomicReference<String?>(null)
    @Volatile private var cancelled = false

    /** Foreground dispatch step 1: listen for FeliCa tags while the app is open. */
    fun enableForegroundDispatch() {
        // The wrapper keeps the plain dispatch; filtering on NfcF avoids
        // stealing bank-card (NfcA) taps from other apps.
        activity.runOnUiThread {
            adapter?.enableForegroundDispatch(
                activity,
                android.app.PendingIntent.getActivity(
                    activity, 0, activity.intent,
                    android.app.PendingIntent.FLAG_MUTABLE or android.app.PendingIntent.FLAG_UPDATE_CURRENT
                ),
                null, null
            )
        }
    }

    /** Foreground dispatch step 2: release the reader when the app pauses. */
    fun disableForegroundDispatch() {
        activity.runOnUiThread { adapter?.disableForegroundDispatch(activity) }
    }

    /** Host Activity forwards `onNewIntent` here. */
    fun handleIntent(intent: android.content.Intent?) {
        val tag: Tag = intent?.getParcelableExtra(NfcAdapter.EXTRA_TAG) ?: return
        if (tag.techList.none { it == NfcF::class.java.name }) return
        // Read on a worker thread so the main thread is free to draw the radar.
        Thread {
            val json = try {
                readCard(tag).toString()
            } catch (e: Exception) {
                JSONObject().put("error", "read_failed").put("message", e.message ?: "").toString()
            }
            // Store before releasing the latch, so scanCard() sees the result.
            currentResult.set(json)
            currentLatch?.countDown()
        }.start()
    }

    @JavascriptInterface
    fun isEnabled(): Boolean = adapter != null && adapter.isEnabled

    /** Blocks until the card is read or the timeout expires; returns JSON. */
    @JavascriptInterface
    fun scanCard(): String {
        if (!isEnabled()) return JSONObject().put("error", "disabled").toString()
        cancelled = false
        // A fresh latch per scan: each JS call runs on its own WebView thread.
        val scanLatch = CountDownLatch(1)
        currentLatch = scanLatch
        currentResult.set(null)
        return try {
            if (!scanLatch.await(TIMEOUT_MS, TimeUnit.MILLISECONDS)) {
                JSONObject().put("error", if (cancelled) "cancelled" else "timeout").toString()
            } else {
                currentResult.get() ?: JSONObject().put("error", "read_failed").toString()
            }
        } finally {
            currentLatch = null
            currentResult.set(null)
        }
    }

    @JavascriptInterface
    fun cancelScan() {
        cancelled = true
        currentResult.set(JSONObject().put("error", "cancelled").toString())
        currentLatch?.countDown()
    }

    /** Poll the card, read the purse and history blocks, and map them to JSON. */
    private fun readCard(tag: Tag): JSONObject {
        val nfcF = NfcF.get(tag) ?: throw IllegalStateException("Not a FeliCa tag")
        nfcF.use { tech ->
            tech.connect()
            val idm = tech.tag.id
            val pmm = tech.manufacturer
            val systemCode = bytesToInt(pmm, 2, 2)
            // Polling (0x00) with the system code selects the transit system.
            val poll = byteArrayOf(0x00, (systemCode and 0xFF).toByte(), ((systemCode shr 8) and 0xFF).toByte(), 0x01, 0x00)
            val polled = tech.transceive(poll)
            if (polled.size < 10) throw IllegalStateException("Card did not answer polling")

            val purse = readWithoutEncryption(tech, 0x80, SERVICE_PURSE, 1)
            val balanceBdt = purse?.let { bytesToInt(it, 0, 4) } ?: 0
            val history = readWithoutEncryption(tech, 0x80, SERVICE_HISTORY, HISTORY_BLOCKS)
            val trips = history?.let { parseHistory(it) } ?: JSONArray()

            val json = JSONObject()
                .put("idm", idm.joinToString("") { "%02X".format(it) })
                .put("serial", "")
                .put("balanceBdt", balanceBdt)
                .put("trips", trips)
            // Leaving the field early is the commonest user error; report it
            // before the timeout hides the reason.
            if (cancelled) return JSONObject().put("error", "cancelled")
            return json
        }
    }

    /**
     * FeliCa Read Without Encryption (0x06) for `blockCount` blocks starting at
     * block 0. Returns the raw block bytes or null when the card refuses.
     */
    private fun readWithoutEncryption(tech: NfcF, cards: Int, serviceCode: Int, blockCount: Int): ByteArray? {
        val blocks = (0..<blockCount).map { it.toByte() } // 0x00-0x0F: plain blocks, block 0 is 0x8000
        val cmd = ArrayList<Byte>()
        cmd.add(0x06) // Read Without Encryption
        cmd.add((cards and 0xFF).toByte())
        cmd.add((serviceCode and 0xFF).toByte())
        cmd.add(((serviceCode shr 8) and 0xFF).toByte())
        cmd.add((blocks.size and 0xFF).toByte())
        for (index in blocks.indices) {
            // Two-byte block element: 0x80xx means "plain block xx".
            cmd.add(0x80.toByte())
            cmd.add(blocks[index])
        }
        val response = tech.transceive(cmd.toByteArray())
        if (response.size < 12 || response[0].toInt() != 0x07) return null
        val status1 = response[10].toInt() and 0xFF
        val status2 = response[11].toInt() and 0xFF
        if ((status1 and 0x01) != 0 && status2 != 0) return null
        return response.copyOfRange(12, response.size)
    }

    /**
     * History block layout (per 16-byte entry, placeholder for the DMTCL format):
     *   bytes 0-1: transaction sequence on the card (monotonic)
     *   byte 2   : 0x00 ride, 0x01 top-up
     *   bytes 3-4: entry station code
     *   bytes 5-6: exit station code
     *   bytes 7-8: fare in whole BDT
     *   bytes 9-10: balance after the transaction in whole BDT
     *   bytes 11-15: unix time in seconds
     */
    private fun parseHistory(raw: ByteArray): JSONArray {
        val array = JSONArray()
        var offset = 0
        while (offset + BLOCK_BYTES <= raw.size) {
            val txSeq = bytesToInt(raw, offset, 2)
            val kind = raw[offset + 2].toInt() and 0xFF
            val fromCode = bytesToInt(raw, offset + 3, 2)
            val toCode = bytesToInt(raw, offset + 5, 2)
            val amount = bytesToInt(raw, offset + 7, 2)
            val balance = bytesToInt(raw, offset + 9, 2)
            val seconds = bytesToInt(raw, offset + 11, 5).toLong()
            if (txSeq > 0) {
                val trip = JSONObject()
                    .put("txSeq", txSeq)
                    .put("type", if (kind == 0x01) "topup" else "ride")
                    .put("amountBdt", amount)
                    .put("balanceAfterBdt", balance)
                    .put("timestamp", seconds * 1000L)
                if (kind != 0x01) {
                    trip.put("fromStationCode", fromCode)
                    trip.put("toStationCode", toCode)
                }
                array.put(trip)
            }
            offset += BLOCK_BYTES
        }
        return array
    }

    private fun bytesToInt(bytes: ByteArray, offset: Int, length: Int): Int {
        var value = 0
        for (i in 0 until length) {
            if (offset + i >= bytes.size) break
            value = (value shl 8) or (bytes[offset + i].toInt() and 0xFF)
        }
        return value
    }
}
