package dev.pan.app.vpn

import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.Inet6Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.net.URLDecoder
import java.security.MessageDigest
import java.security.Principal
import java.security.PrivateKey
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.Base64
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLEngine
import javax.net.ssl.SSLSocket
import javax.net.ssl.X509ExtendedKeyManager
import javax.net.ssl.X509ExtendedTrustManager
import org.json.JSONObject

/**
 * The HTTPS link's working parts, with nothing from Android in them so a desktop test can run
 * them against a real hub (HttpsLinkCoreTest). The hub's side is pan-link/tls.go.
 *
 * TLS 1.3 over TCP straight to the person's own hub, on its high port, IPv6 first. The hub's
 * certificate is trusted only by its pin (SHA-256 of its public key, from the pairing code),
 * and this device shows its own certificate, whose pin is how the hub knows it. No domain
 * name: it connects to the bare address, so no name goes out in the handshake.
 */
object HttpsLinkCore {

    /** What a pairing code (pan://pair?...) holds for the HTTPS link. */
    data class Code(
        val secret: String,
        val endpoints: List<String>,
        val expires: Long,
        val hubName: String,
        val hubPin: String,
        val port: Int,
    )

    /** The pin pan-link uses: base64url, no padding, of SHA-256 over the public key (SPKI). */
    fun pinOf(cert: X509Certificate): String =
        Base64.getUrlEncoder().withoutPadding().encodeToString(
            MessageDigest.getInstance("SHA-256").digest(cert.publicKey.encoded))

    fun parseCode(text: String): Code {
        val u = runCatching { URI(text.trim()) }.getOrNull()
        require(u != null && u.scheme == "pan" && u.host == "pair") { "That is not a ΠAN pairing code." }
        val q = (u.rawQuery ?: "").split("&").filter { it.contains("=") }.associate {
            val (k, v) = it.split("=", limit = 2)
            k to URLDecoder.decode(v, "UTF-8")
        }
        require(q["v"] == "1") { "This pairing code is from a newer ΠAN. Update the app." }
        val pin = q["tc"].orEmpty()
        val port = q["tp"]?.toIntOrNull() ?: 0
        require(pin.length == 43 && port in 1..65535) {
            "This pairing code is from a computer without the HTTPS link. Update ΠAN on the computer."
        }
        val eps = q["e"].orEmpty().split(",").map { it.trim() }.filter { it.isNotEmpty() }
        require(eps.isNotEmpty()) { "This pairing code has no address for your computer." }
        return Code(
            secret = q["k"].orEmpty().also { require(it.isNotEmpty()) { "This pairing code is broken." } },
            endpoints = eps,
            expires = q["x"]?.toLongOrNull() ?: 0L,
            hubName = q["n"].orEmpty(),
            hubPin = pin,
            port = port,
        )
    }

    /** The host part of "192.0.2.1:41720" or "[2001:db8::5]:41720". */
    private fun hostOf(ep: String): String =
        if (ep.startsWith("[")) ep.substring(1, ep.indexOf(']')) else ep.substringBeforeLast(':')

    /**
     * The addresses to try on the HTTPS port: the hub's addresses (as WireGuard knows them),
     * IPv6 first, each once. Literal addresses only, so no lookup happens.
     */
    fun addrs(endpoints: List<String>, port: Int): List<InetSocketAddress> {
        val seen = LinkedHashSet<String>()
        endpoints.map(::hostOf).filter { it.isNotEmpty() }.forEach { seen.add(it) }
        val all = seen.mapNotNull { h -> runCatching { InetAddress.getByName(h) }.getOrNull() }
        return (all.filterIsInstance<Inet6Address>() + all.filter { it !is Inet6Address })
            .map { InetSocketAddress(it, port) }
    }

    /**
     * [addrs] for the newest addresses first ([fresh], as the hub last gave them, or the
     * address record), then older ones it has used before ([old]): after the home's IPv6
     * prefix changes, the new addresses are tried before the stale ones.
     */
    fun addrsNewestFirst(fresh: List<String>, old: List<String>, port: Int): List<InetSocketAddress> =
        (addrs(fresh, port) + addrs(old, port)).distinct()

