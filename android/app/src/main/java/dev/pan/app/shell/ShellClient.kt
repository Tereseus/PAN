package dev.pan.app.shell

import android.content.Context
import android.util.Log
import dev.pan.app.network.HubLocator
import dev.pan.app.service.MoneyLock
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * The app's side of ΠAN's shell (board 1233). While the shell server is up (someone started it on
 * purpose, over adb or the hub; pref [PREFS] "enabled", on by default, can turn it off), the app
 * asks the hub for two kinds of command every two seconds and runs them through the server:
 * - shell commands (/android/shell): named actions; the hub sends an 'act' one only after his yes
 *   (service/src/android-shell.js);
 * - phone use (/accessibility, board 1332): the same commands screen control takes, done through
 *   the shell (ShellPhone), so his smart model can use the phone's apps with nothing switched on in
 *   Accessibility. While the shell is up the accessibility service leaves these to it.
 */
object ShellClient {
    const val PREFS = "pan_shell"
    private const val TAG = "PanShell"

    fun enabled(ctx: Context): Boolean = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean("enabled", true)

    /** One request to the server; null when it is not running. */
    fun call(action: String, args: JSONObject = JSONObject()): JSONObject? = try {
        java.net.Socket().use { s ->
            s.connect(java.net.InetSocketAddress("127.0.0.1", ShellServer.PORT), 1500)
            s.soTimeout = 20_000
            s.outputStream.write((JSONObject().put("action", action).put("args", args).toString() + "\n").toByteArray())
            s.outputStream.flush()
            s.inputStream.bufferedReader().readLine()?.let { JSONObject(it) }
        }
    } catch (_: Exception) { null }

    fun up(): Boolean = call("ping")?.optBoolean("ok") == true

    /** Asks the hub for shell commands while the switch is on and the server answers. */
    @Volatile private var appCtx: Context? = null
    @Volatile private var oldLog: ((String) -> Unit)? = null

    fun loop(ctx: Context, scope: CoroutineScope, deviceId: String, deviceName: String, log: (String) -> Unit = {}) = scope.launch(kotlinx.coroutines.Dispatchers.IO) {
        appCtx = ctx.applicationContext; oldLog = log
        // The trail runs on its own: looking up whether an app is a money app can wait on the Play Store,
        // and that held the shell loop (2026-12-12).
        launch {
            while (true) {
                if (dev.pan.app.service.PanAccessibilityService.instance != null || serverCurrent)
                    runCatching { trail(ctx, deviceId, deviceName, log) }.onFailure { Log.w(TAG, "trail: ${it.message}") }
                delay(5_000)
            }
        }
        var said = ""
        while (true) {
            var serverOk = false
            val state = when {
                !enabled(ctx) -> "off"
                !up() -> "server not running".also { ShellStarter.keepRunning(ctx, log) }
                !current(log) -> "an older server: ending it so this app's starts"
                else -> poll(ctx, deviceId, deviceName).also { serverOk = true; phone(ctx, deviceId, deviceName, log) }
            }
            serverCurrent = serverOk
            if (state != said) { said = state; Log.i(TAG, "shell: $state"); log("ΠAN shell: $state") }
            delay(if (state == "off") 30_000 else 2_000)
        }
    }

    private fun open(path: String, deviceId: String, deviceName: String) = (URL(path).openConnection() as HttpURLConnection).apply {
        connectTimeout = 5000; readTimeout = 5000
        setRequestProperty("X-Device-Id", deviceId); setRequestProperty("X-Device-Name", deviceName)
    }

    /** Is the running server this app's version? An older one is asked to end (keepRunning starts the new one). */
    private fun current(log: (String) -> Unit): Boolean {
        val v = call("ping")?.optInt("version", 0) ?: return true
        if (v >= ShellServer.VERSION) return true
        if (call("quit")?.optBoolean("ok") != true) {
            // Version 2 and older know no "quit": the server is started again over Wi-Fi, ending the old one.
            ShellStarter.replaceOld(appCtx ?: return true, oldLog ?: {})
            return true
        }
        log("ΠAN shell: server version $v, this app brings ${ShellServer.VERSION}: the old one ended")
        return false
    }

    /** The trail (ShellTrail, board 1395): on unless switched off in this phone's settings. */
    fun trailOn(ctx: Context): Boolean = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean("trail", true)
    private var trailSeq = -1L
    private var trailLocal: Boolean? = null
    @Volatile private var serverCurrent = false
    private var trailAt = 0L
    private var trailSaid = ""

