/*
 * Parts adapted from Mika (https://github.com/wangzan101/Mika):
 *   app/src/main/java/com/wangzan101/mika/cap/phone/shell/ShellDisplayOps.kt
 *   app/src/main/java/com/wangzan101/mika/cap/phone/shell/ShellService.kt
 * Copyright 2026 wangzan101
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * Changed by the ΠAN project: runs inside ΠAN's own shell server (board 1233) instead of a Shizuku
 * user service; only the screen making, the fullscreen and keyboard rules, keep awake and a frame
 * grab; input goes through the shell's own input command; comments in English.
 */
package dev.pan.app.shell

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.util.Base64
import java.io.ByteArrayOutputStream
import java.lang.reflect.Method
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/**
 * ΠAN's hidden screens (board 1163): a screen nobody sees, made by the shell server, where ΠAN
 * opens an app and works in it while his own screen stays his. Only screens made here can be
 * closed here. Their frames land in an ImageReader, so a small picture can be taken of them.
 */
object ShellDisplay {
    private const val TAG = "pan-shell"
    private val thread by lazy { HandlerThread("pan-display").apply { start() } }
    private val timer by lazy { Executors.newSingleThreadScheduledExecutor { Thread(it, "pan-awake").apply { isDaemon = true } } }

    private class Screen(val vd: VirtualDisplay, val reader: ImageReader, val awake: ScheduledFuture<*>?) {
        @Volatile var last: Image? = null
    }
    private val screens = HashMap<Int, Screen>()

    private val context: Context by lazy { ShellContext.create() }

    // Not getSystemService: that DisplayManager is bound to the system context, whose package does
    // not match the shell uid.
    @get:SuppressLint("PrivateApi")
    private val displayManager: DisplayManager by lazy {
        DisplayManager::class.java.getDeclaredConstructor(Context::class.java).apply { isAccessible = true }.newInstance(context)
    }

    /** Makes the shell's context and the display manager now, on the thread that calls it (the main one). */
    fun warm() { displayManager.displays }

    fun own(id: Int): Boolean = synchronized(screens) { id in screens }
    fun ids(): List<Int> = synchronized(screens) { screens.keys.toList() }

