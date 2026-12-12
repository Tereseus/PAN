package dev.pan.app.audio

import org.junit.Assert.assertEquals
import org.junit.Test

class VoiceStatusTest {
    @Test fun labels() {
        assertEquals("Voice", VoiceStatus.label(null))
        assertEquals("You 89%", VoiceStatus.label(VoiceStatus.Score(0.89f, "his", 0)))
        assertEquals("Someone else 21%", VoiceStatus.label(VoiceStatus.Score(0.21f, "other", 0)))
        assertEquals("Not sure 36%", VoiceStatus.label(VoiceStatus.Score(0.36f, "unsure", 0)))
    }

    @Test fun decibels() {
        assertEquals(0, VoiceStatus.db(1f))
        assertEquals(-20, VoiceStatus.db(0.1f))
        assertEquals(-90, VoiceStatus.db(0f))
    }
}
