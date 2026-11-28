package dev.pan.app.ui.settings

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.ZoneId

class DiagTextTest {
    @Test fun uptime() {
        assertEquals("under a minute", DiagText.uptime(30))
        assertEquals("40 minutes", DiagText.uptime(40 * 60))
        assertEquals("1 hour, 1 minute", DiagText.uptime(3660))
        assertEquals("3 days, 4 hours", DiagText.uptime(3 * 86400 + 4 * 3600 + 59))
        assertEquals("2 days", DiagText.uptime(2 * 86400))
    }

    @Test fun speed() {
        assertEquals("Answers start in 1.2 s, finish in 3.4 s, slowest 9.0 s (slowest part: voice model first words)",
            DiagText.speedLine(1200.0, 3400.0, 9000.0, "voice_model_first_words"))
        assertEquals("Answers start in 0.8 s", DiagText.speedLine(800.0, null, null, null))
        assertEquals("No times yet", DiagText.speedLine(null, null, null, null))
        assertEquals("12 turns today. 9 in 10 start within 2.0 s", DiagText.turnsLine(12, 2000.0))
        assertNull(DiagText.turnsLine(null, null))
    }

    @Test fun otherSections() {
        assertEquals("Hub hears again: 3 times, the worst 1.5 s", DiagText.overBudget("hub_hears_again", 3, 1500.0))
        assertEquals("Step: once", DiagText.overBudget("step", 1, null))
        assertEquals("phone: 40 lines of your voice, ready", DiagText.voiceId("phone", 40, true))
        assertEquals("car: still learning your voice", DiagText.voiceId("car", null, false))
        assertEquals("5 kept today. 120 in all, 1.3 GB", DiagText.savedTurns(5, 120, 1.25))
        assertNull(DiagText.savedTurns(null, null, null))
    }

    @Test fun times() {
        val utc = ZoneId.of("UTC")
        assertEquals(1_764_000_000_000L, DiagText.epochMs(1_764_000_000L))
        assertEquals(1_764_000_000_000L, DiagText.epochMs(1_764_000_000_000L))
        assertEquals("Nov 28, 2:05 PM", DiagText.timeOrText("2026-11-28T14:05:00Z", utc))
        assertEquals("Nov 28, 2:05 PM", DiagText.timeOrText("2026-11-28 14:05:00", utc))
        assertEquals("in 4 minutes", DiagText.timeOrText("in 4 minutes", utc))
        assertNull(DiagText.timeOrText(null, utc))
    }
}
