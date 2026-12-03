package dev.pan.app.interpret

import android.util.Log
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * The other person's ΠAN, as text. Each side says the translation on the other person's device, so
 * nothing is spoken out loud in the room as a turn of its own.
 *
 * The wire is either a phone nearby (NearbyPeers: Bluetooth, both people said yes, encrypted, board
 * 1202) or, for tests, plain HTTP to service/src/evals/voicebench/peer_person.py on another machine
 * (TEST_PEER, no sign in and no encryption, so never off the owner's machines).
 */
object PeerLink {
    private const val TAG = "PeerLink"

    interface Wire {
        fun send(line: PeerLine)
        fun close()
    }

    @Volatile private var wire: Wire? = null
    val on: Boolean get() = wire != null

    /** A line from the far end. */
    @Volatile var onLine: ((PeerLine) -> Unit)? = null

    /** Use this wire (null: none). The one before is closed. */
    fun use(w: Wire?) {
        val old = wire
        wire = w
        if (old != null && old !== w) runCatching { old.close() }
        Log.i(TAG, if (w == null) "off" else "on: ${w.javaClass.simpleName}")
    }

    /** Stop only if this is still the wire in use. */
    fun drop(w: Wire) { if (wire === w) use(null) }

    /** A line the wire brought in. */
    fun heard(line: PeerLine) { onLine?.invoke(line) }

    fun start(url: String) = use(HttpWire(url.trimEnd('/')))

    fun stop() = use(null)

    /** Hand a line, or a piece of one, to the far end. */
    fun send(line: PeerLine) { wire?.send(line) }

    /** The test wire: peer_person.py's /next and /say. */
    private class HttpWire(private val base: String) : Wire {
        @Volatile private var open = true

        init {
            thread(name = "peer-link", isDaemon = true) {
                while (open) {
                    try {
                        val c = URL("$base/next").openConnection() as HttpURLConnection
                        c.connectTimeout = 3000
                        c.readTimeout = 30000
                        if (c.responseCode == 200) {
                            val j = JSONObject(c.inputStream.bufferedReader().readText())
                            if (open) heard(PeerLine(j.getString("text"), j.getString("lang")))
                        }
                        c.disconnect()
                    } catch (e: Exception) {
                        Log.w(TAG, "poll: ${e.message}")
                        Thread.sleep(1000)
                    }
                }
            }
        }

        override fun send(line: PeerLine) {
            val say = line.say ?: line.pivot ?: line.text
            thread(name = "peer-send", isDaemon = true) {
                try {
                    val c = URL("$base/say").openConnection() as HttpURLConnection
                    c.requestMethod = "POST"
                    c.doOutput = true
                    c.connectTimeout = 3000
                    c.setRequestProperty("Content-Type", "application/json")
                    c.outputStream.use { it.write(JSONObject().put("heard", line.text).put("say", say).put("final", line.final).toString().toByteArray()) }
                    c.responseCode
                    c.disconnect()
                } catch (e: Exception) {
                    Log.w(TAG, "send: ${e.message}")
                }
            }
        }

        override fun close() { open = false }
    }
}
