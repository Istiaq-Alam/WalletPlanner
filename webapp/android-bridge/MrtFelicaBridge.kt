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
 * DTCA Rapid Pass and DMTCL MRT Pass cards are Sony FeliCa (NfcF). The bridge
 * sends Polling (system code 0x8008, then wildcard 0xFFFF) and Read Without
 * Encryption on service 0x220F (transaction history). Block 0 is the newest
 * tap and carries the live balance.
 */
class MrtFelicaBridge(private val activity: Activity) {

    companion object {
        private const val TIMEOUT_MS = 15_000L
        private const val BLOCK_BYTES = 16

        /** Some cards accept at most 4 blocks per Read Without Encryption. */
        private const val MAX_BLOCKS_PER_READ = 4

        /**
         * Poll the DTCA/DMTCL transit system code 0x8008 first, then the FeliCa
         * wildcard 0xFFFF, so both Rapid Pass and MRT Pass answer.
         */
        private val SYSTEM_CODES = intArrayOf(0x8008, 0xFFFF)

        /** FeliCa service 0x220F: transaction history (Block 0 = newest tap). */
        private const val SERVICE_HISTORY = 0x220F

        /** Cards keep 10-20 tap log blocks; empty slots have sequence 0. */
        private const val HISTORY_BLOCKS = 20

        /** Station codes 0x01..0x10 follow MRT_STATIONS order in public/js/mrt-fare.js. */
        private val STATION_IDS = listOf(
            "uttara_north", "uttara_center", "uttara_south", "pallabi",
            "mirpur_11", "mirpur_10", "kazipara", "shewrapara",
            "agargaon", "bijoy_sarani", "farmgate", "karwan_bazar",
            "shahbagh", "dhaka_university", "secretariat", "motijheel"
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

    /** Poll the card, read the history blocks, and map them to JSON. */
    private fun readCard(tag: Tag): JSONObject {
        val nfcF = NfcF.get(tag) ?: throw IllegalStateException("Not a FeliCa tag")
        return nfcF.use { tech ->
            tech.connect()
            val idm = pollAny(tech)
            val history = readBlockRange(tech, idm, SERVICE_HISTORY, HISTORY_BLOCKS)
            val parsed = history?.let { parseHistory(it) }
            JSONObject()
                .put("idm", idm.joinToString("") { "%02X".format(it.toInt() and 0xFF) })
                // FeliCa has no printed serial number on the card.
                .put("serial", "")
                // Block 0 holds the live balance; null means "not known".
                .put("balanceBdt", parsed?.balanceBdt ?: JSONObject.NULL)
                .put("trips", parsed?.trips ?: JSONArray())
                .put("inTransit", parsed?.inTransit ?: JSONObject.NULL)
        }
    }

    /** True while the newest tap is a gate entry with no exit yet. */
    private fun isMidJourney(entryCode: Int, exitCode: Int, delta: Int): Boolean =
        delta <= 0 && exitCode == 0 && entryCode != 0

    /** Try each system code until the card answers Polling. */
    private fun pollAny(tech: NfcF): ByteArray {
        var last: Exception? = null
        for (code in SYSTEM_CODES) {
            try {
                return poll(tech, code)
            } catch (e: TagLostException) {
                throw e
            } catch (e: Exception) {
                last = e
            }
        }
        throw last ?: IllegalStateException("Card did not answer polling")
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

    /** Decoded card state: live balance, tap rows, and an open journey. */
    private class HistoryResult(
        val balanceBdt: Int?,
        val trips: JSONArray,
        val inTransit: JSONObject?
    )

    /**
     * History block layout (one 16-byte block per tap, Block 0 = newest):
     *   bytes 0-1   : terminal / event type (gate entry, gate exit, bus, AVM)
     *   bytes 2-3   : transaction subtype
     *   bytes 4-5   : packed date (year since 2000, month, day)
     *   byte 6      : entry station code (0x01 = Uttara North .. 0x10 = Motijheel)
     *   byte 7      : exit station code (0x00 while the rider is mid-journey)
     *   bytes 10-12 : balance after the tap, 3 bytes little-endian Taka
     *   bytes 13-15 : execution sequence counter, 3 bytes little-endian
     *
     * The card stores a running balance only, so the fare or top-up amount is
     * the balance difference against the older block (Block n+1).
     */
    private fun parseHistory(raw: ByteArray): HistoryResult {
        val taps = ArrayList<JSONObject>()
        val balances = ArrayList<Int>()
        var offset = 0
        while (offset + BLOCK_BYTES <= raw.size) {
            val txSeq = bytesToLong(raw, offset + 13, 3)
            if (txSeq > 0) {
                val tap = JSONObject()
                    .put("txSeq", txSeq)
                    .put("entry", raw[offset + 6].toInt() and 0xFF)
                    .put("exit", raw[offset + 7].toInt() and 0xFF)
                    .put("balance", bytesToInt(raw, offset + 10, 3))
                    .put("dateHi", raw[offset + 4].toInt() and 0xFF)
                    .put("dateLo", raw[offset + 5].toInt() and 0xFF)
                taps.add(tap)
                balances.add(bytesToInt(raw, offset + 10, 3))
            }
            offset += BLOCK_BYTES
        }
        if (taps.isEmpty()) return HistoryResult(null, JSONArray(), null)

        val array = JSONArray()
        for (i in taps.indices) {
            val tap = taps[i]
            val entry = tap.getInt("entry")
            val exit = tap.getInt("exit")
            // Block i+1 is the older tap before this one.
            val delta = if (i + 1 < taps.size) balances[i] - balances[i + 1] else 0
            val topup = delta > 0
            val midJourney = isMidJourney(entry, exit, delta)
            val trip = JSONObject()
                .put("txSeq", tap.getLong("txSeq"))
                .put("type", if (topup) "topup" else "ride")
                .put("amountBdt", Math.abs(delta))
                .put("balanceAfterBdt", balances[i])
                .put("timestamp", decodeTimestamp(tap.getInt("dateHi"), tap.getInt("dateLo"), i))
                .put("midJourney", midJourney)
            if (!topup) {
                val fromCode = normalizeStationCode(entry)
                val toCode = normalizeStationCode(exit)
                if (fromCode != null) {
                    val fromId = STATION_IDS.getOrNull(fromCode - 1)
                    if (fromId != null) trip.put("fromStationId", fromId) else trip.put("fromStationCode", fromCode)
                }
                // A mid-journey entry has no exit station yet.
                if (!midJourney && toCode != null) {
                    val toId = STATION_IDS.getOrNull(toCode - 1)
                    if (toId != null) trip.put("toStationId", toId) else trip.put("toStationCode", toCode)
                }
            }
            array.put(trip)
        }

        val latestDelta = if (taps.size > 1) balances[0] - balances[1] else 0
        val latestEntry = taps[0].getInt("entry")
        val latestExit = taps[0].getInt("exit")
        val inTransit = if (isMidJourney(latestEntry, latestExit, latestDelta)) {
            val code = normalizeStationCode(latestEntry)
            val state = JSONObject().put("txSeq", taps[0].getLong("txSeq"))
            val fromId = STATION_IDS.getOrNull((code ?: 0) - 1)
            if (fromId != null) state.put("fromStationId", fromId)
            if (code != null) state.put("fromStationCode", code)
            state
        } else null
        return HistoryResult(balances[0], array, inTransit)
    }

    /** Accept single-byte station codes 0x01..0x10 and legacy 0x1001..0x1010. */
    private fun normalizeStationCode(raw: Int): Int? = when {
        raw in 1..16 -> raw
        raw in 0x1001..0x1010 -> raw - 0x1000
        else -> null
    }

    /**
     * Bytes 4-5 pack the tap date as a big-endian 16-bit field: 7 bits of
     * year since 2000, 4 bits month, 5 bits day. The time of day is not in
     * the field, so the tap time is midnight; unknown dates fall back to now.
     */
    private fun decodeTimestamp(hi: Int, lo: Int, order: Int): Long {
        val packed = (hi shl 8) or lo
        val year = 2000 + ((packed ushr 9) and 0x7F)
        val month = (packed ushr 5) and 0x0F
        val day = packed and 0x1F
        if (month in 1..12 && day in 1..31) {
            val calendar = java.util.Calendar.getInstance()
            calendar.clear()
            calendar.set(year, month - 1, day)
            return calendar.timeInMillis
        }
        return System.currentTimeMillis() - order * 60_000L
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
