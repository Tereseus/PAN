package dev.pan.app.audio

import kotlin.math.max
import kotlin.math.sqrt

/**
 * Cuts a turn's sound into pieces of about a quarter second as he talks, so it can go up to the hub
 * while he is still talking (network/TurnStream.kt, board 1193). Before, the whole line went up
 * after he stopped, and that upload took 0.3 to 4.2 s on mobile data (Dec 1).
 *
 * Silence is kept the way util/TrimSilence.kt keeps it for a whole line, as far as a stream can:
 * - 0.3 s before the first sound; the silence before that never leaves the phone.
 * - 0.3 s after the last sound goes up at once. The next 0.3 s of a pause waits here and only goes
 *   up if he talks again (at most 0.6 s of any pause); past that it is dropped.
 * - tail(): the phone's VAD has just heard silence after speech, so the line has likely ended. What
 *   is waiting goes up now, marked tail, and the hub starts hearing the line. Silence after that
 *   waits here and is dropped if the line commits, so the hub has exactly what it heard.
 * - finish(): the line committed. Anything not yet sent goes up as the last piece.
 *
 * A window is sound when the VAD says speech, or when it is louder than 8% of the loudest window so
 * far and above a floor (TrimSilence's rule, which cannot know the loudest of the whole line yet).
 * 16 kHz PCM16.
 */
class TurnChunker(
    private val chunkSamples: Int = CHUNK_SAMPLES,
    private val emit: (Chunk) -> Unit,
) {
    class Chunk(val seq: Int, val pcm: ShortArray, val tail: Boolean)

    companion object {
        const val CHUNK_SAMPLES = 4000      // 250 ms
        const val EDGE_SAMPLES = 4800       // 0.3 s before the first sound and after the last
        const val PAUSE_SAMPLES = 9600      // 0.6 s kept of a longer pause
        private const val FLOOR = 300.0
        private const val SHARE = 0.08
    }

    /** Pieces handed out so far. */
    var count = 0
        private set

    private var peak = 0.0
    private var started = false
    private val lead = ArrayDeque<ShortArray>()
    private var leadLen = 0
    private var buf = ShortArray(chunkSamples * 2)
    private var bufLen = 0
    private val held = ArrayList<ShortArray>()
    private var quiet = 0          // samples of the current pause so far
    private var tailed = false     // tail() since the last sound

    /** True once any sound has been heard: until then nothing has gone up. */
    val heardSound: Boolean get() = started

    fun add(w: ShortArray, vad: Boolean) {
        if (w.isEmpty()) return
        var s = 0.0
        for (v in w) { val d = v.toDouble(); s += d * d }
        val rms = sqrt(s / w.size)
        if (rms > peak) peak = rms
        val sound = vad || rms > max(FLOOR, peak * SHARE)
        if (!started) {
            if (!sound) {
                lead.addLast(w)
                leadLen += w.size
                while (lead.isNotEmpty() && leadLen - lead.first().size >= EDGE_SAMPLES) leadLen -= lead.removeFirst().size
                return
            }
            started = true
            var skip = max(0, leadLen - EDGE_SAMPLES)
            for (x in lead) {
                if (skip >= x.size) { skip -= x.size; continue }
                append(if (skip > 0) x.copyOfRange(skip, x.size) else x)
                skip = 0
            }
            lead.clear()
            leadLen = 0
            append(w)
            return
        }
        if (sound) {
            for (x in held) append(x)
            held.clear()
            quiet = 0
            tailed = false
            append(w)
            return
        }
        val before = quiet
        quiet += w.size
        when {
            !tailed && before < EDGE_SAMPLES -> append(w)
            before < PAUSE_SAMPLES -> held.add(w)
            else -> {}   // past 0.6 s of pause: never sent
        }
    }

    /** The VAD heard silence after speech: send what is here, marked tail. Once per pause. */
    fun tail() {
        if (!started || tailed) return
        tailed = true
        send(tail = true)
    }

    /** The line committed: the last piece goes up. Returns how many pieces the stream has. */
    fun finish(): Int {
        if (started && bufLen > 0) send(tail = true)
        held.clear()
        return count
    }

    private fun append(w: ShortArray) {
        if (bufLen + w.size > buf.size) buf = buf.copyOf(max(buf.size * 2, bufLen + w.size))
        System.arraycopy(w, 0, buf, bufLen, w.size)
        bufLen += w.size
        if (bufLen >= chunkSamples) send(tail = false)
    }

    private fun send(tail: Boolean) {
        val pcm = buf.copyOf(bufLen)
        bufLen = 0
        emit(Chunk(count++, pcm, tail))
    }
}
