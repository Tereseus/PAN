package dev.pan.app.tts

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.sqrt
import kotlin.math.tan
import kotlin.math.tanh

/**
 * One loudness for every line on every speaker (board 1384). The owner, Dec 11: "an auto measurement
 * ... so it can be consistent, whether it's on the phone, on the pendant, on the car".
 *
 * Before: each line was lifted to a fixed PEAK (0.95). Peak says little about how loud speech sounds:
 * a line with one sharp plosive got less gain than a soft one, and the phone path then drove it through
 * tanh while the car path did not, so the same line sounded louder on the phone than in the car.
 *
 * Now: the line's loudness is measured the way broadcasters do (ITU-R BS.1770: K-weighting, 400 ms
 * blocks, gated at -70 LUFS and 10 LU below the line), set to [TARGET_LUFS], and only the peaks above
 * [KNEE] are rounded off below [CEILING]. The same on every path; the car's de-esser runs before it.
 * Coefficients for any sample rate as in libebur128 (MIT).
 */
object Loudness {
    // -13: what the phone path played at before (bench Dec 11, 10 lines: -12.9 mean by peak and tanh),
    // so his phone stays as loud and the car (-17.3 before) comes up to it.
    const val TARGET_LUFS = -13.0
    /** A one word line ("Right.") comes out of the voice far quieter; 8x left it 5 dB short. */
    const val MAX_GAIN = 16f
    const val KNEE = 0.80f
    const val CEILING = 0.98f
    private const val BLOCK_S = 0.4
    private const val ABS_GATE = -70.0

    /** Integrated loudness of [x] in LUFS; -inf (as -200) for silence. */
    fun lufs(x: FloatArray, rate: Int): Double {
        if (x.isEmpty() || rate <= 0) return -200.0
        val k = kWeight(x, rate)
        val block = (BLOCK_S * rate).toInt().coerceAtLeast(1)
        val hop = (block / 4).coerceAtLeast(1)
        val powers = ArrayList<Double>()
        if (k.size <= block) powers.add(meanSquare(k, 0, k.size))
        else { var i = 0; while (i + block <= k.size) { powers.add(meanSquare(k, i, i + block)); i += hop } }
        fun loud(p: Double) = if (p <= 0.0) -200.0 else -0.691 + 10 * log10(p)
        val abs = powers.filter { loud(it) > ABS_GATE }
        if (abs.isEmpty()) return -200.0
        val rel = loud(abs.average()) - 10.0
        val kept = abs.filter { loud(it) > rel }
        return loud((if (kept.isEmpty()) abs else kept).average())
    }

    /** The gain that brings [x] to [target] LUFS (1 for silence). */
    fun gainFor(x: FloatArray, rate: Int, target: Double = TARGET_LUFS): Float {
        val l = lufs(x, rate)
        if (l <= ABS_GATE) return 1f
        return 10.0.pow((target - l) / 20.0).toFloat()
    }

    /**
     * Bursts (the owner Dec 11, report 207: an ear-piercing whistle in one sentence, gone on replay).
     * A voice model now and then makes a short loud squeal. By peak, that squeal set the gain for the
     * whole line, so it stayed as loud as the speech; by loudness the speech sets the gain and the squeal
     * was driven to the ceiling. Here, before any gain: 5 ms windows far louder than the line's own loud
     * speech (more than [BURST_OVER] times its 90th percentile window) are brought down to that level,
     * with the change spread over the neighbouring windows so no click is made. Changes [x] in place;
     * returns how many windows were brought down.
     */
    fun tameBursts(x: FloatArray, rate: Int): Int {
        val win = (rate * 0.005).toInt().coerceAtLeast(16)
        val (rms, ref) = windows(x, rate) ?: return 0
        val n = rms.size
        val limit = ref * BURST_OVER
        val g = FloatArray(n) { w -> if (rms[w] > limit) limit / rms[w] else 1f }
        val hit = g.count { it < 1f }
        if (hit == 0) return 0
        // Each window takes the lowest gain of itself and its neighbours, then the gain moves smoothly.
        val held = FloatArray(n) { w -> minOf(g[w], g[(w - 1).coerceAtLeast(0)], g[(w + 1).coerceAtMost(n - 1)]) }
        for (i in 0 until n * win) {
            val pos = i.toFloat() / win - 0.5f
            val a = pos.toInt().coerceIn(0, n - 1); val b = (a + 1).coerceAtMost(n - 1)
            val t = (pos - a).coerceIn(0f, 1f)
            x[i] *= held[a] + (held[b] - held[a]) * t
        }
        for (i in n * win until x.size) x[i] *= held[n - 1]
        return hit
    }
    const val BURST_OVER = 3.0f

