package dev.pan.app.audio

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BuzzHoldTest {
    @Test fun aBuzzWaitsWhilePanSpeaks() {
        assertTrue(BuzzHold.waits(speaking = true, quietMs = 0, heldMs = 5_000))
        // between two pieces of one line: still waits
        assertTrue(BuzzHold.waits(speaking = false, quietMs = 100, heldMs = 5_000))
    }

    @Test fun itBuzzesOnceTheLineHasEnded() {
        assertFalse(BuzzHold.waits(speaking = false, quietMs = BuzzHold.SETTLE_MS, heldMs = 5_000))
    }

    @Test fun itNeverWaitsForEver() {
        assertFalse(BuzzHold.waits(speaking = true, quietMs = 0, heldMs = BuzzHold.MAX_HOLD_MS))
    }
}
