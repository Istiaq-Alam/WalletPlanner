package dev.pages.walletplanner

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    companion object {
        private const val CHANNEL = "dev.pages.walletplanner/nfc"
        private const val UPDATE_CHANNEL = "dev.pages.walletplanner/update"
        private const val NOTIFY_CHANNEL = "dev.pages.walletplanner/notify"
        private const val CLIPBOARD_CHANNEL = "dev.pages.walletplanner/clipboard"
        private const val PDF_CHANNEL = "dev.pages.walletplanner/pdf"
        private const val NOTIFY_CHANNEL_ID = "walletplanner_chat"
    }

    private lateinit var reader: MrtFelicaReader
    private lateinit var updater: UpdateManager
    private lateinit var pdfPrinter: PdfPrinter
    private var notifyChannel: MethodChannel? = null
    private var pendingNotificationUrl: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        ensureNotificationChannel()
        consumeNotificationIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        consumeNotificationIntent(intent)
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (manager.getNotificationChannel(NOTIFY_CHANNEL_ID) != null) return
        val channel = NotificationChannel(
            NOTIFY_CHANNEL_ID,
            "Chat messages",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = "WalletTrip chat messages and reminders"
        }
        manager.createNotificationChannel(channel)
    }

    private fun consumeNotificationIntent(intent: Intent?) {
        val url = intent?.getStringExtra("wp_url")?.trim().orEmpty()
        if (url.isEmpty()) return
        intent?.removeExtra("wp_url")
        val channel = notifyChannel
        if (channel != null) {
            channel.invokeMethod("onNotificationTap", url)
        } else {
            pendingNotificationUrl = url
        }
    }

    private fun showSystemNotification(title: String, body: String, url: String) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return
        ensureNotificationChannel()
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val launch = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            if (url.isNotEmpty()) putExtra("wp_url", url)
        }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or
            (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
        val pending = PendingIntent.getActivity(this, System.currentTimeMillis().toInt(), launch, flags)
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, NOTIFY_CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        val notification = builder
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setContentIntent(pending)
            .apply {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
                    @Suppress("DEPRECATION")
                    setPriority(Notification.PRIORITY_HIGH)
                }
            }
            .build()
        manager.notify((System.currentTimeMillis() % 100000).toInt(), notification)
    }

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

        updater = UpdateManager(this)
        val updateChannel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, UPDATE_CHANNEL)
        updateChannel.setMethodCallHandler { call, result ->
            when (call.method) {
                "downloadAndInstall" -> {
                    val url = call.argument<String>("url") ?: ""
                    result.success(updater.downloadAndInstall(url))
                }
                else -> result.notImplemented()
            }
        }

        val clipboardChannel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, CLIPBOARD_CHANNEL)
        clipboardChannel.setMethodCallHandler { call, result ->
            when (call.method) {
                "checkClipMeta" -> result.success(ClipboardHelper.meta(this))
                "readClipText" -> result.success(ClipboardHelper.readText(this))
                "clearClipboard" -> result.success(ClipboardHelper.clear(this))
                // Android uses no iOS pill; return true so JS can call safely.
                "showPastePill", "hidePastePill" -> result.success(true)
                else -> result.notImplemented()
            }
        }

        pdfPrinter = PdfPrinter(this)
        val pdfChannel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, PDF_CHANNEL)
        pdfChannel.setMethodCallHandler { call, result ->
            when (call.method) {
                "renderPdf" -> {
                    val html = call.argument<String>("html") ?: ""
                    pdfPrinter.render(html) { bytes -> result.success(bytes) }
                }
                else -> result.notImplemented()
            }
        }

        val localNotify = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, NOTIFY_CHANNEL)
        notifyChannel = localNotify
        localNotify.setMethodCallHandler { call, result ->
            when (call.method) {
                "show" -> {
                    val title = call.argument<String>("title") ?: ""
                    val body = call.argument<String>("body") ?: ""
                    val url = call.argument<String>("url") ?: ""
                    showSystemNotification(title, body, url)
                    result.success(true)
                }
                else -> result.notImplemented()
            }
        }
        val pending = pendingNotificationUrl
        if (!pending.isNullOrEmpty()) {
            pendingNotificationUrl = null
            localNotify.invokeMethod("onNotificationTap", pending)
        }
    }

    override fun onDestroy() {
        if (::updater.isInitialized) updater.destroy()
        if (::pdfPrinter.isInitialized) pdfPrinter.destroy()
        super.onDestroy()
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
