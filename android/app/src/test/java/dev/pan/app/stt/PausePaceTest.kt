package dev.pan.app.stt

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Board 1342: the learnt wait for an unfinished line from his own pauses at holds. */
class PausePaceTest {
    @Test fun tooFewPausesGivesNothing() {
        assertNull(PausePace.waitFrom(List(PausePace.MIN_SAMPLES - 1) { 500L }))
    }

    @Test fun ninetiethPercentilePlusMargin() {
        // 100 pauses 100..1000 ms in steps of ~9: the 90th is 900, plus 150
        val list = (1..100).map { it * 10L + 100L }   // 110..1100
        assertEquals(1000L + PausePace.MARGIN_MS, PausePace.waitFrom(list))
    }

    @Test fun boundedBothWays() {
        assertEquals(PausePace.FLOOR_MS, PausePace.waitFrom(List(50) { 200L }))
        assertEquals(PausePace.CEIL_MS, PausePace.waitFrom(List(50) { 3900L }))
    }

    @Test fun holdPausesLikeHisGiveAboutOnePointThreeSeconds() {
        // Made-up pauses shaped like the held ones on a real phone: most went on within 0.6 s,
        // a third after a late look near 0.8 to 1.1 s, a couple later. Step 1's gaps between
        // words would have sat at the floor; these do not.
        val list = List(46) { 400L + it * 4 } + List(24) { 800L + it * 12 } + listOf(1200L, 1380L)
        val wait = PausePace.waitFrom(list)!!
        assertTrue("wait $wait", wait in 1150L..1400L)
    }

    @Test fun keepsOnlyPausesInRange() {
        assertFalse(PausePace.accepts(PausePace.MIN_GAP_MS - 1))
        assertTrue(PausePace.accepts(PausePace.MIN_GAP_MS))
        assertTrue(PausePace.accepts(PausePace.MAX_GAP_MS))
        assertFalse(PausePace.accepts(PausePace.MAX_GAP_MS + 1))
        // After a sent line only up to the ceiling: a longer pause there is a new line, not a pause.
        assertTrue(PausePace.accepts(PausePace.CEIL_MS, PausePace.CEIL_MS))
        assertFalse(PausePace.accepts(PausePace.CEIL_MS + 1, PausePace.CEIL_MS))
    }
}
