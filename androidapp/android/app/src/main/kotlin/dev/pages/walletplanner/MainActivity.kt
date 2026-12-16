package dev.pages.walletplanner

import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    companion object {
        private const val CHANNEL = "dev.pages.walletplanner/nfc"
    }

    private lateinit var reader: MrtFelicaReader

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val channel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, CHANNEL)
        reader = MrtFelicaReader(this, channel)
        channel.setMethodCallHandler { call, result ->
            when (call.method) {
                "getStatus" -> result.success(reader.status())
                "scanCard" -> {
                    val timeout = (call.argument<Number>("timeoutMs")?.toLong() ?: 15000L)
                        .coerceIn(1000L, 30000L)
                    reader.scanCard(timeout) { json ->
                        runOnUiThread { result.success(json) }
                    }
                }
                "cancelScan" -> {
                    reader.cancelScan()
                    result.success(null)
                }
                "openNfcSettings" -> {
                    reader.openNfcSettings()
                    result.success(null)
                }
                "setPassiveScan" -> {
                    reader.setPassiveScan(call.argument<Boolean>("enabled") ?: false)
                    result.success(null)
                }
                else -> result.notImplemented()
            }
        }
    }

    override fun onResume() {
        super.onResume()
        if (::reader.isInitialized) reader.onResume()
    }

    override fun onPause() {
        if (::reader.isInitialized) reader.onPause()
        super.onPause()
    }
}
