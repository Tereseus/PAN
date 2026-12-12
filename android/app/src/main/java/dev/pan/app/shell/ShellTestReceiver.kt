package dev.pan.app.shell

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import org.json.JSONObject
import java.io.File

/**
 * Trials of phone use through the shell, driven from a computer over adb (boards 1332, 1233). Only
 * the shell user can send it (the receiver needs android.permission.DUMP), and only debug builds
 * answer. Result in files/shell-test.json and logcat (tag PanShellTest).
 *
 *   adb shell am broadcast -a dev.pan.app.SHELL_TEST -n dev.pan.app/.shell.ShellTestReceiver \
 *     --es cmd '{"action":"open_app","app":"Clock"}'          (a screen control command, via ShellPhone)
 *     --es shell '{"action":"ui_read","args":{"display":0}}'  (one shell action as is)
 */
class ShellTestReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (!dev.pan.app.BuildConfig.DEBUG) return
        val done = goAsync()
        Thread {
            val out = try {
                if (intent.hasExtra("probe")) kotlinx.coroutines.runBlocking {
                    // What the start from the hub would send: Wi-Fi address and Wireless debugging's port,
                    // switching Wireless debugging on and off itself (needs the secure settings grant).
                    val c = ctx.applicationContext
                    val ip = ShellStarter.wifiAddress(c)
                    val may = ShellStarter.canSwitchDebugging(c)
                    val was = android.provider.Settings.Global.getInt(c.contentResolver, "adb_wifi_enabled", 0)
                    if (may && was == 0) android.provider.Settings.Global.putInt(c.contentResolver, "adb_wifi_enabled", 1)
                    val port = ip?.let { ShellStarter.ownPort(c, "_adb-tls-connect._tcp", it) }
                    if (may && was == 0) android.provider.Settings.Global.putInt(c.contentResolver, "adb_wifi_enabled", 0)
                    JSONObject().put("ok", port != null).put("ip", ip).put("connect_port", port).put("may_switch", may).put("was_on", was)
                } else
                intent.getStringExtra("cmd")?.let { ShellPhone.execute(ctx.applicationContext, JSONObject(it)) }
                    ?: intent.getStringExtra("shell")?.let { JSONObject(it).let { j -> ShellClient.call(j.optString("action"), j.optJSONObject("args") ?: JSONObject()) } }
                    ?: JSONObject().put("ok", false).put("error", "no cmd or shell extra")
            } catch (e: Exception) { JSONObject().put("ok", false).put("error", "${e.javaClass.simpleName}: ${e.message}") }
            runCatching { File(ctx.filesDir, "shell-test.json").writeText(out.toString(1)) }
            Log.i("PanShellTest", out.toString().take(300))
            done.finish()
        }.start()
    }
}