    /** The pin of the hub certificate a connection showed. */
    fun peerPin(s: SSLSocket): String = pinOf(s.session.peerCertificates[0] as X509Certificate)

    /** "local" for a home address, "internet" otherwise, as pan-link's status says it. */
    fun pathOf(a: InetSocketAddress?): String {
        val ip = a?.address ?: return ""
        val ula = ip is Inet6Address && (ip.address[0].toInt() and 0xfe) == 0xfc
        return if (ip.isSiteLocalAddress || ip.isLinkLocalAddress || ip.isLoopbackAddress || ula) "local" else "internet"
    }

    /** TLS 1.3 with this device's key, trusting only the hub with [hubPin]. */
    fun context(key: PrivateKey, chain: Array<X509Certificate>, hubPin: String): SSLContext =
        context(key, chain, listOf(hubPin))

    /**
     * TLS 1.3 with this device's key, trusting the hub with any of [hubPins]: during a hub
     * certificate rotation (pan-link tlsrotate.go) the current pin and the next.
     */
    fun context(key: PrivateKey, chain: Array<X509Certificate>, hubPins: List<String>): SSLContext {
        val pins = hubPins.filter { it.isNotEmpty() }.toSet()
        val km = object : X509ExtendedKeyManager() {
            override fun getClientAliases(keyType: String?, issuers: Array<out Principal>?) = arrayOf("pan")
            override fun chooseClientAlias(keyType: Array<out String>?, issuers: Array<out Principal>?, socket: Socket?) = "pan"
            override fun chooseEngineClientAlias(keyType: Array<out String>?, issuers: Array<out Principal>?, engine: SSLEngine?) = "pan"
            override fun getServerAliases(keyType: String?, issuers: Array<out Principal>?): Array<String>? = null
            override fun chooseServerAlias(keyType: String?, issuers: Array<out Principal>?, socket: Socket?): String? = null
            override fun getCertificateChain(alias: String?) = chain
            override fun getPrivateKey(alias: String?) = key
        }
        val tm = object : X509ExtendedTrustManager() {
            private fun check(chain: Array<out X509Certificate>?) {
                if (chain.isNullOrEmpty() || pinOf(chain[0]) !in pins) {
                    throw CertificateException("not the paired computer")
                }
            }
            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) = check(chain)
            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?, socket: Socket?) = check(chain)
            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?, engine: SSLEngine?) = check(chain)
            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) = throw CertificateException("client side only")
            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?, socket: Socket?) = throw CertificateException("client side only")
            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?, engine: SSLEngine?) = throw CertificateException("client side only")
            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        }
        return SSLContext.getInstance("TLSv1.3").apply { init(arrayOf(km), arrayOf(tm), null) }
    }

    /** How long each address waits after the one before it, in a dial (the way browsers race). */
    const val STAGGER_MS = 250L

    /**
     * Connects to the first address that answers, [first] before the rest. Each address starts
     * [STAGGER_MS] after the one before, so a dead address (a stale IPv6 prefix, say) costs a
     * quarter of a second, not a whole time limit. The handshake is done before it returns, so
     * a wrong hub fails here. The other attempts are closed.
     */
    fun dial(ctx: SSLContext, addrs: List<InetSocketAddress>, first: InetSocketAddress? = null, timeoutMs: Int = 3_000): Pair<SSLSocket, InetSocketAddress> {
        val order = (listOfNotNull(first) + addrs).distinct()
        if (order.isEmpty()) throw java.io.IOException("could not reach the computer over HTTPS: no address for it")
        class Try(val s: SSLSocket?, val a: InetSocketAddress, val e: Exception?)
        val results = java.util.concurrent.LinkedBlockingQueue<Try>()
        val won = java.util.concurrent.atomic.AtomicBoolean(false)
        order.forEachIndexed { i, a ->
            Thread({
                if (i > 0) {
                    try { Thread.sleep(i * STAGGER_MS) } catch (_: InterruptedException) {}
                    if (won.get()) { results.add(Try(null, a, null)); return@Thread }
                }
                val raw = Socket()
                try {
                    raw.connect(a, timeoutMs)
                    raw.soTimeout = timeoutMs * 3
                    raw.tcpNoDelay = true
                    // The bare address as the "host": no name is sent in the handshake.
                    val s = ctx.socketFactory.createSocket(raw, a.address.hostAddress, a.port, true) as SSLSocket
                    s.enabledProtocols = arrayOf("TLSv1.3")
                    s.startHandshake()
                    s.soTimeout = 0
                    if (won.compareAndSet(false, true)) results.add(Try(s, a, null))
                    else { runCatching { s.close() }; results.add(Try(null, a, null)) }
                } catch (e: Exception) {
                    runCatching { raw.close() }
                    results.add(Try(null, a, e))
                }
            }, "PanHttpsDial").apply { isDaemon = true }.start()
        }
        val deadline = System.currentTimeMillis() + order.size * STAGGER_MS + timeoutMs * 4L
        var last: Exception? = null
        repeat(order.size) {
            val left = deadline - System.currentTimeMillis()
            val r = (if (left > 0) results.poll(left, java.util.concurrent.TimeUnit.MILLISECONDS) else null)
                ?: run { won.set(true); throw java.io.IOException("could not reach the computer over HTTPS: no answer in time", last) }
            if (r.s != null) return r.s to r.a
            if (r.e != null) last = r.e
        }
        throw java.io.IOException("could not reach the computer over HTTPS" + (last?.message?.let { ": $it" } ?: ""), last)
    }

    /** One HTTP/1.1 request on [s], then closes it. Returns the status and the body. */
    fun request(s: SSLSocket, method: String, path: String, body: String? = null): Pair<Int, String> {
        s.use {
            s.soTimeout = 15_000
            val b = body?.toByteArray() ?: ByteArray(0)
            val head = buildString {
                append("$method $path HTTP/1.1\r\nHost: pan\r\nConnection: close\r\n")
                if (body != null) append("Content-Type: application/json\r\nContent-Length: ${b.size}\r\n")
                append("\r\n")
            }
            s.outputStream.write(head.toByteArray() + b)
            s.outputStream.flush()
            val raw = readAll(s.inputStream)
            val text = String(raw, Charsets.UTF_8)
            val split = text.indexOf("\r\n\r\n")
            if (split < 0) throw java.io.IOException("no answer")
            val headers = text.substring(0, split)
            val status = headers.substringBefore("\r\n").split(" ").getOrNull(1)?.toIntOrNull() ?: 0
            var rest = text.substring(split + 4)
            if (headers.lowercase().contains("transfer-encoding: chunked")) rest = dechunk(rest)
            return status to rest
        }
    }

    private fun readAll(i: InputStream): ByteArray {
        val out = ByteArrayOutputStream()
        val buf = ByteArray(8192)
        while (out.size() < 1_000_000) {
            val n = try { i.read(buf) } catch (_: java.net.SocketException) { -1 }
            if (n < 0) break
            out.write(buf, 0, n)
        }
        return out.toByteArray()
    }

    private fun dechunk(s: String): String {
        val out = StringBuilder()
        var i = 0
        while (i < s.length) {
            val eol = s.indexOf("\r\n", i).takeIf { it >= 0 } ?: break
            val n = s.substring(i, eol).substringBefore(';').trim().toIntOrNull(16) ?: break
            if (n == 0) break
            out.append(s, eol + 2, minOf(s.length, eol + 2 + n))
            i = eol + 2 + n + 2
        }
        return out.toString()
    }

    /**
     * Pairs over HTTPS with the code's secret: no WireGuard is needed or used. Returns the
     * hub's answer (device_id, name) with the code's hub pin, port, addresses and name added:
     * everything the link needs after.
     */
    fun pair(code: Code, ctx: SSLContext, name: String, nowSeconds: Long = System.currentTimeMillis() / 1000): JSONObject {
        if (code.expires in 1 until nowSeconds) throw IllegalStateException("This pairing code has expired. Make a new one on the computer.")
        val (s, _) = dial(ctx, addrs(code.endpoints, code.port), timeoutMs = 5_000)
        val (status, body) = request(s, "POST", "/.pan-link/tls-finish",
            JSONObject().put("one_time_secret", code.secret).put("name", name).toString())
        val j = runCatching { JSONObject(body) }.getOrDefault(JSONObject())
        if (status != 200 || j.optString("device_id").isEmpty()) {
            throw IllegalStateException("The computer refused pairing: " + j.optString("error").ifEmpty { "answer $status" })
        }
        val out = JSONObject()
            .put("device_id", j.getString("device_id"))
            .put("name", j.optString("name"))
            .put("hub_name", code.hubName)
            .put("hub_pin", code.hubPin)
            .put("port", code.port)
            .put("endpoints", org.json.JSONArray(code.endpoints))
        // The address record's keys (pan-link record.go), for finding the hub after it moves.
        j.optJSONObject("record")?.let { r ->
            if (r.optString("key").isNotEmpty()) out.put("record_key", r.optString("key")).put("record_secret", r.optString("secret"))
        }
        return out
    }

    /**
     * The local port: plain connections from the app go to the hub inside TLS, one TLS
     * connection each. The address that answered last is tried first; when it fails, all are.
     */
    class Proxy(
        private val ctx: () -> SSLContext,
        private val addrs: () -> List<InetSocketAddress>,
        private val log: (String) -> Unit = {},
        /** Hears the pin each connection's hub showed (a rotated certificate shows the next pin). */
        private val onPin: (String) -> Unit = {},
    ) {
        @Volatile var last: InetSocketAddress? = null
            private set
        /** When a TLS connection to the hub last worked (System.currentTimeMillis), 0 never. */
        @Volatile var lastOkAt = 0L
            private set
        @Volatile var lastError = ""
            private set
        private var server: ServerSocket? = null

        val port: Int get() = server?.localPort ?: 0

        @Synchronized
        fun start(): Int {
            server?.let { if (!it.isClosed) return it.localPort }
            val ss = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
            server = ss
            Thread({
                while (!ss.isClosed) {
                    val c = try { ss.accept() } catch (_: Exception) { break }
                    Thread({ pipe(c) }, "PanHttpsPipe").apply { isDaemon = true }.start()
                }
            }, "PanHttpsAccept").apply { isDaemon = true }.start()
            return ss.localPort
        }

        @Synchronized
        fun stop() {
            runCatching { server?.close() }
            server = null
        }

        /** A fresh connection to the hub, for the pipe and for the liveness check. */
        fun connect(): SSLSocket {
            try {
                val (s, a) = dial(ctx(), addrs(), last)
                if (a != last) log("https link via ${a.address.hostAddress} (${pathOf(a)})")
                runCatching { onPin(peerPin(s)) }
                last = a
                lastOkAt = System.currentTimeMillis()
                lastError = ""
                return s
            } catch (e: Exception) {
                lastError = e.message ?: "failed"
                throw e
            }
        }

        /** Asks the hub whether it still knows this device (GET /.pan-link/ping). */
        fun ping(): Boolean = runCatching {
            val (status, body) = request(connect(), "GET", "/.pan-link/ping")
            status == 200 && JSONObject(body).optBoolean("paired")
        }.getOrDefault(false)

        /** The network changed: forget which address worked. */
        fun networkChanged() { last = null }

        /** The connections piped now, local and hub side. */
        private val open = java.util.concurrent.ConcurrentHashMap.newKeySet<Socket>()

        /**
         * Closes every piped connection: after this phone's key changed, a kept connection would
         * still carry the old key, which the hub no longer knows. The app's next request connects
         * again with the new one.
         */
        fun dropConnections() {
            open.toList().forEach { runCatching { it.close() } }
            open.clear()
        }

        private fun pipe(c: Socket) {
            val hub = try { connect() } catch (_: Exception) { runCatching { c.close() }; return }
            open.add(c)
            open.add(hub)
            c.tcpNoDelay = true
            val up = Thread({
                try { c.getInputStream().copyTo(hub.outputStream) } catch (_: Exception) {}
                // Half close where TLS allows it, so a reply still comes back; else close both.
                runCatching { hub.shutdownOutput() }.onFailure { runCatching { hub.close() } }
            }, "PanHttpsUp").apply { isDaemon = true; start() }
            try { hub.inputStream.copyTo(c.getOutputStream()) } catch (_: Exception) {}
            runCatching { c.close() }
            runCatching { hub.close() }
            open.remove(c)
            open.remove(hub)
            up.join(1_000)
        }
    }
}
