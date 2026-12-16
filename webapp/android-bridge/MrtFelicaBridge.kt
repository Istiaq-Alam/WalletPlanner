package com.walletplanner.mrt

import android.app.Activity
import android.app.PendingIntent
import android.content.Intent
import android.content.IntentFilter
import android.nfc.NfcAdapter
import android.nfc.Tag
import android.nfc.TagLostException
import android.nfc.tech.NfcF
import android.os.Build
import android.webkit.JavascriptInterface
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Reference FeliCa bridge for the optional WalletPlanner Android wrapper.
 *
 * The class is exposed to the WebView as `window.WalletPlannerNFC`:
 *
 *   webView.addJavascriptInterface(MrtFelicaBridge(activity), "WalletPlannerNFC")
 *
 * The host Activity must call [enableForegroundDispatch] in `onResume`,
 * [disableForegroundDispatch] in `onPause`, and forward `onNewIntent(intent)`
 * to [handleIntent]. See README.md in this folder for the manifest entries.
 *
 * `scanCard()` blocks the WebView JavaScript thread until a card answers, the
 * timeout expires or [cancelScan] is called. It always returns a JSON string:
 *
 *   { "idm": "...", "serial": "", "balanceBdt": 425, "trips": [ ... ] }
 *   { "error": "timeout" | "removed" | "cancelled" | "read_failed" | "disabled" }
 *
 * Every frame sent to `NfcF.transceive` starts with a LEN byte that counts
 * itself, and every response frame starts with a LEN byte too. The response
 * code is therefore at index 1, not index 0.
 *
 * DMTCL MRT Pass and Rapid Pass cards are Sony FeliCa (NfcF). The transit
 * system code, the service codes and the block layout below are placeholders
 * kept in one place. Verify them against an authorized card dump before
 * shipping an APK.
 */
class MrtFelicaBridge(private val activity: Activity) {

    companion object {
        private const val TIMEOUT_MS = 15_000L
        private const val BLOCK_BYTES = 16

        /** Some cards accept at most 4 blocks per Read Without Encryption. */
        private const val MAX_BLOCKS_PER_READ = 4

        /**
         * Poll with the wildcard system code 0xFFFF so no system code is
         * hard-coded. Replace with the DMTCL transit system code when known.
         */
        private const val SYSTEM_CODE = 0xFFFF

        /** Transit system service code (little-endian on the wire) for the purse. */
        private const val SERVICE_PURSE = 0x0009

        /** Tap history: 12 blocks, read in chunks, written by the gate. */
        private const val SERVICE_HISTORY = 0x000B
        private const val HISTORY_BLOCKS = 12

        /** Station codes must match `felicaCode` in public/js/mrt-fare.js. */
        private val STATION_CODES = mapOf(
            0x1001 to "uttara_north", 0x1002 to "uttara_center", 0x1003 to "uttara_south",
            0x1004 to "pallabi", 0x1005 to "mirpur_11", 0x1006 to "mirpur_10",
            0x1007 to "kazipara", 0x1008 to "shewrapara", 0x1009 to "agargaon",
            0x100A to "bijoy_sarani", 0x100B to "farmgate", 0x100C to "karwan_bazar",
            0x100D to "shahbagh", 0x100E to "dhaka_university", 0x100F to "secretariat",
            0x1010 to "motijheel"
        )
    }

    /** One in-flight scan: its own latch and result, so an old scan cannot leak. */
    private class PendingScan {
        val latch = CountDownLatch(1)
        @Volatile var result: String? = null
    }

    private val adapter: NfcAdapter? = NfcAdapter.getDefaultAdapter(activity)
    @Volatile private var pendingScan: PendingScan? = null
    /** Result of the last [scanCardAsync] call, polled by [takeScanResult]. */
    private val asyncLock = Any()
    private var asyncResult: String? = null
    /** True while a worker thread reads a tag; a second tap is ignored. */
    private val reading = AtomicBoolean(false)

