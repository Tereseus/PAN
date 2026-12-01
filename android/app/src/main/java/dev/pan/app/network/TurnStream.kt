package dev.pan.app.network

import android.os.SystemClock
import android.util.Log
import dev.pan.app.audio.TurnChunker
import dev.pan.app.util.Constants
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject
import java.io.IOException

/**
 * The turn's sound goes up to the hub while he talks (board 1193). Measured Dec 1: sending the whole
 * line after he stopped took 0.3 to 4.2 s on mobile data, the biggest single wait in a turn, while
 * the hub needs about 0.26 s to hear it.
 *
 * The recogniser (stt/SherpaStreamingStt.kt) feeds every window it hears for the turn; TurnChunker
 * cuts the pieces and keeps the silence out; each piece goes up at once over the same link as every
 * other request: POST /api/v1/voice/audio-chunk { id, seq, ulaw, tail }. The device is the request's
 * own X-Device-Id. When the line commits, the turn carries audio_stream_id and audio_stream_chunks
 * in place of audio_ulaw (PanServerClient.askPanStream).
 *
 * Falls back to sending the sound with the turn, as before, when: a piece failed or was refused,
 * the hub says it does not have the whole stream (409), there is no hub (then nothing streams for
 * 30 s), the hub has no such endpoint or the device is not the owner's (nothing streams for 10 min),
 * or the turn is a bench turn. A turn that never commits is dropped at the hub; the hub forgets an
 * unused stream after 60 s anyway.
 *
 * feed, tail, commit, abandon and spoil run on the recogniser's read loop only.
 */
object TurnStream {
    private const val TAG = "TurnStream"
    private const val ENDPOINT = "/api/v1/voice/audio-chunk"
    private const val OFF_AFTER_FAILURE_MS = 30_000L
    private const val OFF_WHEN_REFUSED_MS = 600_000L

    /** Set by PanServerClient: the app's own client, which points every request at the hub. */
    @Volatile var client: OkHttpClient? = null

    @Volatile private var offUntil = 0L

    private class Open(val id: String) {
        @Volatile var failed = false
        val acks = ArrayList<CompletableDeferred<Boolean>>()
        val chunker = TurnChunker { send(this, it) }
    }

    /** A committed line's stream: its id, how many pieces, and whether they all got there. */
    class Ticket internal constructor(
        val id: String,
        val chunks: Int,
        private val acks: List<CompletableDeferred<Boolean>>,
        private val failed: () -> Boolean,
    ) {
        /**
         * False when a piece failed. Waits up to [waitMs] for pieces still on their way; any still
         * going after that is fine: the hub waits for them, and says so (409) if they never come.
         */
        suspend fun allUp(waitMs: Long): Boolean {
            if (failed()) return false
            withTimeoutOrNull(waitMs) { acks.forEach { it.await() } }
            return !failed()
        }
    }

    @Volatile private var cur: Open? = null

    private fun allowed(): Boolean =
        client != null && SystemClock.elapsedRealtime() >= offUntil && !dev.pan.app.debug.TestAudio.active

    /** One window of the turn's sound. [turnStart]: the first window of a new turn. */
    fun feed(pcm: FloatArray, vad: Boolean, turnStart: Boolean) {
        if (turnStart) {
            abandon()
            if (allowed()) cur = Open(newId())
        }
        val o = cur ?: return
        o.chunker.add(ShortArray(pcm.size) { i -> (pcm[i].coerceIn(-1f, 1f) * 32767f).toInt().toShort() }, vad)
    }

    /** The VAD heard silence after speech: the hub can start hearing the line. */
    fun tail() { cur?.chunker?.tail() }

    /** This turn's sound is not going to the hub whole (interpreting): stop streaming it. */
    fun spoil() = abandon()

    /** The line committed with its sound. Null when nothing streamed or a piece already failed. */
    fun commit(): Ticket? {
        val o = cur ?: return null
        cur = null
        val n = o.chunker.finish()
        if (n == 0) return null
        if (o.failed) { dropAt(o.id); return null }
        return Ticket(o.id, n, o.acks.toList()) { o.failed }
    }

    /** The sound did not become a turn sent with its sound: the hub drops what it has. */
    fun abandon() {
        val o = cur ?: return
        cur = null
        if (o.chunker.count > 0) dropAt(o.id)
    }

    /** A committed stream the turn did not use after all (joined to the line before, bench). */
    fun drop(t: Ticket) = dropAt(t.id)

    private fun newId(): String =
        java.lang.Long.toString(System.currentTimeMillis(), 36) + "-" + java.lang.Long.toString((Math.random() * 1e12).toLong(), 36)

    private fun request(json: JSONObject): Request = Request.Builder()
        .url("${Constants.PLACEHOLDER_BASE_URL}$ENDPOINT")
        .post(json.toString().toRequestBody("application/json".toMediaType()))
        .build()

    private fun send(o: Open, c: TurnChunker.Chunk) {
        val ack = CompletableDeferred<Boolean>()
        o.acks.add(ack)
        val http = client
        if (o.failed || http == null) { o.failed = true; ack.complete(false); return }
        val json = JSONObject().put("id", o.id).put("seq", c.seq)
            .put("ulaw", android.util.Base64.encodeToString(dev.pan.app.util.Ulaw.encode(c.pcm), android.util.Base64.NO_WRAP))
        if (c.tail) json.put("tail", true)
        http.newCall(request(json)).enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (!o.failed) Log.w(TAG, "piece ${c.seq} of ${o.id} failed: ${e.message}; the turn sends its sound itself")
                o.failed = true
                offUntil = SystemClock.elapsedRealtime() + OFF_AFTER_FAILURE_MS
                ack.complete(false)
            }
            override fun onResponse(call: Call, response: Response) {
                // The hub's own answer, not just any 200: a hub without this endpoint may answer
                // with a page, and then the turn would name a stream nobody kept.
                val answer = runCatching { response.body?.string().orEmpty() }.getOrDefault("")
                val ok = response.isSuccessful && runCatching { JSONObject(answer).optBoolean("ok") }.getOrDefault(false)
                if (!ok) {
                    if (!o.failed) Log.w(TAG, "piece ${c.seq} of ${o.id} refused (${response.code}); the turn sends its sound itself")
                    o.failed = true
                    // No such endpoint (an older hub) or not the owner's device: stop asking for a while.
                    if (response.code == 404 || response.code == 403 || response.isSuccessful) offUntil = SystemClock.elapsedRealtime() + OFF_WHEN_REFUSED_MS
                    else if (response.code != 413) offUntil = SystemClock.elapsedRealtime() + OFF_AFTER_FAILURE_MS
                }
                response.close()
                ack.complete(ok)
            }
        })
    }

    private fun dropAt(id: String) {
        val http = client ?: return
        http.newCall(request(JSONObject().put("id", id).put("drop", true))).enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {}
            override fun onResponse(call: Call, response: Response) { response.close() }
        })
    }
}
