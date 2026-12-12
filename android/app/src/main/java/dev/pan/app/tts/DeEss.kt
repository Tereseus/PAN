package dev.pan.app.tts

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.max

/**
 * Softens harsh S sounds, on the car's sound only (board 1379). The owner, Dec 11: at
 * some points the voice goes piercing high, like a lisp or a whistle, and it is hard to
 * listen to; the speed-up (Quicken) makes it worse but it happens without it too. In car mode the voice
 * plays full range on the media path, lifted to a 0.95 peak, through the car's tweeters; the call
 * path used to cut those highs.
 *
 * How (a wideband de-esser): the highs above [SPLIT_HZ] are only listened to. Where they make up more
 * than [SHARE] of the line's level, which is what an S, SH or F is, the whole sound is turned down for
 * those milliseconds, more the more the highs lead (to the power [STEEP]), by at most [MAX_CUT_DB].
 * A split that turned down only the highs left most of an S in the rest (3 to 4 dB at best, worked
 * out Dec 11); this one, on the same made-up sounds: S -9 dB, SH -9, F -8, a vowel and a bright 3 kHz
 * tone 0.
 */
object DeEss {
    const val SPLIT_HZ = 5000.0
    const val MAX_CUT_DB = 9.0
    /** The highs may be this share of the whole sound's level before it is turned down. */
    const val SHARE = 0.5f
    const val STEEP = 3.0

    fun process(x: FloatArray, rate: Int): FloatArray {
        if (x.isEmpty() || rate <= 0) return x
        val rc = 1.0 / (2 * PI * SPLIT_HZ)
        val dt = 1.0 / rate
        val a = (rc / (rc + dt)).toFloat()
        val attack = exp(-1.0 / (0.001 * rate)).toFloat()    // 1 ms
        val release = exp(-1.0 / (0.030 * rate)).toFloat()   // 30 ms
        val smooth = exp(-1.0 / (0.002 * rate)).toFloat()    // the cut moves over 2 ms, no clicks
        val floor = Math.pow(10.0, -MAX_CUT_DB / 20).toFloat()
        val out = FloatArray(x.size)
        var hp = 0f
        var prev = 0f
        var envHi = 0f
        var envAll = 0f
        var g = 1f
        for (i in x.indices) {
            val s = x[i]
            hp = a * (hp + s - prev)
            prev = s
            val ah = abs(hp)
            val aa = abs(s)
            envHi = if (ah > envHi) attack * envHi + (1 - attack) * ah else release * envHi + (1 - release) * ah
            envAll = if (aa > envAll) attack * envAll + (1 - attack) * aa else release * envAll + (1 - release) * aa
            val lead = if (envAll > 1e-4f) envHi / envAll else 0f
            val want = if (lead > SHARE) max(floor, Math.pow((SHARE / lead).toDouble(), STEEP).toFloat()) else 1f
            g = smooth * g + (1 - smooth) * want
            out[i] = s * g
        }
        return out
    }
}
