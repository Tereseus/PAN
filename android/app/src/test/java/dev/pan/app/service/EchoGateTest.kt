package dev.pan.app.service

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Board 1363: a line he typed or tapped is never dropped as ΠAN's echo. */
class EchoGateTest {
    @Test fun aHeardLineRightAfterPanStoppedIsEcho() {
        assertTrue(EchoGate.dropsAfterSpeech(typed = false, heardBeforePan = { false }, msSincePanStopped = 40, cooldownMs = 300))
    }

    @Test fun theAllowTappedWhilePanAskedIsNotDropped() {
        // Dec 10: the tap stops ΠAN, that lands as "ΠAN just stopped", and the line came 5 ms later.
        assertFalse(EchoGate.dropsAfterSpeech(typed = true, heardBeforePan = { false }, msSincePanStopped = 5, cooldownMs = 300))
        assertFalse(EchoGate.checksWhileSpeaking(typed = true, speaking = true))
    }

    @Test fun aTurnHeardBeforePanSpokeIsKept() {
        assertFalse(EchoGate.dropsAfterSpeech(typed = false, heardBeforePan = { true }, msSincePanStopped = 40, cooldownMs = 300))
    }

    @Test fun afterTheCooldownNothingIsDropped() {
        assertFalse(EchoGate.dropsAfterSpeech(typed = false, heardBeforePan = { false }, msSincePanStopped = 301, cooldownMs = 300))
    }

    @Test fun aHeardLineWhilePanTalksIsOnlyCheckedForStopWords() {
        assertTrue(EchoGate.checksWhileSpeaking(typed = false, speaking = true))
        assertFalse(EchoGate.checksWhileSpeaking(typed = false, speaking = false))
    }
}
