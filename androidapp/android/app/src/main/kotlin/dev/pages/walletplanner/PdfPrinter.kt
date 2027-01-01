package dev.pages.walletplanner

import android.annotation.SuppressLint
import android.app.Activity
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.print.PdfPrint
import android.print.PrintAttributes
import android.webkit.WebView
import android.webkit.WebViewClient
import java.io.File

/**
 * Print report HTML to a real A4 PDF with the Android WebView print engine.
 *
 * The engine uses the same print CSS as a desktop browser: `@page` size,
 * page breaks and repeated table headers and footers. It writes the PDF
 * directly, so no system print dialog is shown.
 */
class PdfPrinter(private val activity: Activity) {
    private val main = Handler(Looper.getMainLooper())
    private var webView: WebView? = null
    private var outputFile: File? = null
    private var outputFd: ParcelFileDescriptor? = null
    private var callback: ((ByteArray?) -> Unit)? = null
    private var finished = false

    /** Render [html] off screen and return the PDF bytes, or null on failure. */
    fun render(html: String, onDone: (ByteArray?) -> Unit) {
        if (html.isBlank()) {
            onDone(null)
            return
        }
        main.post {
            if (webView != null) {
                onDone(null)
                return@post
            }
            start(html, onDone)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun start(html: String, onDone: (ByteArray?) -> Unit) {
        callback = onDone
        finished = false
        val view = WebView(activity)
        webView = view
        view.setBackgroundColor(0xFFFFFFFF.toInt())
        view.settings.javaScriptEnabled = false
        view.settings.loadsImagesAutomatically = true
        // Report HTML is self-contained; block network loads while printing.
        view.settings.blockNetworkLoads = true
        main.postDelayed({ if (!finished) finish(null) }, RENDER_TIMEOUT_MS)
        view.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView, url: String?) {
                main.postDelayed({
                    if (!finished && webView === view) printPage(view)
                }, PAGE_SETTLE_MS)
            }
        }
        view.loadDataWithBaseURL(
            "https://walletplanner.pages.dev/",
            html,
            "text/html",
            "utf-8",
            null,
        )
    }

    private fun printPage(view: WebView) {
        if (finished || webView !== view) return
        try {
            val file = File.createTempFile("walletplanner-report-", ".pdf", activity.cacheDir)
            outputFile = file
            val descriptor = ParcelFileDescriptor.open(
                file,
                ParcelFileDescriptor.MODE_READ_WRITE or ParcelFileDescriptor.MODE_TRUNCATE,
            )
            outputFd = descriptor
            val attributes = PrintAttributes.Builder()
                .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                .setColorMode(PrintAttributes.COLOR_MODE_COLOR)
                .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                .setResolution(PrintAttributes.Resolution("walletplanner", "WalletPlanner", 300, 300))
                .build()
            val adapter = view.createPrintDocumentAdapter("WalletPlanner report")
            PdfPrint.write(adapter, attributes, descriptor) { error ->
                main.post {
                    val bytes = if (error == null) {
                        runCatching {
                            descriptor.close()
                            outputFd = null
                            if (file.length() > 0) file.readBytes() else null
                        }.getOrNull()
                    } else {
                        null
                    }
                    finish(bytes)
                }
            }
        } catch (_: Throwable) {
            finish(null)
        }
    }

    private fun finish(bytes: ByteArray?) {
        if (finished) return
        finished = true
        val done = callback
        callback = null
        try {
            outputFd?.close()
        } catch (_: Throwable) {
        }
        outputFd = null
        try {
            outputFile?.delete()
        } catch (_: Throwable) {
        }
        outputFile = null
        val view = webView
        webView = null
        try {
            view?.destroy()
        } catch (_: Throwable) {
        }
        done?.invoke(bytes)
    }

    /** Cancel a pending render and free the off-screen WebView. */
    fun destroy() {
        main.post {
            callback = null
            finish(null)
        }
    }

    private companion object {
        const val RENDER_TIMEOUT_MS = 25_000L
        const val PAGE_SETTLE_MS = 120L
    }
}