    /**
     * What he did on the phone since the last fetch, to his hub (board 1395). Money apps (MoneyLock)
     * never leave the phone; the app's own name goes with each entry.
     */
    private fun trail(ctx: Context, deviceId: String, deviceName: String, log: (String) -> Unit) {
        val now = System.currentTimeMillis()
        if (now - trailAt < 5000 || !trailOn(ctx)) return
        trailAt = now
        val hub = HubLocator.current ?: return
        // His own accessibility service when it is on (no shell needed; the shell could not be upgraded on
        // a phone, 2026-12-12), else the shell server. A change of source starts the count again.
        val local = dev.pan.app.service.PanAccessibilityService.instance != null
        if (local != trailLocal) { trailLocal = local; trailSeq = 0 }
        val r = (if (local) ShellTrail.since(maxOf(trailSeq, 0L)) else call("trail", JSONObject().put("since", maxOf(trailSeq, 0L)))) ?: return
        if (!r.optBoolean("ok")) return
        val last = r.optLong("last")
        if (last < trailSeq) { trailSeq = 0; return }   // the server started again: from its start
        val all = r.optJSONArray("entries") ?: JSONArray()
        val labels = HashMap<String, String>()
        val keep = JSONArray()
        for (i in 0 until all.length()) {
            val e = all.getJSONObject(i)
            val pkg = e.optString("pkg")
            if (pkg in MoneyLock.SYSTEM_UI || MoneyLock.kindOf(ctx, pkg) == MoneyLock.Kind.MONEY) continue   // the shade holds codes and other apps' messages
            e.put("app", labels.getOrPut(pkg) { appLabel(ctx, pkg) })
            if (e.optInt("display", 0) != 0) e.put("by", "pan")
            keep.put(e)
        }
        if (keep.length() == 0) { trailSeq = last; return }
        val state = try {
            val post = open("$hub/api/v1/phone/trail", deviceId, deviceName).apply {
                requestMethod = "POST"; doOutput = true; setRequestProperty("Content-Type", "application/json")
            }
            post.outputStream.write(JSONObject().put("device_id", deviceId).put("entries", keep).toString().toByteArray())
            val code = post.responseCode
            if (code == 200) { trailSeq = last; "sending" } else "the hub answered $code"
        } catch (e: Exception) { "failed: ${e.javaClass.simpleName}" }
        if (state != trailSaid) { trailSaid = state; log("Phone trail: $state") }
    }

    private fun appLabel(ctx: Context, pkg: String): String = try {
        ctx.packageManager.getApplicationLabel(ctx.packageManager.getApplicationInfo(pkg, 0)).toString()
    } catch (_: Exception) { pkg }

    /** Phone use: the hub's screen control commands for this device, done through the shell. */
    private fun phone(ctx: Context, deviceId: String, deviceName: String, log: (String) -> Unit) {
        ShellPhone.tidy()
        val hub = HubLocator.current ?: return
        try {
            val conn = open("$hub/api/v1/accessibility/commands?device=" + java.net.URLEncoder.encode(deviceId, "UTF-8"), deviceId, deviceName)
            if (conn.responseCode != 200) return
            val list = JSONArray(conn.inputStream.bufferedReader().readText())
            for (i in 0 until list.length()) {
                val cmd = list.getJSONObject(i)
                val result = ShellPhone.execute(ctx, cmd)
                // The action and whether it worked, never what was read or typed.
                log("Phone use by shell: ${cmd.optString("action")} -> ${if (result.optBoolean("ok")) "ok" else result.optString("error").take(80)}${if (result.optBoolean("hidden")) " (hidden screen)" else ""}")
                val post = open("$hub/api/v1/accessibility/result", deviceId, deviceName).apply {
                    requestMethod = "POST"; doOutput = true; setRequestProperty("Content-Type", "application/json")
                }
                post.outputStream.write(JSONObject().put("id", cmd.optString("id")).put("result", result).toString().toByteArray())
                post.responseCode
            }
        } catch (e: Exception) { Log.w(TAG, "phone use poll failed: ${e.javaClass.simpleName}") }
    }

    private fun poll(ctx: Context, deviceId: String, deviceName: String): String {
        val hub = HubLocator.current ?: return "no hub address yet"
        return try {
            val conn = open("$hub/api/v1/android/shell/commands?device=" + java.net.URLEncoder.encode(deviceId, "UTF-8"), deviceId, deviceName)
            if (conn.responseCode != 200) return "the hub answered ${conn.responseCode}"
            val list = JSONArray(conn.inputStream.bufferedReader().readText())
            for (i in 0 until list.length()) {
                val cmd = list.getJSONObject(i)
                val args = cmd.optJSONObject("args") ?: JSONObject()
                // The money lock (MoneyLock.kt, board 1389) holds for the hub's own shell commands too.
                val no = ShellLock.check(ctx, cmd.optString("action"), args)
                val result = if (no != null) MoneyLock.refusal(no) else call(cmd.optString("action"), args)
                    ?: JSONObject().put("ok", false).put("error", "the shell server stopped")
                val post = open("$hub/api/v1/android/shell/result", deviceId, deviceName).apply {
                    requestMethod = "POST"; doOutput = true; setRequestProperty("Content-Type", "application/json")
                }
                post.outputStream.write(JSONObject().put("id", cmd.optString("id")).put("result", result).toString().toByteArray())
                post.responseCode
            }
            "ok"
        } catch (e: Exception) { "failed: ${e.javaClass.simpleName}" }
    }
}
