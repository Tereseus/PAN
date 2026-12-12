package dev.pan.app.shell

import org.json.JSONObject
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.TimeUnit

/**
 * ΠAN's shell server (board 1233). Not part of the app's own process: it is started once over adb
 * or wireless debugging with the shell's rights, the way Shizuku starts its server
 * (ShellStart.command):
 *
 *   CLASSPATH=<the app's apk> app_process /system/bin dev.pan.app.shell.ShellServer <the app's uid>
 *
 * It listens on 127.0.0.1 port [PORT] and answers only the app whose user id it was started with:
 * the kernel's own table of sockets (/proc/net/tcp6 and tcp, which the shell may read) says which
 * user holds the calling socket, not anything the caller says. (A local unix socket was the first
 * try: SELinux does not let an app connect to one the shell made.)
 * One request per connection: a JSON line {action, args}; the answer {ok, code, out} or {ok:false,
 * error}. Only actions ShellCommands allows, run as an argument list (no shell), 10 s at most, the
 * first 64 KB of output. It stops when the phone restarts; see FEATURES "Android shell".
 */
object ShellServer {
    const val PORT = 47_391
    private val APP_LINE = Regex("^[\\w.]+/[\\w.$]+$")
    const val VERSION = 3
    private const val MAX_OUT = 64 * 1024

    @JvmStatic
    fun main(args: Array<String>) {
        val allowed = args.firstOrNull()?.toIntOrNull() ?: run { System.err.println("usage: ShellServer <app uid>"); return }
        val server = try { ServerSocket(PORT, 16, InetAddress.getByName("127.0.0.1")) } catch (e: Exception) {
            System.err.println("pan-shell: already running or no socket: ${e.message}"); return
        }
        // Reading screens and making hidden ones need a main looper, as in an app.
        @Suppress("DEPRECATION") if (android.os.Looper.getMainLooper() == null) android.os.Looper.prepareMainLooper()
        // The shell's context (an ActivityThread) must be made on the main thread, before any request.
        runCatching { ShellDisplay.warm() }.onFailure { System.err.println("pan-shell: no hidden screens: ${it.message}") }
        // What he does on the phone, kept in memory for the app to fetch (board 1395).
        runCatching { ShellTrail.start() }.onFailure { System.err.println("pan-shell: no trail: ${it.message}") }
        println("pan-shell $VERSION up as uid ${android.os.Process.myUid()}, answering uid $allowed")
        Thread {
            while (true) {
                val c = try { server.accept() } catch (e: Exception) { continue }
                Thread { serve(c, allowed) }.apply { isDaemon = true }.start()
            }
        }.apply { name = "pan-shell-accept"; start() }
        android.os.Looper.loop()
    }

    /** The user id holding the socket at local port [port] connected to [serverPort], from the kernel's tables. */
    fun uidOf(port: Int, serverPort: Int, tables: List<String> = listOf("/proc/net/tcp6", "/proc/net/tcp")
        .mapNotNull { runCatching { File(it).readText() }.getOrNull() }): Int? {
        for (t in tables) for (line in t.lines().drop(1)) {
            val f = line.trim().split(Regex("\\s+"))
            if (f.size < 8) continue
            val local = f[1].substringAfterLast(':').toIntOrNull(16)
            val remote = f[2].substringAfterLast(':').toIntOrNull(16)
            if (local == port && remote == serverPort) return f[7].toIntOrNull()
        }
        return null
    }