    /** The 5 ms window loudness of [x] and its 90th percentile over the voiced windows, or null when too short. */
    private fun windows(x: FloatArray, rate: Int): Pair<FloatArray, Float>? {
        val win = (rate * 0.005).toInt().coerceAtLeast(16)
        val n = x.size / win
        if (n < 8) return null
        val rms = FloatArray(n) { w ->
            var s = 0.0
            for (i in w * win until (w + 1) * win) s += (x[i] * x[i]).toDouble()
            sqrt(s / win).toFloat()
        }
        val voiced = rms.filter { it > 0.003f }.sorted()
        if (voiced.size < 8) return null
        return rms to voiced[(voiced.size * 0.90).toInt().coerceAtMost(voiced.size - 1)]
    }

    /** How far the loudest 5 ms stands over the line's loud speech (for the bench); 0 when too short. */
    fun worstOver(x: FloatArray, rate: Int): Float {
        val (rms, ref) = windows(x, rate) ?: return 0f
        return (rms.maxOrNull() ?: 0f) / ref
    }

    /** One sample after [gain], with peaks above [KNEE] rounded off so nothing passes [CEILING]. */
    fun shape(v: Float, gain: Float): Float {
        val y = v * gain
        val a = abs(y)
        if (a <= KNEE) return y
        val room = CEILING - KNEE
        val out = KNEE + room * tanh((a - KNEE) / room)
        return if (y < 0) -out else out
    }

    private fun meanSquare(x: FloatArray, from: Int, to: Int): Double {
        var s = 0.0
        for (i in from until to) s += x[i].toDouble() * x[i]
        return s / (to - from)
    }

    private fun kWeight(x: FloatArray, rate: Int): FloatArray {
        // Stage 1: the head's high shelf.
        var f0 = 1681.974450955533; val g = 3.999843853973347; var q = 0.7071752369554196
        var kk = tan(PI * f0 / rate)
        val vh = 10.0.pow(g / 20.0); val vb = vh.pow(0.4996667741545416)
        var a0 = 1.0 + kk / q + kk * kk
        val s1 = doubleArrayOf((vh + vb * kk / q + kk * kk) / a0, 2.0 * (kk * kk - vh) / a0, (vh - vb * kk / q + kk * kk) / a0,
            2.0 * (kk * kk - 1.0) / a0, (1.0 - kk / q + kk * kk) / a0)
        // Stage 2: the low cut.
        f0 = 38.13547087602444; q = 0.5003270373238773
        kk = tan(PI * f0 / rate)
        a0 = 1.0 + kk / q + kk * kk
        val s2 = doubleArrayOf(1.0, -2.0, 1.0, 2.0 * (kk * kk - 1.0) / a0, (1.0 - kk / q + kk * kk) / a0)
        return biquad(biquad(x, s1), s2)
    }

    private fun biquad(x: FloatArray, c: DoubleArray): FloatArray {
        val y = FloatArray(x.size)
        var x1 = 0.0; var x2 = 0.0; var y1 = 0.0; var y2 = 0.0
        for (i in x.indices) {
            val xi = x[i].toDouble()
            val yi = c[0] * xi + c[1] * x1 + c[2] * x2 - c[3] * y1 - c[4] * y2
            x2 = x1; x1 = xi; y2 = y1; y1 = yi
            y[i] = yi.toFloat()
        }
        return y
    }
}
