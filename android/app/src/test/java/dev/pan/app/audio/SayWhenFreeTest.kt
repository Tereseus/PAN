package dev.pan.app.audio

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SayWhenFreeTest {
    private val free = 60_000L

    @Test fun aLineWaitsWhileHeTalks() {
        assertTrue(SayWhenFree.waits(heTalking = true, hisQuietMs = 0, turnBusy = false, panSpeaking = false, panQuietMs = free))
        // a pause in the middle of what he says is not the end
        assertTrue(SayWhenFree.waits(heTalking = false, hisQuietMs = 500, turnBusy = false, panSpeaking = false, panQuietMs = free))
    }

    @Test fun aLineWaitsForHisTurnsAnswerAndForPan() {
        assertTrue(SayWhenFree.waits(heTalking = false, hisQuietMs = free, turnBusy = true, panSpeaking = false, panQuietMs = free))
        assertTrue(SayWhenFree.waits(heTalking = false, hisQuietMs = free, turnBusy = false, panSpeaking = true, panQuietMs = 0))
        // between two lines: still waits, so they never run into each other
        assertTrue(SayWhenFree.waits(heTalking = false, hisQuietMs = free, turnBusy = false, panSpeaking = false, panQuietMs = 200))
    }

    @Test fun itIsSaidOnceAllIsQuiet() {
        assertFalse(SayWhenFree.waits(heTalking = false, hisQuietMs = SayWhenFree.HIS_QUIET_MS, turnBusy = false,
            panSpeaking = false, panQuietMs = SayWhenFree.PAN_QUIET_MS))
    }

    @Test fun afterTenMinutesItIsOnlyShown() {
        assertFalse(SayWhenFree.givesUp(SayWhenFree.MAX_WAIT_MS - 1))
        assertTrue(SayWhenFree.givesUp(SayWhenFree.MAX_WAIT_MS))
    }
}