    private fun serve(c: Socket, allowed: Int) {
        c.use { s ->
            try {
                s.soTimeout = 15_000
                if (uidOf(s.port, PORT) != allowed) return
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
            else if (action == "apps") run(c.argv).let { r ->
                // Only the apps (package/activity), one per line, not the whole query report.
                r.put("out", r.optString("out").lines().map { it.trim() }.filter { APP_LINE.matches(it) }.joinToString("\n"))
            }
            else displayOf(c.argv)?.let { d -> if (d != 0 && !ShellDisplay.own(d)) bad("not a screen of ΠAN's") else null }
                ?: run(c.argv)
            is ShellCommands.Checked.Here -> try { here(c, args) } catch (t: Throwable) {
                var e: Throwable = t
                while ((e is java.lang.reflect.InvocationTargetException || e.message == null) && e.cause != null) e = e.cause!!
                e.printStackTrace()   // to the server's own log (/data/local/tmp/pan-shell.log)
                JSONObject().put("ok", false).put("error", "${e.javaClass.simpleName}: ${e.message}")
            }
        }
    }

    /** The display an input or am command aims at, or null when it names none (his screen). */
    fun displayOf(argv: List<String>): Int? {
        val i = when (argv.firstOrNull()) { "input" -> argv.indexOf("-d"); "am" -> argv.indexOf("--display"); else -> -1 }
        return if (i < 0) null else argv.getOrNull(i + 1)?.toIntOrNull()
    }

    private fun bad(why: String) = JSONObject().put("ok", false).put("error", why)

    /** The actions done inside this process. A display other than his (0) must be one made here. */
    private fun here(c: ShellCommands.Checked.Here, args: Map<String, Any?>): JSONObject {
        val d = c.display
        if (d != 0 && !ShellDisplay.own(d)) return bad("not a screen of ΠAN's")
        return when (c.action) {
            "ui_read" -> ShellUi.read(d)
            "text" -> ShellUi.setText(d, args["text"].toString(), args["target"]?.toString() ?: "")
            "scroll" -> {
                val (w, h) = ShellDisplay.size(d)
                val (from, to) = if (args["direction"] == "up") (h * 0.3).toInt() to (h * 0.7).toInt() else (h * 0.7).toInt() to (h * 0.3).toInt()
                run(listOf("input", "-d", "$d", "swipe", "${w / 2}", "$from", "${w / 2}", "$to", "350"))
            }
            "screencap" -> if (d != 0) ShellDisplay.frame(d)?.let { JSONObject().put("ok", true).put("jpeg", it) } ?: bad("that screen has not drawn yet")
                else {
                    val p = ProcessBuilder("screencap", "-p").start()
                    val bytes = p.inputStream.readBytes(); p.waitFor(10, TimeUnit.SECONDS)
                    val bmp = android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return bad("no picture")
                    JSONObject().put("ok", true).put("jpeg", ShellDisplay.small(bmp, 360))
                }
            "hidden_open" -> ShellDisplay.open().let { (id, why) -> if (id >= 0) JSONObject().put("ok", true).put("display", id) else bad(why) }
            "hidden_close" -> JSONObject().put("ok", ShellDisplay.close(d))
            "hidden_list" -> JSONObject().put("ok", true).put("displays", org.json.JSONArray(ShellDisplay.ids()))
            "trail" -> ShellTrail.since((args["since"] as? Number)?.toLong() ?: args["since"]?.toString()?.toLongOrNull() ?: 0L)
            // A newer app brought a newer server: this one ends after answering, and the app starts the new one.
            "quit" -> { Thread { Thread.sleep(300); kotlin.system.exitProcess(0) }.start(); JSONObject().put("ok", true) }
            "start" -> {
                val pkg = args["package"].toString()
                val found = run(listOf("cmd", "package", "resolve-activity", "--brief", "-a", "android.intent.action.MAIN",
                    "-c", "android.intent.category.LAUNCHER", pkg)).optString("out").lines().map { it.trim() }.lastOrNull { it.startsWith("$pkg/") }
                    ?: return bad("$pkg has nothing to open")
                if (d != 0) ShellDisplay.poke(d)
                run(listOf("am", "start") + (if (d == 0) emptyList() else listOf("--display", "$d")) + listOf("-f", "0x10200000", "-n", found))
                    .put("component", found)
            }
            else -> bad("unknown action")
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
