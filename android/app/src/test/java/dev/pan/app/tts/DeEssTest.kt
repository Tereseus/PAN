package dev.pan.app.tts

import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.log10
import kotlin.math.sin
import kotlin.math.sqrt

class DeEssTest {
    private val rate = 44100
    private fun rms(x: FloatArray, from: Int = 2000) = sqrt(x.drop(from).sumOf { it.toDouble() * it } / (x.size - from))
    private fun db(a: Double, b: Double) = 20 * log10(a / b)

    @Test fun vowelPassesUntouched() {
        val x = FloatArray(rate / 2) { (0.5 * sin(2 * PI * 220 * it / rate) + 0.2 * sin(2 * PI * 660 * it / rate)).toFloat() }
        val y = DeEss.process(x, rate)
        assertTrue("vowel changed ${db(rms(y), rms(x))} dB", kotlin.math.abs(db(rms(y), rms(x))) < 0.5)
    }

    @Test fun hissIsTurnedDown() {
        // An S: noise above 5 kHz (white noise through three first order high passes).
        val r = java.util.Random(7)
        var x = FloatArray(rate / 2) { (r.nextGaussian() * 0.3).toFloat() }
        repeat(3) { x = highPass(x, 5000.0) }
        val y = DeEss.process(x, rate)
        assertTrue("S only ${db(rms(y), rms(x))} dB", db(rms(y), rms(x)) < -6)
    }

    @Test fun brightToneUntouched() {
        val x = FloatArray(rate / 2) { (0.4 * sin(2 * PI * 3000 * it / rate)).toFloat() }
        val y = DeEss.process(x, rate)
        assertTrue("3 kHz changed ${db(rms(y), rms(x))} dB", kotlin.math.abs(db(rms(y), rms(x))) < 0.5)
    }

    private fun highPass(x: FloatArray, fc: Double): FloatArray {
        val rc = 1.0 / (2 * PI * fc); val a = (rc / (rc + 1.0 / rate)).toFloat()
        var h = 0f; var p = 0f
        return FloatArray(x.size) { i -> h = a * (h + x[i] - p); p = x[i]; h }
    }
}
