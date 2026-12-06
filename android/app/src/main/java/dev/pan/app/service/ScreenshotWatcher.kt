package dev.pan.app.service

import android.Manifest
import android.content.ContentUris
import android.content.Context
import android.content.pm.PackageManager
import android.database.ContentObserver
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import androidx.core.content.ContextCompat
import dev.pan.app.network.PanServerClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.ByteArrayOutputStream

/**
 * Every new screenshot he takes goes to his hub (board 1262, the owner Dec 5): he takes one, then
 * says "what is that?", and ΠAN looks at the screenshot the way it answers about a photo. The hub
 * keeps it and decides what may leave (service/src/device-triggers.js).
 *
 * Only new ones: a screenshot added before the watcher started is never sent, so the backlog stays
 * on the phone. Only on the owner's own device (PanServerClient.ownersDevice), never in Don't
 * remember, and only with "Photos and videos" allowed in full (READ_MEDIA_IMAGES); with nothing or
 * "Select photos" allowed it sends nothing.
 */
class ScreenshotWatcher(
    private val context: Context,
    private val scope: CoroutineScope,
    private val serverClient: PanServerClient,
    private val log: (String) -> Unit,
) {
    private val startedAtSec = System.currentTimeMillis() / 1000
    private val seen = LinkedHashSet<Long>()
    private var pending: Job? = null
    private val lock = Mutex()
    private var observer: ContentObserver? = null

    fun start() {
        if (observer != null) return
        val o = object : ContentObserver(Handler(Looper.getMainLooper())) {
            override fun onChange(selfChange: Boolean, uri: Uri?) {
                // A screenshot is written in steps (pending, then done): one look after they settle.
                // Only the wait is cut short by the next change; a send under way finishes.
                pending?.cancel()
                pending = scope.launch(Dispatchers.IO) {
                    delay(ScreenshotPick.SETTLE_MS)
                    kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) {
                        lock.withLock { runCatching { sendNew() }.onFailure { log("screenshots: ${it.message}") } }
                    }
                }
            }
        }
        runCatching {
            context.contentResolver.registerContentObserver(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, true, o)
            observer = o
            log("screenshots: watching for new ones (${if (allowed(context)) "allowed" else "not allowed yet"})")
        }.onFailure { log("screenshots: could not watch: ${it.message}") }
    }

    fun stop() {
        observer?.let { runCatching { context.contentResolver.unregisterContentObserver(it) } }
        observer = null
        pending?.cancel()
    }

    private suspend fun sendNew() {
        if (!allowed(context)) return
        if (dev.pan.app.audio.ListenMode.forgetting()) return
        val nowSec = System.currentTimeMillis() / 1000
        val rows = mutableListOf<ScreenshotPick.Row>()
        val cols = arrayOf(MediaStore.Images.Media._ID, MediaStore.Images.Media.DATE_ADDED, MediaStore.Images.Media.RELATIVE_PATH)
        context.contentResolver.query(
            MediaStore.Images.Media.EXTERNAL_CONTENT_URI, cols,
            "${MediaStore.Images.Media.DATE_ADDED} >= ?", arrayOf((startedAtSec - 1).toString()),
            "${MediaStore.Images.Media.DATE_ADDED} DESC",
        )?.use { c ->
            while (c.moveToNext() && rows.size < 10) {
                rows += ScreenshotPick.Row(c.getLong(0), c.getLong(1), c.getString(2) ?: "")
            }
        }
        val fresh = ScreenshotPick.newOnes(rows, startedAtSec, nowSec, seen)
        if (fresh.isEmpty()) return
        if (!serverClient.ownersDevice()) return
        for (row in fresh.reversed()) {
            seen += row.id
            while (seen.size > 50) seen.remove(seen.first())
            val uri = ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, row.id)
            val jpeg = runCatching { shrink(uri) }.getOrNull() ?: continue
            val ok = serverClient.sendTrigger("screenshot", row.addedSec * 1000, jpeg)
            if (ok) last = jpeg
            log("screenshots: a new one sent to the hub (${jpeg.size / 1024} KB, ${if (ok) "kept" else "not taken"})")
        }
    }

    /** The screenshot as a JPEG at most MAX_SIDE pixels on its long side: enough to read its words. */
    private fun shrink(uri: Uri): ByteArray? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        val opts = BitmapFactory.Options().apply { inSampleSize = ScreenshotPick.sampleSize(bounds.outWidth, bounds.outHeight) }
        val bmp = context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) } ?: return null
        val long = maxOf(bmp.width, bmp.height)
        val scaled = if (long > ScreenshotPick.MAX_SIDE) {
            val f = ScreenshotPick.MAX_SIDE.toFloat() / long
            Bitmap.createScaledBitmap(bmp, (bmp.width * f).toInt().coerceAtLeast(1), (bmp.height * f).toInt().coerceAtLeast(1), true)
        } else bmp
        return ByteArrayOutputStream().use { out ->
            scaled.compress(Bitmap.CompressFormat.JPEG, 85, out)
            if (scaled !== bmp) scaled.recycle()
            bmp.recycle()
            out.toByteArray()
        }
    }

    companion object {
        /** Sent to the service when the permission is granted, so the watch starts over with it. */
        const val ACTION_ALLOWED = "dev.pan.app.SCREENSHOTS_ALLOWED"

        /** The last screenshot sent, for the talk on Home when the hub answered from it. */
        @Volatile var last: ByteArray? = null

        /** True when every photo may be read: "Allow all", not "Select photos". */
        fun allowed(context: Context): Boolean =
            ContextCompat.checkSelfPermission(context, Manifest.permission.READ_MEDIA_IMAGES) == PackageManager.PERMISSION_GRANTED
    }
}

/** The pure part of the watcher: which rows are new screenshots, and how far to shrink one. */
object ScreenshotPick {
    const val SETTLE_MS = 800L
    const val MAX_SIDE = 1600
    // A row this much older than the change it came with is not the screenshot just taken.
    const val NEW_WITHIN_SEC = 60L

    data class Row(val id: Long, val addedSec: Long, val relativePath: String)

    /** Android keeps screenshots in Pictures/Screenshots (DCIM/Screenshots on some phones). */
    fun inScreenshots(relativePath: String): Boolean =
        relativePath.trimEnd('/').substringAfterLast('/').equals("Screenshots", ignoreCase = true)

    /** The rows that are screenshots taken since the watcher started, in the last minute, not sent yet. */
    fun newOnes(rows: List<Row>, startedAtSec: Long, nowSec: Long, seen: Set<Long>): List<Row> =
        rows.filter { it.id !in seen && inScreenshots(it.relativePath) && it.addedSec >= startedAtSec - 1 && nowSec - it.addedSec <= NEW_WITHIN_SEC }

    /** The power of two to read the picture at, so it is decoded at no more than twice MAX_SIDE. */
    fun sampleSize(w: Int, h: Int): Int {
        var s = 1
        while (maxOf(w, h) / (s * 2) >= MAX_SIDE) s *= 2
        return s
    }
}
