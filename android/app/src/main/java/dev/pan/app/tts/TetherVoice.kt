package dev.pan.app.tts

import android.content.Context
import android.net.ConnectivityManager
import android.os.SystemClock
import android.util.Log
import com.k2fsa.sherpa.onnx.GeneratedAudio
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * ΠAN's voice over the USB cable between his phone and his car's screen (board 1225, Dec 4 2026).
 * The car's screen builds the voice at 2.2 to 3.5 s a sentence (a slow Qualcomm chip); the phone
 * builds the same sentence in about 0.5 s. His car's Bluetooth would not pair, but the car's
 * internet comes from the phone by USB tethering, so the two share a cable network.
 *
 * Phone: while it tethers by USB it listens on its address on that cable only (never Wi-Fi or
 * mobile data), builds each line it is sent with its own voice and sends the sound back. Each ask
 * must carry the key the hub gave both devices (car-seat.js).
 * Car screen: when the hub names a phone (voice_from), each line's sound is asked from it before
 * building it here (PiperTtsEngine.remoteBuilder). No answer within a few seconds, and the screen
 * builds the line itself and leaves the phone alone for a while.
 *
 * The wire: POST /build, header X-Pan-Key, body {"text","lang","sid"}; the answer is the samples as
 * 16 bit little endian PCM, one channel, the rate in the X-Rate header.
 */
object TetherVoice {
    private const val TAG = "TetherVoice"
    const val PORT = 7796
    private const val MAX_BODY = 8_000

    // ── Phone side ────────────────────────────────────────────────────────────

    /**
     * This phone's IPv4 address on a network it shares out to a car screen, or null. The USB cable
     * first; else a network the phone hosts itself, its Wi-Fi hotspot (Dec 6: the car was on the
     * phone's hotspot, not the cable, so the phone built nothing and every sentence waited 2.3 s on
     * the car's chip). A hosted network is an up interface with a private address that carries none
     * of the phone's own networks (Wi-Fi it joined, mobile data, its VPN): what Android hands out by
     * tethering. Never Wi-Fi the phone joined or mobile data.
     */
    fun cableAddress(ctx: Context? = null): Inet4Address? = try {
        val up = NetworkInterface.getNetworkInterfaces()?.toList().orEmpty().filter { it.isUp && !it.isLoopback }
        fun privateV4(i: NetworkInterface) = i.inetAddresses.toList().filterIsInstance<Inet4Address>().firstOrNull { it.isSiteLocalAddress }
        up.filter { USB_IFACE.containsMatchIn(it.name) }.firstNotNullOfOrNull { privateV4(it) }
            ?: ctx?.let { c ->
                val cm = c.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                @Suppress("DEPRECATION")
                val own: Set<String> = cm?.allNetworks.orEmpty().mapNotNull { n -> cm?.getLinkProperties(n)?.interfaceName }.toSet()
                if (cm == null) null
                else up.filter { it.name !in own && !it.isVirtual && !it.isPointToPoint && !NOT_SHARED.containsMatchIn(it.name) }.firstNotNullOfOrNull { privateV4(it) }
            }
    } catch (_: Exception) { null }

    // rndis0 (older phones), ncm0 / usb0 (newer ones, the Pixel's tethering is NCM).
    private val USB_IFACE = Regex("^(rndis|ncm|usb)\\d")
    // Interfaces that are the phone's own plumbing, never a network it hands out.
    private val NOT_SHARED = Regex("^(tun|dummy|rmnet|ccmni|ifb|ip6tnl|sit|clat|v4-)")

    @Volatile private var server: ServerSocket? = null
    @Volatile private var serverAddr: InetAddress? = null
    @Volatile var key: String? = null

    /**
     * Keep the line builder listening on the cable while there is one, and closed when there is
     * not. Called with every ask to the hub. Returns "address:port" to report, or null.
     */
    fun keepServing(piper: PiperTtsEngine, ctx: Context? = null, log: (String) -> Unit): String? {
        if (testing) return null
        val addr = cableAddress(ctx)
        val open = server
        if (addr == null) {
            if (open != null) { runCatching { open.close() }; server = null; serverAddr = null; log("Car cable: no cable or hotspot shared now, the line builder is closed") }
            return null
        }
        if (open != null && !open.isClosed && serverAddr == addr) return "${addr.hostAddress}:$PORT"
        runCatching { open?.close() }
        return try {
            val s = ServerSocket()
            s.reuseAddress = true
            s.bind(InetSocketAddress(addr, PORT))
            server = s; serverAddr = addr
            Thread({ serve(s, piper) }, "pan-tether-voice").apply { isDaemon = true }.start()
            log("Car cable: building lines for the car at ${addr.hostAddress}:$PORT")
            "${addr.hostAddress}:$PORT"
        } catch (e: Exception) {
            log("Car cable: cannot listen at ${addr.hostAddress}:$PORT: ${e.message}")
            null
        }
    }