    /**
     * Foreground dispatch: listen for FeliCa tags only while the app is open.
     * Filtering on [NfcF] avoids stealing bank-card (NfcA) taps from other apps.
     */
    fun enableForegroundDispatch() {
        val nfc = adapter ?: return
        // A small explicit Intent, not activity.intent: a null data URI keeps
        // the PendingIntent small enough for the foreground dispatch call.
        val intent = Intent(activity, activity.javaClass).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }
        val pendingIntent = PendingIntent.getActivity(activity, 0, intent, flags)
        val filter = IntentFilter(NfcAdapter.ACTION_TECH_DISCOVERED)
        val techLists = arrayOf(arrayOf(NfcF::class.java.name))
        activity.runOnUiThread {
            nfc.enableForegroundDispatch(activity, pendingIntent, arrayOf(filter), techLists)
        }
    }

    /** Release the reader when the app pauses. */
    fun disableForegroundDispatch() {
        val nfc = adapter ?: return
        activity.runOnUiThread { nfc.disableForegroundDispatch(activity) }
    }

    /** Host Activity forwards `onNewIntent` here. */
    @Suppress("DEPRECATION")
    fun handleIntent(intent: Intent?) {
        val tag: Tag = intent?.getParcelableExtra(NfcAdapter.EXTRA_TAG) ?: return
        if (tag.techList == null || tag.techList.none { it == NfcF::class.java.name }) return
        // Ignore taps when no scan is waiting, or while another tap is read.
        val scan = pendingScan ?: return
        if (!reading.compareAndSet(false, true)) return
        // Read on a worker thread so the main thread stays free to draw the UI.
        Thread {
            val json = try {
                readCard(tag).toString()
            } catch (e: TagLostException) {
                // The card left the field before the read finished.
                errorJson("removed")
            } catch (e: Exception) {
                errorJson("read_failed", e.message)
            }
            try {
                // Only the scan this tap was started for gets the result.
                if (pendingScan === scan && scan.result == null) {
                    scan.result = json
                    scan.latch.countDown()
                }
            } finally {
                reading.set(false)
            }
        }.start()
    }

    @JavascriptInterface
    fun isEnabled(): Boolean = adapter != null && adapter.isEnabled

    /** Blocks until the card is read, the timeout expires or cancelScan() runs. */
    @JavascriptInterface
    fun scanCard(): String {
        if (!isEnabled()) return errorJson("disabled")
        val scan = PendingScan()
        val previous = pendingScan
        pendingScan = scan
        // A second concurrent call supersedes the first one.
        if (previous != null) {
            previous.result = errorJson("cancelled")
            previous.latch.countDown()
        }
        return try {
            val answered = scan.latch.await(TIMEOUT_MS, TimeUnit.MILLISECONDS)
            if (!answered) errorJson("timeout") else (scan.result ?: errorJson("read_failed"))
        } catch (e: InterruptedException) {
            Thread.currentThread().interrupt()
            errorJson("cancelled")
        } finally {
            if (pendingScan === scan) pendingScan = null
        }
    }

    /**
     * Non-blocking scan: returns at once. [takeScanResult] then returns the
     * JSON result once it is ready, or null while the reader still waits.
     */
    @JavascriptInterface
    fun scanCardAsync() {
        if (!isEnabled()) {
            synchronized(asyncLock) { asyncResult = errorJson("disabled") }
            return
        }
        val scan = PendingScan()
        val previous = pendingScan
        pendingScan = scan
        // A second concurrent call supersedes the first one.
        if (previous != null) {
            previous.result = errorJson("cancelled")
            previous.latch.countDown()
        }
        synchronized(asyncLock) { asyncResult = null }
        Thread {
            val result = try {
                val answered = scan.latch.await(TIMEOUT_MS, TimeUnit.MILLISECONDS)
                if (!answered) errorJson("timeout") else (scan.result ?: errorJson("read_failed"))
            } catch (e: InterruptedException) {
                Thread.currentThread().interrupt()
                errorJson("cancelled")
            } finally {
                if (pendingScan === scan) pendingScan = null
            }
            synchronized(asyncLock) { asyncResult = result }
        }.start()
    }

    /** Returns the finished [scanCardAsync] result once, or null while waiting. */
    @JavascriptInterface
    fun takeScanResult(): String? {
        synchronized(asyncLock) {
            val value = asyncResult ?: return null
            asyncResult = null
            return value
        }
    }

    @JavascriptInterface
    fun cancelScan() {
        val scan = pendingScan ?: return
        if (scan.result == null) {
            scan.result = errorJson("cancelled")
            scan.latch.countDown()
        }
    }

    private fun errorJson(code: String, message: String? = null): String {
        val json = JSONObject().put("error", code)
        if (!message.isNullOrEmpty()) json.put("message", message)
        return json.toString()
    }

    /** Poll the card, read the purse and history blocks, and map them to JSON. */
    private fun readCard(tag: Tag): JSONObject {
        val nfcF = NfcF.get(tag) ?: throw IllegalStateException("Not a FeliCa tag")
        return nfcF.use { tech ->
            tech.connect()
            val idm = poll(tech, SYSTEM_CODE)
            val purse = readWithoutEncryption(tech, idm, SERVICE_PURSE, 0, 1)
            // Placeholder layout: balance in whole BDT at bytes 0-3, little-endian.
            val balanceBdt = purse?.let { bytesToInt(it, 0, 4) } ?: 0
            val history = readBlockRange(tech, idm, SERVICE_HISTORY, HISTORY_BLOCKS)
            val trips = history?.let { parseHistory(it) } ?: JSONArray()
            JSONObject()
                .put("idm", idm.joinToString("") { "%02X".format(it.toInt() and 0xFF) })
                // FeliCa has no printed serial number on the card.
                .put("serial", "")
                .put("balanceBdt", balanceBdt)
                .put("trips", trips)
        }
    }

    /**
     * Polling command 0x00. Frame: LEN(6), 0x00, system code (big-endian),
     * request code 0x01, time slot 0x00. Response: LEN, 0x01, IDm (8), PMm (8).
     * Returns the 8-byte IDm.
     */
    private fun poll(tech: NfcF, systemCode: Int): ByteArray {
        val command = byteArrayOf(
            0x06,
            0x00,
            ((systemCode shr 8) and 0xFF).toByte(),
            (systemCode and 0xFF).toByte(),
            0x01,
            0x00
        )
        val response = tech.transceive(command)
        if (response.size < 18 || (response[1].toInt() and 0xFF) != 0x01) {
            throw IllegalStateException("Card did not answer polling")
        }
        return response.copyOfRange(2, 10)
    }

    /**
     * Read Without Encryption (0x06) for `blockCount` blocks starting at
     * `startBlock`. Returns the block bytes or null when the card refuses.
     *
     * Command: LEN, 0x06, IDm (8), number of services (1), service code
     * (little-endian, 2), number of blocks (1), then (0x80, block number) per
     * block. Response: LEN, 0x07, IDm (8), Status Flag1, Status Flag2, number
     * of blocks, 16 bytes of data per block.
     */
    private fun readWithoutEncryption(
        tech: NfcF,
        idm: ByteArray,
        serviceCode: Int,
        startBlock: Int,
        blockCount: Int
    ): ByteArray? {
        if (idm.size != 8 || blockCount < 1) return null
        val command = ByteArray(14 + blockCount * 2)
        command[0] = command.size.toByte() // LEN includes itself
        command[1] = 0x06 // Read Without Encryption
        System.arraycopy(idm, 0, command, 2, 8)
        command[10] = 0x01 // one service
        command[11] = (serviceCode and 0xFF).toByte() // service code, little-endian
        command[12] = ((serviceCode shr 8) and 0xFF).toByte()
        command[13] = blockCount.toByte()
        for (i in 0 until blockCount) {
            // Two-byte block element: 0x80 means a plain block.
            command[14 + i * 2] = 0x80.toByte()
            command[15 + i * 2] = (startBlock + i).toByte()
        }
        val response = tech.transceive(command)
        if (response.size < 13 || (response[1].toInt() and 0xFF) != 0x07) return null
        val status1 = response[10].toInt() and 0xFF
        val status2 = response[11].toInt() and 0xFF
        if (status1 != 0x00 || status2 != 0x00) return null
        val returned = response[12].toInt() and 0xFF
        if (returned < 1 || response.size < 13 + returned * BLOCK_BYTES) return null
        return response.copyOfRange(13, 13 + returned * BLOCK_BYTES)
    }

    /** Read a block range in chunks no larger than MAX_BLOCKS_PER_READ. */
    private fun readBlockRange(
        tech: NfcF,
        idm: ByteArray,
        serviceCode: Int,
        blockCount: Int
    ): ByteArray? {
        val out = ByteArrayOutputStream()
        var start = 0
        while (start < blockCount) {
            val count = Math.min(MAX_BLOCKS_PER_READ, blockCount - start)
            val chunk = readWithoutEncryption(tech, idm, serviceCode, start, count) ?: break
            out.write(chunk)
            start += count
        }
        return if (out.size() > 0) out.toByteArray() else null
    }

    /**
     * History block layout, one 16-byte entry per transaction. Placeholder for
     * the DMTCL format; values are little-endian until verified:
     *   bytes 0-1  : transaction sequence on the card (monotonic)
     *   byte 2     : 0x00 ride, 0x01 top-up
     *   bytes 3-4  : entry station code
     *   bytes 5-6  : exit station code
     *   bytes 7-8  : fare in whole BDT
     *   bytes 9-10 : balance after the transaction in whole BDT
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
            // 5 bytes can overflow Int: parse as Long.
            val seconds = bytesToLong(raw, offset + 11, 5)
            if (txSeq > 0) {
                val trip = JSONObject()
                    .put("txSeq", txSeq)
                    .put("type", if (kind == 0x01) "topup" else "ride")
                    .put("amountBdt", amount)
                    .put("balanceAfterBdt", balance)
                    .put("timestamp", seconds * 1000L)
                if (kind != 0x01) {
                    // Send the known station id when possible; the JS bridge
                    // falls back to the raw FeliCa code for unknown stations.
                    val fromId = STATION_CODES[fromCode]
                    val toId = STATION_CODES[toCode]
                    if (fromId != null) trip.put("fromStationId", fromId) else trip.put("fromStationCode", fromCode)
                    if (toId != null) trip.put("toStationId", toId) else trip.put("toStationCode", toCode)
                }
                array.put(trip)
            }
            offset += BLOCK_BYTES
        }
        return array
    }

    /** Little-endian integer from up to 4 bytes. */
    private fun bytesToInt(bytes: ByteArray, offset: Int, length: Int): Int =
        bytesToLong(bytes, offset, length).toInt()

    /** Little-endian integer from up to 8 bytes (timestamps use 5). */
    private fun bytesToLong(bytes: ByteArray, offset: Int, length: Int): Long {
        var value = 0L
        for (i in length - 1 downTo 0) {
            val index = offset + i
            if (index < 0 || index >= bytes.size) continue
            value = (value shl 8) or (bytes[index].toLong() and 0xFF)
        }
        return value
    }
}
