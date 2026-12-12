package dev.pan.app.tts

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin

class LoudnessTest {
    private fun tone(hz: Double, amp: Float, s: Double, rate: Int = 48000) =
        FloatArray((s * rate).toInt()) { (amp * sin(2 * PI * hz * it / rate)).toFloat() }

    @Test fun fullScaleSineAt1kIsAbout3Below() {
        // BS.1770: a 0 dBFS 1 kHz sine reads -3.01 LUFS.
        assertEquals(-3.01, Loudness.lufs(tone(1000.0, 1f, 2.0), 48000), 0.1)
    }

    @Test fun halfTheAmplitudeIsSixLower() {
        val a = Loudness.lufs(tone(1000.0, 1f, 2.0), 48000)
        val b = Loudness.lufs(tone(1000.0, 0.5f, 2.0), 48000)
        assertEquals(6.02, a - b, 0.1)
    }

    @Test fun anyRateGivesTheSameAnswer() {
        assertEquals(Loudness.lufs(tone(1000.0, 0.3f, 2.0, 48000), 48000), Loudness.lufs(tone(1000.0, 0.3f, 2.0, 44100), 44100), 0.1)
    }

    @Test fun silenceIsNotLifted() {
        assertEquals(1f, Loudness.gainFor(FloatArray(48000), 48000), 0f)
    }

    @Test fun aLineReachesTheTarget() {
        val x = tone(800.0, 0.05f, 1.5)
        val g = Loudness.gainFor(x, 48000)
        val y = FloatArray(x.size) { x[it] * g }
        assertEquals(Loudness.TARGET_LUFS, Loudness.lufs(y, 48000), 0.1)
    }

    @Test fun peaksNeverPassTheCeiling() {
        for (v in listOf(0.5f, 0.9f, 1.5f, 4f)) {
            val y = Loudness.shape(v, 2f)
            assertTrue(abs(y) <= Loudness.CEILING)
            assertEquals(-y, Loudness.shape(-v, 2f), 1e-6f)
        }
        assertEquals(0.4f, Loudness.shape(0.2f, 2f), 1e-6f)   // below the knee: untouched
    }

    @Test fun aSharpClickDoesNotDecideTheLevel() {
        // Two lines as loud as each other, one with a click: by peak they got very different gains.
        val soft = tone(500.0, 0.1f, 1.5)
        val click = soft.copyOf().also { it[1000] = 0.9f }
        assertEquals(Loudness.gainFor(soft, 48000), Loudness.gainFor(click, 48000), 0.02f)
    }

    // Report 207: a squeal from the voice model is brought down to the line's loud speech; speech is untouched.
    private fun speech(rate: Int = 24000): FloatArray {
        // Syllables: 120 ms of a 200 Hz tone at changing loudness, 40 ms quiet between.
        val out = ArrayList<Float>()
        val amps = floatArrayOf(0.1f, 0.15f, 0.12f, 0.17f, 0.08f, 0.15f, 0.1f, 0.14f, 0.16f, 0.11f)
        for (a in amps) {
            for (i in 0 until (rate * 0.12).toInt()) out.add((a * kotlin.math.sin(2 * Math.PI * 200 * i / rate)).toFloat())
            repeat((rate * 0.04).toInt()) { out.add(0f) }
        }
        return out.toFloatArray()
    }

    @Test fun speechHasNoBurst() {
        val x = speech(); val before = x.copyOf()
        assertEquals(0, Loudness.tameBursts(x, 24000))
        assertTrue(x.contentEquals(before))
    }

    @Test fun aSquealIsBroughtDown() {
        val rate = 24000
        val x = speech(rate)
        // 30 ms of a near full scale 3.5 kHz whistle in the middle of the fourth syllable.
        val at = (rate * 0.5).toInt()
        for (i in 0 until (rate * 0.03).toInt()) x[at + i] = (0.95 * kotlin.math.sin(2 * Math.PI * 3500 * i / rate)).toFloat()
        assertTrue(Loudness.worstOver(x, rate) > 3f)
        assertTrue(Loudness.tameBursts(x, rate) > 0)
        assertTrue("after: ${Loudness.worstOver(x, rate)}", Loudness.worstOver(x, rate) <= Loudness.BURST_OVER * 1.1f)
    }
}
