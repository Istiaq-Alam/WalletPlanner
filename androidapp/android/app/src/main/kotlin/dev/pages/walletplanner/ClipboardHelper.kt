package dev.pages.walletplanner

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.os.Build

/**
 * Minimal clipboard bridge for transaction SMS detection.
 *
 * It reads clipboard metadata first (no toast) and only reads text once per
 * foreground open when the page asks. Raw text is never logged or stored by
 * the native layer. No SMS permissions are used.
 */
object ClipboardHelper {
    private const val MAX_CLIP_CHARS = 1200

    private fun manager(context: Context): ClipboardManager? =
        context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager

    fun meta(context: Context): Map<String, Any> {
        val cm = manager(context)
        val desc = try { cm?.primaryClipDescription } catch (_: Throwable) { null }
        val hasPlainText = desc?.hasMimeType(ClipDescription.MIMETYPE_TEXT_PLAIN) == true ||
            desc?.hasMimeType(ClipDescription.MIMETYPE_TEXT_HTML) == true
        val isSensitive = when {
            desc == null -> false
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU ->
                desc.extras?.getBoolean(ClipDescription.EXTRA_IS_SENSITIVE, false) == true
            else ->
                desc.extras?.getBoolean("android.content.extra.IS_SENSITIVE", false) == true
        }
        val timestamp = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try { desc?.timestamp ?: 0L } catch (_: Throwable) { 0L }
        } else 0L
        // Metadata-only token: never includes clipboard text.
        val tokenSource = "$timestamp|${desc?.mimeTypeCount ?: 0}|${desc?.label ?: ""}"
        return mapOf(
            "supported" to true,
            "platform" to "android",
            "hasPlainText" to hasPlainText,
            "isSensitive" to isSensitive,
            "timestamp" to timestamp,
            "clipToken" to tokenSource.hashCode().toUInt().toString(16),
        )
    }

    fun readText(context: Context): Map<String, Any> {
        return try {
            val cm = manager(context)
            val clip = cm?.primaryClip
            if (clip == null || clip.itemCount == 0) {
                mapOf("ok" to false, "text" to "")
            } else {
                val text = clip.getItemAt(0).coerceToText(context)?.toString()
                    ?.take(MAX_CLIP_CHARS)
                    .orEmpty()
                mapOf("ok" to text.isNotEmpty(), "text" to text)
            }
        } catch (_: Throwable) {
            mapOf("ok" to false, "text" to "")
        }
    }

    fun clear(context: Context): Boolean {
        return try {
            val cm = manager(context) ?: return false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                cm.clearPrimaryClip()
            } else {
                cm.setPrimaryClip(ClipData.newPlainText("", ""))
            }
            true
        } catch (_: Throwable) {
            false
        }
    }
}
