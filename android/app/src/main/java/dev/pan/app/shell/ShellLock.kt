package dev.pan.app.shell

import android.content.Context
import dev.pan.app.service.MoneyLock
import org.json.JSONObject

/**
 * The money lock (MoneyLock.kt, board 1389) for the hub's own shell commands (android-shell.js):
 * opening a money app or website, and reading, picturing or touching a screen that shows one, are
 * refused here on the phone, whatever the hub sent. Everything else passes unchanged.
 */
object ShellLock {
    /** Actions that read or touch whatever is on a screen. */
    private val ON_SCREEN = setOf("ui_read", "screencap", "tap", "swipe", "scroll", "text", "key")
    /** Keys that only leave: back and home. */
    private val LEAVING = setOf(3, 4)

    /** null when allowed; else why not. Runs on a background thread (it may ask the Play Store). */
    fun check(ctx: Context, action: String, args: JSONObject): MoneyLock.Verdict? {
        val display = args.optInt("display", 0)
        val v = when {
            action == "key" && args.optInt("code", -1) in LEAVING -> null
            action in ON_SCREEN -> {
                val s = ShellClient.call("ui_read", JSONObject().put("display", display))
                if (s == null || !s.optBoolean("ok")) MoneyLock.Verdict(true, "ΠAN can't read that screen, so it doesn't touch it.")
                else MoneyLock.screen(ctx, s)
            }
            action == "start" -> {
                val comp = args.optString("component")
                val uri = args.optString("uri")
                val pkg = args.optString("package")
                when {
                    comp.contains('/') -> MoneyLock.app(ctx, comp.substringBefore('/'), justOpen = true)
                    uri.isNotEmpty() -> MoneyLock.link(ctx, uri, pkg)
                    pkg.isNotEmpty() -> MoneyLock.app(ctx, pkg, justOpen = true)
                    else -> null
                }
            }
            else -> null
        }
        return v?.takeIf { it.locked }
    }
}