    /** Makes a hidden screen the size of his; returns its display id, or a reason it could not. */
    fun open(): Pair<Int, String> {
        val real = android.graphics.Point()
        @Suppress("DEPRECATION") displayManager.getDisplay(0).getRealSize(real)
        val w = minOf(real.x, real.y).coerceIn(480, 1440)
        val h = maxOf(real.x, real.y).coerceIn(800, 3200)
        val dpi = context.resources.displayMetrics.densityDpi.takeIf { it in 120..800 } ?: 420
        val reader = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 3)
        var last: Screen? = null
        reader.setOnImageAvailableListener({ r ->
            val img = runCatching { r.acquireLatestImage() }.getOrNull() ?: return@setOnImageAvailableListener
            val s = last
            if (s == null) img.close() else synchronized(s) { s.last?.close(); s.last = img }
        }, Handler(thread.looper))
        for (trusted in listOf(true, false)) {
            val vd = try {
                displayManager.createVirtualDisplay("pan-hidden", w, h, dpi, reader.surface, flags(Build.VERSION.SDK_INT, trusted))
            } catch (t: Throwable) {
                if (trusted && t is SecurityException) continue
                reader.close(); return -1 to "${t.javaClass.simpleName}: ${t.message}"
            } ?: continue
            val id = vd.display.displayId
            fullscreen(id); keyboardHere(id)
            val awake = if (flags(Build.VERSION.SDK_INT, trusted) and FLAG_OWN_DISPLAY_GROUP != 0)
                timer.scheduleWithFixedDelay({ poke(id) }, 0, 10_000, TimeUnit.MILLISECONDS) else null
            val s = Screen(vd, reader, awake)
            last = s
            synchronized(screens) { screens[id] = s }
            System.err.println("$TAG: hidden screen $id ${w}x$h at $dpi, trusted=$trusted")
            return id to ""
        }
        reader.close()
        return -1 to "This phone would not make a hidden screen."
    }

    fun close(id: Int): Boolean {
        val s = synchronized(screens) { screens.remove(id) } ?: return false
        s.awake?.cancel(false)
        runCatching { s.vd.release() }
        synchronized(s) { s.last?.close(); s.last = null }
        runCatching { s.reader.close() }
        return true
    }

    /** Width and height of a display (his screen is 0). */
    fun size(id: Int): Pair<Int, Int> {
        val d = displayManager.getDisplay(id) ?: return 1080 to 2400
        val p = android.graphics.Point()
        @Suppress("DEPRECATION") d.getRealSize(p)
        return p.x to p.y
    }

    /** A small JPEG of a hidden screen as base64, 360 pixels wide; null when none has drawn yet. */
    fun frame(id: Int, width: Int = 360): String? {
        val s = synchronized(screens) { screens[id] } ?: return null
        val bmp = synchronized(s) {
            val img = s.last ?: return null
            val plane = img.planes[0]
            val stride = plane.rowStride / plane.pixelStride
            val full = Bitmap.createBitmap(stride, img.height, Bitmap.Config.ARGB_8888)
            full.copyPixelsFromBuffer(plane.buffer.rewind())
            Bitmap.createBitmap(full, 0, 0, img.width, img.height)
        }
        return small(bmp, width)
    }

    fun small(bmp: Bitmap, width: Int): String {
        val h = (bmp.height.toLong() * width / bmp.width).toInt().coerceAtLeast(1)
        val out = ByteArrayOutputStream()
        Bitmap.createScaledBitmap(bmp, width, h, true).compress(Bitmap.CompressFormat.JPEG, 60, out)
        return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
    }

    fun poke(id: Int) {
        val (power, method) = userActivity ?: return
        runCatching { method.invoke(power, id, SystemClock.uptimeMillis(), USER_ACTIVITY_EVENT_TOUCH, 0) }
    }

    @SuppressLint("PrivateApi")
    private fun windowManager(): Any =
        Class.forName("android.view.WindowManagerGlobal").getMethod("getWindowManagerService").invoke(null)!!

    /** Some systems make a new screen freeform, which shrinks the app; fullscreen before anything opens. */
    private fun fullscreen(id: Int) {
        runCatching {
            val wm = windowManager()
            wm.javaClass.getMethod("setWindowingMode", Int::class.java, Int::class.java).invoke(wm, id, 1)
        }.onFailure { runCatching { ProcessBuilder("wm", "set-display-windowing-mode", "-d", "$id", "1").start().waitFor(5, TimeUnit.SECONDS) } }
    }

    /** The keyboard opens on the hidden screen, not on his. */
    private fun keyboardHere(id: Int) {
        runCatching {
            val wm = windowManager()
            wm.javaClass.getMethod("setDisplayImePolicy", Int::class.java, Int::class.java).invoke(wm, id, 0)
        }
    }

    @get:SuppressLint("PrivateApi")
    private val userActivity: Pair<Any, Method>? by lazy {
        runCatching {
            val binder = Class.forName("android.os.ServiceManager").getMethod("getService", String::class.java).invoke(null, "power")
            val power = Class.forName("android.os.IPowerManager\$Stub").getMethod("asInterface", android.os.IBinder::class.java).invoke(null, binder)!!
            val m = power.javaClass.methods.first { it.name == "userActivity" && it.parameterTypes.size == 4 && it.parameterTypes[0] == Int::class.javaPrimitiveType }
            power to m
        }.getOrNull()
    }

    private const val USER_ACTIVITY_EVENT_TOUCH = 2
    private const val FLAG_PUBLIC = 1 shl 0
    private const val FLAG_OWN_CONTENT_ONLY = 1 shl 3
    private const val FLAG_SUPPORTS_TOUCH = 1 shl 6
    private const val FLAG_ROTATES_WITH_CONTENT = 1 shl 7
    private const val FLAG_DESTROY_CONTENT_ON_REMOVAL = 1 shl 8
    private const val FLAG_TRUSTED = 1 shl 10
    private const val FLAG_OWN_DISPLAY_GROUP = 1 shl 11
    private const val FLAG_ALWAYS_UNLOCKED = 1 shl 12
    private const val FLAG_TOUCH_FEEDBACK_DISABLED = 1 shl 13
    private const val FLAG_OWN_FOCUS = 1 shl 14
    private const val FLAG_STEAL_TOP_FOCUS_DISABLED = 1 shl 16

    /**
     * Flags for the hidden screen. Without [trusted] the flags only a trusted screen may have are
     * left out. STEAL_TOP_FOCUS_DISABLED keeps an app opening here from taking focus from his screen;
     * ALWAYS_UNLOCKED lets it work while his phone is locked in his pocket.
     */
    fun flags(sdk: Int, trusted: Boolean): Int {
        var f = FLAG_PUBLIC or FLAG_OWN_CONTENT_ONLY or FLAG_SUPPORTS_TOUCH or FLAG_ROTATES_WITH_CONTENT or FLAG_DESTROY_CONTENT_ON_REMOVAL
        if (sdk >= 33) {
            f = f or FLAG_TOUCH_FEEDBACK_DISABLED
            if (trusted) f = f or FLAG_TRUSTED or FLAG_OWN_DISPLAY_GROUP or FLAG_ALWAYS_UNLOCKED
        }
        if (sdk >= 34 && trusted) f = f or FLAG_OWN_FOCUS or FLAG_STEAL_TOP_FOCUS_DISABLED
        return f
    }
}
