package dev.pan.app.stt

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

// Board 1149: "yeah" and "mm hmm" over ΠAN do not stop it; it carries on almost at once.
class ListeningSoundsTest {
    @Test fun yeah() = assertTrue(SherpaStreamingStt.onlyListening("YEAH"))
    @Test fun mmHmm() = assertTrue(SherpaStreamingStt.onlyListening("M M"))
    @Test fun rightOkay() = assertTrue(SherpaStreamingStt.onlyListening("right okay"))
    @Test fun nothingReadIsNotListening() = assertFalse(SherpaStreamingStt.onlyListening(""))
    @Test fun stopIsNot() = assertFalse(SherpaStreamingStt.onlyListening("yeah stop"))
    @Test fun waitIsNot() = assertFalse(SherpaStreamingStt.onlyListening("WAIT"))
    @Test fun aChewedStopIsNot() = assertFalse(SherpaStreamingStt.onlyListening("SNAPPED"))
    @Test fun realWordsAreNot() = assertFalse(SherpaStreamingStt.onlyListening("the blue one"))
}
