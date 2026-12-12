package dev.pan.app.ai

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Board 1153: the phone's own action model only with the hub out of reach, only on a line with words. */
class PhoneActionGateTest {
    @Test fun noHubAndWordsRunsIt() {
        assertTrue(PhoneActionGate.mayRun("set a timer for 5 minutes", hubAnswers = false))
        assertTrue(PhoneActionGate.mayRun("βάλε χρονόμετρο για πέντε λεπτά", hubAnswers = false))
        assertTrue(PhoneActionGate.mayRun("タイマーを五分", hubAnswers = false))
    }

    @Test fun aHubThatIsThereKeepsItOut() {
        // Dec 4: a quiet answer after 10 s from a hub that was there; the model skipped his song.
        assertFalse(PhoneActionGate.mayRun("skip this song", hubAnswers = true))
    }

    @Test fun aLineWithNoWordsNeverRunsIt() {
        assertFalse(PhoneActionGate.hasWords("…"))
        assertFalse(PhoneActionGate.hasWords("  ...  "))
        assertFalse(PhoneActionGate.hasWords(""))
        assertFalse(PhoneActionGate.mayRun("…", hubAnswers = false))
        assertTrue(PhoneActionGate.hasWords("5"))
    }
}
