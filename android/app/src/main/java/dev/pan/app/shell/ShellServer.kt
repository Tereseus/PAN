package dev.pan.app.shell

import android.net.LocalServerSocket
import android.net.LocalSocket
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * ΠAN's shell server (board 1233). Not part of the app's own process: it is started once over adb
 * or wireless debugging with the shell's rights, the way Shizuku starts its server
 * (ShellStart.command):
 *
 *   CLASSPATH=<the app's apk> app_process /system/bin dev.pan.app.shell.ShellServer <the app's uid>
 *
 * It listens on the local socket [SOCKET] and answers only the app whose user id it was started
 * with (the socket's peer credentials, which the kernel fills in, not anything the caller says).
 * One request per connection: a JSON line {action, args}; the answer {ok, code, out} or {ok:false,
 * error}. Only actions ShellCommands allows, run as an argument list (no shell), 10 s at most, the
 * first 64 KB of output. It stops when the phone restarts; see FEATURES "Android shell".
 */
object ShellServer {
    const val SOCKET = "pan-shell"
    const val VERSION = 1
    private const val MAX_OUT = 64 * 1024

    @JvmStatic
    fun main(args: Array<String>) {
        val allowed = args.firstOrNull()?.toIntOrNull() ?: run { System.err.println("usage: ShellServer <app uid>"); return }
        val server = try { LocalServerSocket(SOCKET) } catch (e: Exception) {
            System.err.println("pan-shell: already running or no socket: ${e.message}"); return
        }
        println("pan-shell $VERSION up as uid ${android.os.Process.myUid()}, answering uid $allowed")
        while (true) {
            val c = try { server.accept() } catch (e: Exception) { continue }
            Thread { serve(c, allowed) }.apply { isDaemon = true }.start()
        }
    }

    private fun serve(c: LocalSocket, allowed: Int) {
        c.use { s ->
            try {
                if (s.peerCredentials.uid != allowed) return
                val line = s.inputStream.bufferedReader().readLine() ?: return
                val reply = answer(JSONObject(line))
                s.outputStream.write((reply.toString() + "\n").toByteArray())
                s.outputStream.flush()
            } catch (_: Exception) {}
        }
    }

    /** One request: checked against ShellCommands, run without a shell. */
    fun answer(req: JSONObject): JSONObject {
        val action = req.optString("action")
        val a = req.optJSONObject("args") ?: JSONObject()
        val args = a.keys().asSequence().associateWith { k -> a.get(k) }
        return when (val c = ShellCommands.check(action, args)) {
            is ShellCommands.Checked.Bad -> JSONObject().put("ok", false).put("error", c.why)
            is ShellCommands.Checked.Ok -> if (action == "ping")
                JSONObject().put("ok", true).put("version", VERSION).put("uid", android.os.Process.myUid())
            else run(c.argv)
        }
    }

    private fun run(argv: List<String>): JSONObject = try {
        val p = ProcessBuilder(argv).redirectErrorStream(true).start()
        val out = StringBuilder()
        val reader = Thread {
            p.inputStream.bufferedReader().use { r ->
                val buf = CharArray(4096)
                while (true) { val n = r.read(buf); if (n < 0) break; if (out.length < MAX_OUT) out.append(buf, 0, minOf(n, MAX_OUT - out.length)) }
            }
        }.apply { start() }
        val done = p.waitFor(10, TimeUnit.SECONDS)
        if (!done) p.destroyForcibly()
        reader.join(1000)
        JSONObject().put("ok", done && p.exitValue() == 0).put("code", if (done) p.exitValue() else -1).put("out", out.toString())
    } catch (e: Exception) {
        JSONObject().put("ok", false).put("error", "${e.javaClass.simpleName}: ${e.message}")
    }
}
