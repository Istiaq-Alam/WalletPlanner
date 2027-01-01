package android.print

import android.os.CancellationSignal
import android.os.ParcelFileDescriptor

/**
 * Write a [PrintDocumentAdapter] to a PDF file descriptor without the system
 * print dialog.
 *
 * `LayoutResultCallback` and `WriteResultCallback` have package-private
 * constructors in the Android SDK, so this helper lives in the `android.print`
 * package.
 */
object PdfPrint {
    fun write(
        adapter: PrintDocumentAdapter,
        attributes: PrintAttributes,
        output: ParcelFileDescriptor,
        onDone: (CharSequence?) -> Unit,
    ) {
        val signal = CancellationSignal()
        adapter.onStart()
        adapter.onLayout(
            null,
            attributes,
            signal,
            object : PrintDocumentAdapter.LayoutResultCallback() {
                override fun onLayoutFinished(info: PrintDocumentInfo?, changed: Boolean) {
                    if (info == null) {
                        adapter.onFinish()
                        onDone("layout_failed")
                        return
                    }
                    try {
                        adapter.onWrite(
                            arrayOf(PageRange.ALL_PAGES),
                            output,
                            signal,
                            object : PrintDocumentAdapter.WriteResultCallback() {
                                override fun onWriteFinished(pages: Array<out PageRange>?) {
                                    adapter.onFinish()
                                    onDone(null)
                                }

                                override fun onWriteFailed(error: CharSequence?) {
                                    adapter.onFinish()
                                    onDone(error ?: "write_failed")
                                }

                                override fun onWriteCancelled() {
                                    adapter.onFinish()
                                    onDone("cancelled")
                                }
                            },
                        )
                    } catch (error: Throwable) {
                        adapter.onFinish()
                        onDone(error.message ?: "write_failed")
                    }
                }

                override fun onLayoutFailed(error: CharSequence?) {
                    adapter.onFinish()
                    onDone(error ?: "layout_failed")
                }

                override fun onLayoutCancelled() {
                    adapter.onFinish()
                    onDone("cancelled")
                }
            },
            null,
        )
    }
}
