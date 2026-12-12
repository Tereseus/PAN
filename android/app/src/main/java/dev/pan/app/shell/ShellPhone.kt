package dev.pan.app.shell

import android.content.Context
import android.content.Intent
import dev.pan.app.service.AppPick
import dev.pan.app.service.MoneyLock
import org.json.JSONArray
import org.json.JSONObject

/**
 * Phone use through ΠAN's own shell (boards 1332, 1233, 1163): the same commands the hub sends to
 * screen control (read_screen, tap, type_text, scroll, back, open_app ...), done by the shell server
 * instead of the accessibility service. So nothing needs switching on in Accessibility, and an app
 * ΠAN opens goes on a hidden screen of its own: his screen stays his, even locked in his pocket.
 *
 * Which screen: after ΠAN opens an app on a hidden screen, the next commands go there, until three
 * minutes pass with none (then that screen is closed). Otherwise they read and act on his screen.
 */
object ShellPhone {
    private const val SESSION_MS = 3 * 60_000L
    @Volatile private var hidden = -1
    @Volatile private var lastUse = 0L

    /** Apps open on a hidden screen (pref hidden, on by default); off puts them on his screen. */
    fun hiddenOn(ctx: Context): Boolean = ctx.getSharedPreferences(ShellClient.PREFS, Context.MODE_PRIVATE).getBoolean("hidden", true)

    private fun call(action: String, args: JSONObject = JSONObject()): JSONObject =
        ShellClient.call(action, args) ?: JSONObject().put("ok", false).put("error", "ΠAN's shell on this phone stopped.")

    /** The screen the commands of this moment go to. A quiet hidden screen is closed. */
    private fun display(now: Long): Int {
        val h = hidden
        if (h >= 0 && now - lastUse > SESSION_MS) { call("hidden_close", JSONObject().put("display", h)); hidden = -1 }
        return if (hidden >= 0) hidden else 0
    }

    /** Called every poll: a hidden screen quiet for three minutes is closed. */
    fun tidy() { display(System.currentTimeMillis()) }

    fun execute(ctx: Context, cmd: JSONObject): JSONObject {
        val now = System.currentTimeMillis()
        val d = display(now)
        lastUse = now
        // The money lock (MoneyLock.kt, board 1389): the screen is checked before anything is read or
        // touched, and a read again after. Back, home and opening stay free (opening checks the app).
        val action = cmd.optString("action")
        if (action !in setOf("back", "home", "open_app")) {
            val v = lockOf(ctx, d)
            if (v.locked) return MoneyLock.refusal(v).put("via", "shell")
        }
        val r = try {
            when (action) {
                "read_screen" -> read(ctx, d)
                "tap" -> tap(ctx, d, cmd.optString("text"), cmd.optInt("x", -1), cmd.optInt("y", -1))
                "type_text" -> call("text", JSONObject().put("display", d).put("text", cmd.optString("text")).put("target", cmd.optString("target")))
                "press_enter" -> call("key", JSONObject().put("display", d).put("code", 66))
                "scroll" -> call("scroll", JSONObject().put("display", d).put("direction", if (cmd.optString("direction") == "up") "up" else "down"))
                "back" -> call("key", JSONObject().put("display", d).put("code", 4))
                "home" -> if (d == 0) call("key", JSONObject().put("display", 0).put("code", 3)) else { closeHidden(); ok("Left the hidden screen") }
                "open_app" -> open(ctx, cmd.optString("app"))
                "find_element" -> read(ctx, d).let { s ->
                    val want = cmd.optString("text").lowercase()
                    val all = s.optJSONArray("elements") ?: JSONArray()
                    JSONObject().put("ok", s.optBoolean("ok")).put("elements", JSONArray((0 until all.length()).map { all.getJSONObject(it) }
                        .filter { it.optString("text").lowercase().contains(want) }))
                }
                "get_focused" -> read(ctx, d).let { s -> JSONObject().put("ok", s.optBoolean("ok")).put("package", s.optString("package")).put("app", s.optString("app")) }
                else -> JSONObject().put("ok", false).put("error", "Not done through the shell: ${cmd.optString("action")}")
            }
        } catch (e: Exception) { JSONObject().put("ok", false).put("error", e.message ?: "failed") }
        if (action in setOf("read_screen", "find_element", "get_focused") && r.optBoolean("ok")) {
            // A screen just read is judged as it was read: a further read could fail for a moment (an app
            // still drawing) and count as unreadable, so locked ("ΠAN blocked both steps" on Discord, report 221).
            val v = if (action == "read_screen" && r.has("elements")) MoneyLock.screen(ctx, r) else lockOf(ctx, d)
            if (v.locked) return MoneyLock.refusal(v).put("via", "shell")
        }
        // The shell server started again and forgot its hidden screens: start over on his screen.
        if (r.optString("error") == "not a screen of ΠAN's") hidden = -1
        return r.put("via", "shell").put("hidden", if (r.has("hidden")) r.optBoolean("hidden") else d != 0)
    }

