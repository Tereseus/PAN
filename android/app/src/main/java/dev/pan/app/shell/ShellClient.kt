package dev.pan.app.shell

import android.content.Context
import android.net.LocalSocket
import android.net.LocalSocketAddress
import android.util.Log
import dev.pan.app.network.HubLocator
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * The app's side of ΠAN's shell (board 1233). Off unless the person turns it on (pref
 * [PREFS] "enabled", false by default): then, while the shell server is up, the app asks the hub
 * for shell commands every two seconds, like screen control does, runs each through the server and
 * sends the answer back. The hub only sends named actions to the owner's devices, and an 'act'
 * action only after his yes (service/src/android-shell.js).
 */
object ShellClient {
    const val PREFS = "pan_shell"
    private const val TAG = "PanShell"

    fun enabled(ctx: Context): Boolean = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean("enabled", false)

    /** One request to the server; null when it is not running. */
    fun call(action: String, args: JSONObject = JSONObject()): JSONObject? = try {
        LocalSocket().use { s ->
            s.connect(LocalSocketAddress(ShellServer.SOCKET, LocalSocketAddress.Namespace.ABSTRACT))
            s.soTimeout = 15_000
            s.outputStream.write((JSONObject().put("action", action).put("args", args).toString() + "\n").toByteArray())
            s.outputStream.flush()
            s.inputStream.bufferedReader().readLine()?.let { JSONObject(it) }
        }
    } catch (_: Exception) { null }

    fun up(): Boolean = call("ping")?.optBoolean("ok") == true

    /** Asks the hub for shell commands while the switch is on and the server answers. */
    fun loop(ctx: Context, scope: CoroutineScope, deviceId: String, deviceName: String) = scope.launch {
        var said = ""
        while (true) {
            val state = when {
                !enabled(ctx) -> "off"
                !up() -> "server not running"
                else -> poll(deviceId, deviceName)
            }
            if (state != said) { said = state; Log.i(TAG, "shell: $state") }
            delay(if (state == "off") 30_000 else 2_000)
        }
    }

    private fun open(path: String, deviceId: String, deviceName: String) = (URL(path).openConnection() as HttpURLConnection).apply {
        connectTimeout = 5000; readTimeout = 5000
        setRequestProperty("X-Device-Id", deviceId); setRequestProperty("X-Device-Name", deviceName)
    }

    private fun poll(deviceId: String, deviceName: String): String {
        val hub = HubLocator.current ?: return "no hub address yet"
        return try {
            val conn = open("$hub/api/v1/android/shell/commands?device=" + java.net.URLEncoder.encode(deviceId, "UTF-8"), deviceId, deviceName)
            if (conn.responseCode != 200) return "the hub answered ${conn.responseCode}"
            val list = JSONArray(conn.inputStream.bufferedReader().readText())
            for (i in 0 until list.length()) {
                val cmd = list.getJSONObject(i)
                val result = call(cmd.optString("action"), cmd.optJSONObject("args") ?: JSONObject())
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
