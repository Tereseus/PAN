package dev.pan.app.network

import dev.pan.app.BuildConfig

/**
 * His own use of the app's screens and controls (board 1191, the owner Dec 1: he used the Memory
 * fingerprint many times and nothing showed it, so items stayed in test). One log line per use:
 * screen, control, whether it worked, the app version. Never content: no words, no names, no
 * memory. Goes out with the other app logs (LogShipper, source "ui_use"), so Don't remember drops
 * it like every other line.
 */
object UseLog {
    @Volatile var shipper: LogShipper? = null

    fun used(screen: String, control: String, ok: Boolean = true) {
        runCatching {
            shipper?.log("info", "ui_use", "$screen $control ${if (ok) "ok" else "failed"}",
                mapOf("screen" to screen, "control" to control, "ok" to ok.toString(),
                      "version" to "${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})"))
        }
    }
}