    /** The money lock's word on what is on screen [d] now. Nothing readable there: locked, to be safe. */
    private fun lockOf(ctx: Context, d: Int): MoneyLock.Verdict {
        var s = call("ui_read", JSONObject().put("display", d))
        // A read can fail while an app is still drawing: two more tries before it counts as unreadable.
        for (wait in longArrayOf(300, 700)) { if (s.optBoolean("ok")) break; Thread.sleep(wait); s = call("ui_read", JSONObject().put("display", d)) }
        if (!s.optBoolean("ok")) return MoneyLock.Verdict(true, "ΠAN can't read that screen, so it doesn't touch it.")
        return MoneyLock.screen(ctx, s)
    }

    private fun read(ctx: Context, d: Int): JSONObject {
        val s = call("ui_read", JSONObject().put("display", d))
        if (s.optBoolean("ok")) s.put("app", label(ctx, s.optString("package")))
        return s
    }

    private fun tap(ctx: Context, d: Int, text: String, x: Int, y: Int): JSONObject {
        if (x >= 0 && y >= 0) return call("tap", JSONObject().put("display", d).put("x", x).put("y", y)).let { if (it.optBoolean("ok")) ok("Tapped at ($x, $y)") else it }
        if (text.isBlank()) return JSONObject().put("ok", false).put("error", "No text or coordinates")
        val s = read(ctx, d)
        val els = s.optJSONArray("elements") ?: return s
        val want = text.trim().lowercase()
        val list = (0 until els.length()).map { els.getJSONObject(it) }
        val el = list.firstOrNull { it.optString("text").trim().lowercase() == want } ?: list.firstOrNull { it.optString("text").lowercase().contains(want) }
            ?: return JSONObject().put("ok", false).put("error", "Nothing called \"$text\" is on the screen.")
        return tap(ctx, d, "", el.optInt("x"), el.optInt("y"))
    }

    /** Opens an app by the name he uses; on a hidden screen when that is on. */
    private fun open(ctx: Context, name: String): JSONObject {
        if (name.isBlank()) return JSONObject().put("ok", false).put("error", "No app named")
        val pm = ctx.packageManager
        val apps = pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
            .map { AppPick.App(it.loadLabel(pm).toString(), it.activityInfo.packageName) }.distinctBy { it.pkg }
        val app = AppPick.pick(name, apps) ?: return JSONObject().put("ok", false).put("error", "No app called \"$name\" on this phone.")
            .put("apps", JSONArray(apps.filter { MoneyLock.kindNow(ctx, it.pkg) != MoneyLock.Kind.MONEY }.map { it.label }.sorted().take(80)))
        MoneyLock.app(ctx, app.pkg, justOpen = true).let { if (it.locked) return MoneyLock.refusal(it) }
        var d = 0
        if (hiddenOn(ctx)) {
            if (hidden < 0) {
                val h = call("hidden_open")
                if (h.optBoolean("ok")) hidden = h.optInt("display", -1)
            }
            d = maxOf(hidden, 0)
        }
        val r = call("start", JSONObject().put("package", app.pkg).put("display", d))
        if (!r.optBoolean("ok") && d != 0) {
            closeHidden()
            return JSONObject().put("ok", false).put("error", "${app.label} would not open on ΠAN's hidden screen: ${r.optString("error", r.optString("out")).take(160)}")
        }
        if (!r.optBoolean("ok")) return JSONObject().put("ok", false).put("error", "${app.label} did not open: ${r.optString("error", r.optString("out")).take(160)}")
        Thread.sleep(1800)   // let it draw, so the next read sees the app
        return JSONObject().put("ok", true).put("message", "Opened ${app.label}").put("app", app.label).put("package", app.pkg).put("hidden", d != 0)
    }

    private fun closeHidden() {
        val h = hidden
        if (h >= 0) call("hidden_close", JSONObject().put("display", h))
        hidden = -1
    }

    private fun label(ctx: Context, pkg: String): String = try {
        if (pkg.isEmpty()) "" else ctx.packageManager.getApplicationLabel(ctx.packageManager.getApplicationInfo(pkg, 0)).toString()
    } catch (_: Exception) { pkg }

    private fun ok(msg: String) = JSONObject().put("ok", true).put("message", msg)
}
