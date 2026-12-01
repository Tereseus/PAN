package dev.pan.app.util

import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test
import kotlin.math.sin

class TrimSilenceTest {
    private val rate = 16000
    private fun quiet(s: Double) = ShortArray((s * rate).toInt())
    private fun tone(s: Double) = ShortArray((s * rate).toInt()) { (8000 * sin(it * 0.2)).toInt().toShort() }
    private fun join(vararg p: ShortArray): ShortArray = p.fold(ShortArray(0)) { a, b -> a + b }
    private fun secs(a: ShortArray) = a.size.toDouble() / rate

    @Test fun edgesCutTo300ms() {
        val out = TrimSilence.trim(join(quiet(1.7), tone(2.0), quiet(1.0)))
        assertEquals(2.6, secs(out), 0.05)     // 0.3 + 2.0 + 0.3
    }

    @Test fun longPauseCutTo600ms() {
        val out = TrimSilence.trim(join(tone(1.0), quiet(2.0), tone(1.0)))
        assertEquals(2.6, secs(out), 0.05)     // 1.0 + 0.6 + 1.0
    }

    @Test fun shortPauseKept() {
        val out = TrimSilence.trim(join(tone(1.0), quiet(0.4), tone(1.0)))
        assertEquals(2.4, secs(out), 0.05)
    }

    @Test fun noSoundGoesAsItWas() {
        val a = quiet(2.0)
        assertSame(a, TrimSilence.trim(a))
    }
}
