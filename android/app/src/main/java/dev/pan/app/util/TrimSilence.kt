package dev.pan.app.util

import kotlin.math.max
import kotlin.math.sqrt

/**
 * The silence taken out of a turn's sound before it goes up to the hub (the owner, Dec 1: the hub's
 * second listen seemed to add 1 to 2 s). Measured that day: the hub hears a line in about 0.26 s, but
 * sending the turn took 0.3 to 4.2 s on mobile data, and 39% of the sound sent was silence: about
 * 1.7 s before he starts on every line, the tail after he stops, and long pauses.
 *
 * Kept: 0.3 s before the first sound and after the last, and at most 0.6 s of any pause inside.
 * A line with no sound at all goes up as it was (the hub decides there were no words).
 * 16 kHz PCM16, 20 ms frames; a frame is sound when it is above 8% of the loudest frame and above
 * a floor, the same rule as the measurement.
 */
object TrimSilence {
    private const val FRAME = 320            // 20 ms at 16 kHz
    private const val EDGE_FRAMES = 15       // 0.3 s kept before and after
    private const val PAUSE_FRAMES = 30      // 0.6 s kept of a longer pause
    private const val FLOOR = 300.0

    fun trim(pcm: ShortArray): ShortArray {
        val n = pcm.size / FRAME
        if (n == 0) return pcm
        val e = DoubleArray(n) { f ->
            var s = 0.0
            for (j in f * FRAME until (f + 1) * FRAME) { val v = pcm[j].toDouble(); s += v * v }
            sqrt(s / FRAME)
        }
        val peak = e.maxOrNull() ?: return pcm
        val limit = max(FLOOR, peak * 0.08)
        val on = BooleanArray(n) { e[it] > limit }
        val first = on.indexOfFirst { it }
        if (first < 0) return pcm
        val last = on.indexOfLast { it }
        val from = max(0, first - EDGE_FRAMES)
        val to = minOf(n - 1, last + EDGE_FRAMES)
        val out = ArrayList<Int>()          // frames kept, in order
        var quiet = 0
        for (f in from..to) {
            if (on[f]) { quiet = 0; out.add(f) }
            else { quiet++; if (quiet <= PAUSE_FRAMES || f > last) out.add(f) }
        }
        if (out.size == n) return pcm
        val res = ShortArray(out.size * FRAME)
        for ((i, f) in out.withIndex()) System.arraycopy(pcm, f * FRAME, res, i * FRAME, FRAME)
        return res
    }
}
