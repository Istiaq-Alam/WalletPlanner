package dev.pages.walletplanner

import android.app.Activity
import android.app.DownloadManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.Settings
import androidx.core.content.FileProvider
import java.io.File

/** Downloads a GitHub release APK and opens the Android install prompt. */
class UpdateManager(private val activity: Activity) {
    private var downloadId: Long = -1L
    private var receiver: BroadcastReceiver? = null

    private fun clearReceiver() {
        receiver?.let {
            try {
                activity.unregisterReceiver(it)
            } catch (_: IllegalArgumentException) {
                // Already unregistered.
            }
        }
        receiver = null
    }

    fun downloadAndInstall(url: String): Map<String, Any?> {
        val uri = try {
            Uri.parse(url)
        } catch (_: Exception) {
            null
        }
        if (uri == null ||
            uri.scheme?.lowercase() != "https" ||
            uri.host?.lowercase() != "github.com"
        ) {
            return mapOf("error" to "invalid_url")
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !activity.packageManager.canRequestPackageInstalls()
        ) {
            try {
                val settings = Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:${activity.packageName}"),
                )
                settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                activity.startActivity(settings)
            } catch (_: Exception) {
                // The web app shows the permission message.
            }
            return mapOf("error" to "permission")
        }

        val dir = activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
            ?: activity.cacheDir
        if (!dir.exists()) dir.mkdirs()
        val apkFile = File(dir, "walletplanner-update.apk")
        if (apkFile.exists()) apkFile.delete()

        clearReceiver()
        val manager = activity.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
        val request = DownloadManager.Request(uri)
            .setTitle("WalletPlanner update")
            .setDescription("Downloading the latest WalletPlanner build")
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            .setDestinationInExternalFilesDir(
                activity,
                Environment.DIRECTORY_DOWNLOADS,
                apkFile.name,
            )
            .setMimeType("application/vnd.android.package-archive")
        downloadId = manager.enqueue(request)

        val listener = object : BroadcastReceiver() {
            override fun onReceive(context: Context?, intent: Intent?) {
                if (intent?.action != DownloadManager.ACTION_DOWNLOAD_COMPLETE) return
                val id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L)
                if (id != downloadId) return
                clearReceiver()
                val cursor = manager.query(DownloadManager.Query().setFilterById(id))
                if (cursor != null) {
                    cursor.use { row ->
                        if (row.moveToFirst()) {
                            val statusIndex = row.getColumnIndex(DownloadManager.COLUMN_STATUS)
                            if (statusIndex >= 0 &&
                                row.getInt(statusIndex) == DownloadManager.STATUS_SUCCESSFUL
                            ) {
                                installApk(apkFile)
                            }
                        }
                    }
                }
            }
        }
        receiver = listener
        val filter = IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            activity.registerReceiver(listener, filter, Context.RECEIVER_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            activity.registerReceiver(listener, filter)
        }
        return mapOf("ok" to true, "downloadId" to downloadId)
    }

    private fun installApk(file: File) {
        if (!file.exists()) return
        try {
            val apkUri = FileProvider.getUriForFile(
                activity,
                "${activity.packageName}.fileprovider",
                file,
            )
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(apkUri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            activity.startActivity(intent)
        } catch (_: Exception) {
            // The user can still open the downloaded file from Downloads.
        }
    }

    fun destroy() {
        clearReceiver()
    }
}