    /** Debug builds only (TEST_CABLE): the same builder on 127.0.0.1, to try the whole loop on one phone. */
    @Volatile var testing = false
    fun serveLoopbackForTest(piper: PiperTtsEngine): Boolean = try {
        testing = true
        runCatching { server?.close() }
        val s = ServerSocket()
        s.reuseAddress = true
        s.bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), PORT))
        server = s; serverAddr = s.inetAddress
        Thread({ serve(s, piper) }, "pan-tether-voice").apply { isDaemon = true }.start()
        true
    } catch (_: Exception) { false }

    /** Debug builds only: forget a phone found down, so the next test asks it again. */
    fun forgetDown() { downUntil = 0L }

    private fun serve(s: ServerSocket, piper: PiperTtsEngine) {
        while (!s.isClosed) {
            val c = try { s.accept() } catch (_: Exception) { break }
            // One line at a time: the voice builds one at a time anyway.
            try { c.use { answer(it, piper) } } catch (e: Exception) { Log.w(TAG, "line failed: ${e.message}") }
        }
    }

    private fun answer(c: Socket, piper: PiperTtsEngine) {
        c.soTimeout = 5_000
        val input = BufferedInputStream(c.getInputStream())
        val head = readHead(input) ?: return reply(c, 400, "bad request")
        val lines = head.split("\r\n")
        if (!lines.first().startsWith("POST /build ")) return reply(c, 404, "not here")
        val headers = lines.drop(1).mapNotNull { l -> l.indexOf(':').takeIf { it > 0 }?.let { l.substring(0, it).trim().lowercase() to l.substring(it + 1).trim() } }.toMap()
        val want = key
        if (want.isNullOrEmpty() || headers["x-pan-key"] != want) return reply(c, 403, "wrong key")
        val len = headers["content-length"]?.toIntOrNull() ?: return reply(c, 411, "length needed")
        if (len <= 0 || len > MAX_BODY) return reply(c, 413, "too long")
        val body = ByteArray(len)
        var got = 0
        while (got < len) { val n = input.read(body, got, len - got); if (n < 0) break; got += n }
        val j = try { JSONObject(String(body, 0, got, Charsets.UTF_8)) } catch (_: Exception) { return reply(c, 400, "bad json") }
        val text = j.optString("text").take(600)
        if (text.isBlank()) return reply(c, 400, "no text")
        val lang = j.optString("lang").takeIf { it.isNotBlank() && it.length <= 5 }
        val sid = if (j.has("sid") && !j.isNull("sid")) j.optInt("sid") else null
        val t0 = SystemClock.elapsedRealtime()
        val audio = runBlocking { piper.buildForOther(text, lang, sid) } ?: return reply(c, 503, "voice not loaded")
        val pcm = toPcm16(audio.samples)
        val out = c.getOutputStream()
        out.write(("HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nX-Rate: ${audio.sampleRate}\r\n" +
            "X-Build-Ms: ${SystemClock.elapsedRealtime() - t0}\r\nContent-Length: ${pcm.size}\r\nConnection: close\r\n\r\n").toByteArray())
        out.write(pcm)
        out.flush()
    }

    private fun readHead(input: InputStream): String? {
        val b = ByteArrayOutputStream()
        var last4 = 0
        while (b.size() < 4096) {
            val x = input.read()
            if (x < 0) return null
            b.write(x)
            last4 = (last4 shl 8) or x
            if (last4 == 0x0D0A0D0A) return b.toString(Charsets.ISO_8859_1.name())
        }
        return null
    }

    private fun reply(c: Socket, code: Int, msg: String) {
        val body = msg.toByteArray()
        c.getOutputStream().apply {
            write("HTTP/1.1 $code $msg\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n".toByteArray())
            write(body); flush()
        }
    }

    fun toPcm16(x: FloatArray): ByteArray {
        val bb = ByteBuffer.allocate(x.size * 2).order(ByteOrder.LITTLE_ENDIAN)
        for (v in x) bb.putShort((v.coerceIn(-1f, 1f) * 32767f).toInt().toShort())
        return bb.array()
    }

    fun fromPcm16(b: ByteArray): FloatArray {
        val bb = ByteBuffer.wrap(b).order(ByteOrder.LITTLE_ENDIAN)
        return FloatArray(b.size / 2) { bb.short / 32768f }
    }

    // ── Car screen side ──────────────────────────────────────────────────────

    @Volatile private var downUntil = 0L

    /**
     * The sound of one line from the phone at [base] ("http://address:port"), or null: no answer
     * within the time, a wrong key, or the phone was found down in the last 30 s.
     */
    fun fetch(base: String, key: String, text: String, lang: String?, sid: Int?, log: (String) -> Unit): GeneratedAudio? {
        if (SystemClock.elapsedRealtime() < downUntil) return null
        val t0 = SystemClock.elapsedRealtime()
        return try {
            val c = URL("$base/build").openConnection() as HttpURLConnection
            c.connectTimeout = 500
            c.readTimeout = 4_000
            c.requestMethod = "POST"
            c.doOutput = true
            c.setRequestProperty("Content-Type", "application/json")
            c.setRequestProperty("X-Pan-Key", key)
            val body = JSONObject().put("text", text).apply { if (lang != null) put("lang", lang); if (sid != null) put("sid", sid) }.toString().toByteArray()
            c.setFixedLengthStreamingMode(body.size)
            c.outputStream.use { it.write(body) }
            if (c.responseCode != 200) { c.disconnect(); throw IllegalStateException("answered ${c.responseCode}") }
            val rate = c.getHeaderField("X-Rate")?.toIntOrNull() ?: throw IllegalStateException("no rate")
            val built = c.getHeaderField("X-Build-Ms")
            val pcm = c.inputStream.use { it.readBytes() }
            c.disconnect()
            Log.i(TAG, "line from the phone: built ${built} ms, here in ${SystemClock.elapsedRealtime() - t0} ms, ${pcm.size / 2} samples")
            GeneratedAudio(fromPcm16(pcm), rate)
        } catch (e: Exception) {
            Log.w(TAG, "fetch failed on ${Thread.currentThread().name}", e)
            downUntil = SystemClock.elapsedRealtime() + 30_000
            log("Car cable: the phone did not build a line (${e.javaClass.simpleName}: ${e.message}), building here for 30 s")
            null
        }
    }
}
