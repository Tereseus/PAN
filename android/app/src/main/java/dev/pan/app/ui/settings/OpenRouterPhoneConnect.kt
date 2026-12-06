package dev.pan.app.ui.settings

import android.content.Context
import android.content.Intent
import android.net.Uri
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket

/**
 * Connect OpenRouter from the phone (Dec 6, board 1274). The hub has no screen, and OpenRouter sends
 * the browser back to a localhost address only, so the connect could only be done in a browser on
 * the hub itself. Now: this app listens on a free port of the phone's own loopback for one visit,
 * asks the hub for the sign in page with that way back (GET .../openrouter/start-phone?port=), and
 * opens it in the browser. The person signs in on openrouter.ai; OpenRouter sends the browser to
 * http://localhost:<port>/...?code=..&nonce=..; this app reads the code and hands it to the hub
 * (POST .../openrouter/finish), which trades it for a key and keeps it. The key never reaches the
 * phone, and a code alone is useless without the secret half the hub kept.
 */
object OpenRouterPhoneConnect {
    private const val WAIT_MS = 10 * 60_000L

    /** Pure: the code and nonce from the request line "GET /path?code=..&nonce=.. HTTP/1.1", or null. */
    fun codeFrom(requestLine: String): Pair<String, String>? {
        val target = requestLine.split(' ').getOrNull(1) ?: return null
        val query = target.substringAfter('?', "")
        if (query.isEmpty()) return null
        val params = query.split('&').mapNotNull { p ->
            val i = p.indexOf('='); if (i <= 0) null else p.substring(0, i) to java.net.URLDecoder.decode(p.substring(i + 1), "UTF-8")
        }.toMap()
        val code = params["code"]?.takeIf { it.isNotBlank() } ?: return null
        val nonce = params["nonce"]?.takeIf { it.isNotBlank() } ?: return null
        return code to nonce
    }

    /** Runs the whole connect. Returns a plain line for the person: connected, or why not. */
    suspend fun connect(ctx: Context, viewModel: SettingsViewModel): String {
        // localhost may be reached as 127.0.0.1 or ::1: listen on both, same port.
        val v4 = withContext(Dispatchers.IO) { ServerSocket().apply { reuseAddress = true; bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 1) } }
        val port = v4.localPort
        val v6 = withContext(Dispatchers.IO) {
            runCatching { ServerSocket().apply { reuseAddress = true; bind(InetSocketAddress(InetAddress.getByName("::1"), port), 1) } }.getOrNull()
        }
        try {
            val start = viewModel.hub("GET", "/api/v1/setup/smart-model/openrouter/start-phone?port=$port")
                ?: return "ΠAN could not reach your hub."
            if (start.first != 200) return "Your hub could not start the OpenRouter sign in."
            val url = start.second.optString("url").takeIf { it.startsWith("https://") } ?: return "Your hub could not start the OpenRouter sign in."
            ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            val got = withTimeoutOrNull(WAIT_MS) { waitForCode(listOfNotNull(v4, v6)) }
                ?: return "The OpenRouter sign in was not finished. Try again when you are ready."
            val r = viewModel.hub("POST", "/api/v1/setup/smart-model/openrouter/finish", JSONObject().put("code", got.first).put("nonce", got.second))
                ?: return "ΠAN could not reach your hub to finish the connect."
            return if (r.first == 200) "OpenRouter is connected. Every OpenRouter model can be picked now."
            else r.second.optString("error").ifBlank { "OpenRouter did not connect. Try again." }
        } finally {
            withContext(Dispatchers.IO) { runCatching { v4.close() }; runCatching { v6?.close() } }
        }
    }

    // The first visit that brings a code, on either socket. Each visit gets a short page back.
    private suspend fun waitForCode(servers: List<ServerSocket>): Pair<String, String> = coroutineScope {
        val waits = servers.map { s -> async(Dispatchers.IO) { acceptCode(s) } }
        val got = select { waits.forEach { w -> w.onAwait { it } } }
        waits.forEach { it.cancel() }
        servers.forEach { runCatching { it.close() } }
        got
    }

    // accept() wakes every second to see whether the wait was given up (a blocked accept is not cancellable).
    private suspend fun acceptCode(s: ServerSocket): Pair<String, String> {
        s.soTimeout = 1_000
        while (true) {
            kotlin.coroutines.coroutineContext.ensureActive()
            val c: Socket = try { s.accept() } catch (_: java.net.SocketTimeoutException) { continue }
            c.use { sock ->
                sock.soTimeout = 5_000
                val line = runCatching { sock.getInputStream().bufferedReader().readLine() }.getOrNull().orEmpty()
                val got = codeFrom(line)
                val body = if (got != null) "<h2>OpenRouter sign in done.</h2><p>Go back to ΠAN.</p>" else "<h2>Waiting for OpenRouter.</h2>"
                val bytes = "<!doctype html><meta charset=\"utf-8\"><title>ΠAN</title><body style=\"font-family:sans-serif;max-width:30em;margin:3em auto\">$body</body>".toByteArray()
                runCatching {
                    sock.getOutputStream().apply {
                        write("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n".toByteArray())
                        write(bytes); flush()
                    }
                }
                if (got != null) return got
            }
        }
    }
}
