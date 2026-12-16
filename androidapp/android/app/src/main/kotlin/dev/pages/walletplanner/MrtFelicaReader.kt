package dev.pages.walletplanner

import android.app.Activity
import android.content.Intent
import android.nfc.NfcAdapter
import android.nfc.Tag
import android.nfc.TagLostException
import android.nfc.tech.NfcF
import android.os.Bundle
import android.provider.Settings
import io.flutter.plugin.common.MethodChannel
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.Calendar
import java.util.TimeZone
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.min

/**
 * Native Sony FeliCa (NfcF) reader for Dhaka MRT Pass / Rapid Pass cards.
 *
 * Android reader mode activates the card and gives its IDm in tag.id. Service
 * 0x220F holds the latest 20 history blocks (Block 0 = newest tap, 16 bytes
 * each). Reading does not write to the card; it only sends Read Without
 * Encryption (0x06).
 */
class MrtFelicaReader(
    private val activity: Activity,
    private val channel: MethodChannel,
) {
    companion object {
        private const val BLOCK_BYTES = 16
        private const val HISTORY_BLOCKS = 20
        private const val SERVICE_HISTORY = 0x220F
        private const val BLOCKS_PER_READ = 10
        private const val READ_RETRIES = 3
        private const val MIN_VALID_MS = 1577836800000L // 2020-01-01T00:00:00Z

        /** Station order matches MRT_STATIONS in public/js/mrt-fare.js. */
        private val STATION_IDS = listOf(
            "uttara_north", "uttara_center", "uttara_south", "pallabi",
            "mirpur_11", "mirpur_10", "kazipara", "shewrapara",
            "agargaon", "bijoy_sarani", "farmgate", "karwan_bazar",
            "shahbagh", "dhaka_university", "secretariat", "motijheel"
        )

        /** FeliCa station code -> station id. */
        private fun stationId(code: Int): String? = when (code) {
            90 -> "uttara_north"
            85 -> "uttara_center"
            80 -> "uttara_south"
            75 -> "pallabi"
            70 -> "mirpur_11"
            65 -> "mirpur_10"
            60 -> "kazipara"
            55 -> "shewrapara"
            50 -> "agargaon"
            45 -> "bijoy_sarani"
            40 -> "farmgate"
            35 -> "karwan_bazar"
            30 -> "shahbagh"
            25 -> "dhaka_university"
            20 -> "secretariat"
            10 -> "motijheel"
            else -> null
        }
    }

    private class PendingScan {
        val latch = CountDownLatch(1)
        @Volatile var result: String? = null
    }

    private class Tap(
        val blockIndex: Int,
        val packed: Int,
        val balance: Int,
        val from: Int,
        val to: Int,
        val timestamp: Long,
    ) {
        /** Stable key for this tap, independent of its position in the history. */
        val uid: String = "%06X-%d-%d-%d".format(packed, balance, from, to)
    }

    private class HistoryResult(
        val balanceBdt: Int?,
        val trips: JSONArray,
        val inTransit: JSONObject?,
    )

    private val adapter: NfcAdapter? = NfcAdapter.getDefaultAdapter(activity)
    private val lock = Any()
    private val reading = AtomicBoolean(false)
    private val asyncLock = Any()

    @Volatile private var pendingScan: PendingScan? = null
    @Volatile private var passiveEnabled = false
    @Volatile private var resumed = false
    private var readerModeOn = false

    private val readerCallback = NfcAdapter.ReaderCallback { tag ->
        val scan = synchronized(lock) { pendingScan }
        if (scan == null && !passiveEnabled) return@ReaderCallback
        if (!reading.compareAndSet(false, true)) return@ReaderCallback
        try {
            val json = try {
                readCard(tag).toString()
            } catch (_: TagLostException) {
                errorJson("removed")
            } catch (e: Exception) {
                errorJson("read_failed", e.message)
            }
            if (scan != null) {
                synchronized(asyncLock) {
                    if (scan.result == null) {
                        scan.result = json
                        scan.latch.countDown()
                    }
                }
            } else if (passiveEnabled) {
                val parsed = try {
                    JSONObject(json)
                } catch (_: Exception) {
                    null
                }
                if (parsed != null && parsed.has("idm")) {
                    activity.runOnUiThread {
                        try {
                            channel.invokeMethod("cardScanned", json)
                        } catch (_: Exception) {
                            // Flutter engine is gone.
                        }
                    }
                }
            }
        } finally {
            reading.set(false)
        }
    }

    fun onResume() {
        resumed = true
        updateReaderMode()
    }

    fun onPause() {
        resumed = false
        updateReaderMode()
    }

    /** Current NFC hardware state for the JS bridge. */
    fun status(): Map<String, Any> {
        val nfc = adapter
        return mapOf(
            "supported" to (nfc != null),
            "enabled" to (nfc?.isEnabled == true),
            "platform" to "android_felica",
        )
    }

    /**
     * Start one scan and report the JSON result once on a worker thread.
     * Returns immediately so the Flutter UI thread stays free.
     */
    fun scanCard(timeoutMs: Long, onResult: (String) -> Unit) {
        val nfc = adapter
        if (nfc == null) {
            onResult(errorJson("unsupported"))
            return
        }
        if (!nfc.isEnabled) {
            onResult(errorJson("disabled"))
            return
        }
        cancelPending()
        val scan = PendingScan()
        synchronized(lock) { pendingScan = scan }
        updateReaderMode()
        Thread {
            val result = try {
                val answered = scan.latch.await(timeoutMs, TimeUnit.MILLISECONDS)
                if (!answered) errorJson("timeout") else (scan.result ?: errorJson("read_failed"))
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
                errorJson("cancelled")
            } finally {
                synchronized(lock) {
                    if (pendingScan === scan) pendingScan = null
                }
                updateReaderMode()
            }
            onResult(result)
        }.start()
    }

    fun cancelScan() {
        cancelPending()
        updateReaderMode()
    }

    fun setPassiveScan(enabled: Boolean) {
        passiveEnabled = enabled
        updateReaderMode()
    }

    fun openNfcSettings() {
        val intent = Intent(Settings.ACTION_NFC_SETTINGS)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            activity.startActivity(intent)
        } catch (_: Exception) {
            try {
                activity.startActivity(
                    Intent(Settings.ACTION_WIRELESS_SETTINGS)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                )
            } catch (_: Exception) {
                // Device has no settings screen for NFC.
            }
        }
    }

    private fun cancelPending() {
        val scan = synchronized(lock) {
            val current = pendingScan
            pendingScan = null
            current
        }
        if (scan != null) {
            synchronized(asyncLock) {
                if (scan.result == null) {
                    scan.result = errorJson("cancelled")
                    scan.latch.countDown()
                }
            }
        }
    }

    private fun updateReaderMode() {
        val nfc = adapter ?: return
        activity.runOnUiThread {
            val hasActiveScan = synchronized(lock) { pendingScan != null }
            val shouldEnable = resumed && (hasActiveScan || passiveEnabled)
            if (shouldEnable && !readerModeOn) {
                try {
                    val flags = NfcAdapter.FLAG_READER_NFC_F or
                        NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK or
                        NfcAdapter.FLAG_READER_NO_PLATFORM_SOUNDS
                    val options = Bundle().apply {
                        putInt(NfcAdapter.EXTRA_READER_PRESENCE_CHECK_DELAY, 250)
                    }
                    nfc.enableReaderMode(activity, readerCallback, flags, options)
                    readerModeOn = true
                } catch (_: Exception) {
                    readerModeOn = false
                }
            } else if (!shouldEnable && readerModeOn) {
                try {
                    nfc.disableReaderMode(activity)
                } catch (_: Exception) {
                    // Activity is already going away.
                }
                readerModeOn = false
            }
        }
    }

    private fun errorJson(code: String, message: String? = null): String {
        val json = JSONObject().put("error", code)
        if (!message.isNullOrEmpty()) json.put("message", message)
        return json.toString()
    }

    /** Read all history blocks of the FeliCa card and map them to JSON. */
    private fun readCard(tag: Tag): JSONObject {
        val nfcF = NfcF.get(tag) ?: throw IllegalStateException("Not a FeliCa tag")
        return nfcF.use { tech ->
            tech.connect()
            val idm = tech.tag.id
            val blocks = readAllBlocks(tech, idm)
            val parsed = parseHistory(blocks)
                ?: throw IOException("No readable trip data on the card")
            JSONObject()
                .put("idm", idm.joinToString("") { "%02X".format(it.toInt() and 0xFF) })
                .put("serial", "")
                .put("balanceBdt", parsed.balanceBdt ?: JSONObject.NULL)
                .put("trips", parsed.trips)
                .put("inTransit", parsed.inTransit ?: JSONObject.NULL)
        }
    }

    /** Read blocks 0..19; falls back to one block at a time when a batch fails. */
    private fun readAllBlocks(tech: NfcF, idm: ByteArray): List<ByteArray?> {
        val blocks = arrayOfNulls<ByteArray>(HISTORY_BLOCKS)
        var start = 0
        var any = false
        while (start < HISTORY_BLOCKS) {
            val want = min(BLOCKS_PER_READ, HISTORY_BLOCKS - start)
            val batch = readChunk(tech, idm, start, want)
            if (batch != null && batch.size >= want * BLOCK_BYTES) {
                for (i in 0 until want) {
                    blocks[start + i] = batch.copyOfRange(i * BLOCK_BYTES, (i + 1) * BLOCK_BYTES)
                }
                any = true
            } else {
                for (i in 0 until want) {
                    for (attempt in 0 until READ_RETRIES) {
                        val one = readChunk(tech, idm, start + i, 1)
                        if (one != null && one.size >= BLOCK_BYTES) {
                            blocks[start + i] = one.copyOfRange(0, BLOCK_BYTES)
                            any = true
                            break
                        }
                        try {
                            Thread.sleep(5)
                        } catch (_: InterruptedException) {
                            Thread.currentThread().interrupt()
                            break
                        }
                    }
                }
            }
            start += want
        }
        if (!any) throw IOException("Card did not return history blocks")
        return blocks.toList()
    }

    /**
     * Read Without Encryption (command 0x06). Frame: LEN, 0x06, IDm (8),
     * number of services (1), service code (little-endian, 2), block count,
     * then (0x80, block number) per block. Response: LEN, 0x07, IDm (8),
     * status flag 1, status flag 2, block count, then 16 bytes per block.
     */
    private fun readChunk(tech: NfcF, idm: ByteArray, startBlock: Int, blockCount: Int): ByteArray? {
        if (idm.size != 8 || blockCount < 1) return null
        val command = ByteArray(14 + blockCount * 2)
        command[0] = command.size.toByte()
        command[1] = 0x06
        System.arraycopy(idm, 0, command, 2, 8)
        command[10] = 0x01
        command[11] = (SERVICE_HISTORY and 0xFF).toByte()
        command[12] = ((SERVICE_HISTORY shr 8) and 0xFF).toByte()
        command[13] = blockCount.toByte()
        for (i in 0 until blockCount) {
            command[14 + i * 2] = 0x80.toByte()
            command[15 + i * 2] = (startBlock + i).toByte()
        }
        return try {
            val response = tech.transceive(command)
            if (response.size < 13 || (response[1].toInt() and 0xFF) != 0x07) return null
            val status1 = response[10].toInt() and 0xFF
            val status2 = response[11].toInt() and 0xFF
            if (status1 != 0x00 || status2 != 0x00) return null
            val returned = response[12].toInt() and 0xFF
            if (returned < 1 || response.size < 13 + returned * BLOCK_BYTES) return null
            response.copyOfRange(13, 13 + returned * BLOCK_BYTES)
        } catch (e: TagLostException) {
            throw e
        } catch (_: IOException) {
            null
        }
    }

    /** Parse the raw blocks (index 0 = newest tap). */
    private fun parseHistory(blocks: List<ByteArray?>): HistoryResult? {
        val taps = ArrayList<Tap>()
        blocks.forEachIndexed { index, block ->
            if (block != null) tapFromBlock(block, index)?.let { taps.add(it) }
        }
        if (taps.isEmpty()) return null

        val trips = JSONArray()
        for (i in taps.indices) {
            val tap = taps[i]
            val older = taps.getOrNull(i + 1)
            val delta = if (older != null) tap.balance - older.balance else 0
            val isBalanceUpdate = tap.from == 0 && tap.to == 0
            val topup = delta > 0 || (isBalanceUpdate && delta >= 0)
            val midJourney = !topup && tap.to == 0 && tap.from != 0
            val trip = JSONObject()
                .put("txSeq", HISTORY_BLOCKS - tap.blockIndex)
                .put("uid", tap.uid)
                .put("type", if (topup) "topup" else "ride")
                .put("amountBdt", Math.abs(delta))
                .put("balanceAfterBdt", tap.balance)
                .put("timestamp", tap.timestamp)
                .put("midJourney", midJourney)
            if (!topup) {
                stationId(tap.from)?.let { trip.put("fromStationId", it) }
                    ?: run { if (tap.from != 0) trip.put("fromStationCode", tap.from) }
                if (!midJourney) {
                    stationId(tap.to)?.let { trip.put("toStationId", it) }
                        ?: run { if (tap.to != 0) trip.put("toStationCode", tap.to) }
                }
            }
            trips.put(trip)
        }

        val latest = taps[0]
        val older = taps.getOrNull(1)
        val latestDelta = if (older != null) latest.balance - older.balance else 0
        val latestIsBalanceUpdate = latest.from == 0 && latest.to == 0
        val latestTopup = latestDelta > 0 || (latestIsBalanceUpdate && latestDelta >= 0)
        val latestMidJourney = !latestTopup && latest.to == 0 && latest.from != 0
        val inTransit = if (latestMidJourney) {
            val state = JSONObject().put("txSeq", HISTORY_BLOCKS - latest.blockIndex)
            stationId(latest.from)?.let { state.put("fromStationId", it) }
                ?: state.put("fromStationCode", latest.from)
            state
        } else null
        return HistoryResult(latest.balance, trips, inTransit)
    }

    /** Decode one 16-byte block, or null when it is empty or not a valid date. */
    private fun tapFromBlock(block: ByteArray, index: Int): Tap? {
        var allZero = true
        var allFF = true
        for (byte in block) {
            val value = byte.toInt() and 0xFF
            if (value != 0x00) allZero = false
            if (value != 0xFF) allFF = false
        }
        if (allZero || allFF) return null

        val packed = ((block[4].toInt() and 0xFF) shl 16) or
            ((block[5].toInt() and 0xFF) shl 8) or
            (block[6].toInt() and 0xFF)
        val timestamp = decodeTimestamp(packed) ?: return null
        if (timestamp < MIN_VALID_MS) return null
        return Tap(
            blockIndex = index,
            packed = packed,
            balance = leInt(block, 11, 3),
            from = block[8].toInt() and 0xFF,
            to = block[10].toInt() and 0xFF,
            timestamp = timestamp,
        )
    }

    /** Packed date/time: hour bits 3-7, day 8-12, month 13-16, year 17-21. */
    private fun decodeTimestamp(packed: Int): Long? {
        val hour = (packed ushr 3) and 0x1F
        val day = (packed ushr 8) and 0x1F
        val month = (packed ushr 13) and 0x0F
        val year5 = (packed ushr 17) and 0x1F
        val zone = TimeZone.getTimeZone("Asia/Dhaka")
        val now = Calendar.getInstance(zone)
        val century = now.get(Calendar.YEAR) - (now.get(Calendar.YEAR) % 100)
        val year = century + year5
        if (year < 2020 || year > 2099 || month !in 1..12 || day !in 1..31) return null
        val calendar = Calendar.getInstance(zone)
        calendar.clear()
        calendar.set(year, month - 1, day, hour % 24, 0, 0)
        return calendar.timeInMillis
    }

    /** Little-endian integer from up to 4 bytes. */
    private fun leInt(bytes: ByteArray, offset: Int, length: Int): Int {
        var value = 0
        for (i in length - 1 downTo 0) {
            val index = offset + i
            if (index < 0 || index >= bytes.size) continue
            value = (value shl 8) or (bytes[index].toInt() and 0xFF)
        }
        return value
    }
}
