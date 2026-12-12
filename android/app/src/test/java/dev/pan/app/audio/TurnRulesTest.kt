package dev.pan.app.audio

import dev.pan.app.audio.TurnRules.Action
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TurnRulesTest {
    @Test fun aNoWordsClipWhileAQuestionWaitsCancelsNothing() =
        assertEquals(Action.TENTATIVE, TurnRules.decide(unheard = true, questionWaiting = true, wouldJoin = true))
    @Test fun itIsNotGluedOntoTheQuestionEither() =
        assertEquals(Action.TENTATIVE, TurnRules.decide(unheard = true, questionWaiting = true, wouldJoin = false))
    @Test fun aNoWordsClipWithNothingWaitingIsAnOrdinaryTurn() =
        assertEquals(Action.NEW, TurnRules.decide(unheard = true, questionWaiting = false, wouldJoin = false))
    @Test fun aNoWordsClipStillJoinsANoWordsLineBefore() =
        assertEquals(Action.JOIN, TurnRules.decide(unheard = true, questionWaiting = false, wouldJoin = true))
    @Test fun wordsSaidABreathLaterStillJoinTheQuestion() =
        assertEquals(Action.JOIN, TurnRules.decide(unheard = false, questionWaiting = true, wouldJoin = true))
    @Test fun wordsSaidLaterAreANewTurn() =
        assertEquals(Action.NEW, TurnRules.decide(unheard = false, questionWaiting = true, wouldJoin = false))

    @Test fun aRealReplyPromotesTheTentativeTurn() = assertTrue(TurnRules.promotes("Sure."))
    @Test fun anEmptyChunkDoesNot() = assertFalse(TurnRules.promotes("  "))

    // Dec 6, the car: road noise the hub dropped as short noise still showed as his lines.
    @Test fun noiseTheHubDroppedIsNotALine() = assertTrue(TurnRules.nothingSaid("short_noise"))
    @Test fun noWordsIsNotALine() = assertTrue(TurnRules.nothingSaid("nothing_heard"))
    @Test fun panHeardBackIsNotALine() = assertTrue(TurnRules.nothingSaid("pan_own_voice") && TurnRules.nothingSaid("pan_echo") && TurnRules.nothingSaid("own_echo"))
    @Test fun roomTalkStaysALine() = assertFalse(TurnRules.nothingSaid("other_voice") || TurnRules.nothingSaid("heard_elsewhere") || TurnRules.nothingSaid(null))

    @Test fun aCancelledTurnSaysNothing() = assertTrue(TurnRules.silentNoAnswer(stillWanted = false, intent = null))
    @Test fun aTurnTheHubDroppedAsLateSaysNothing() = assertTrue(TurnRules.silentNoAnswer(stillWanted = true, intent = "cancelled"))
    @Test fun aWantedTurnWithNoAnswerIsReported() = assertFalse(TurnRules.silentNoAnswer(stillWanted = true, intent = null))

    // Nov 26: a popcorn problem laid out over pauses; the setup was called room talk.
    @Test fun aLongSetupStaysOpenForTheQuestion() = assertTrue(TurnRules.keepsOpenAfterRoomVerdict(
        "i have a popcorn bag the microwave has a popcorn button and it burns at sixty per cent", 10_000L))
    @Test fun aShortRemarkDoesNot() = assertFalse(TurnRules.keepsOpenAfterRoomVerdict("yeah that was funny", 3_000L))
    @Test fun aSetupClosesAfterTwentySeconds() = assertFalse(TurnRules.keepsOpenAfterRoomVerdict(
        "i have a popcorn bag the microwave has a popcorn button and it burns at sixty per cent", 21_000L))

    // Dec 7, the car (board 1310): the opening of a line waits for the rest; the placeholder is no word.
    @Test fun anOpeningWaitsForMore() = assertTrue(TurnRules.waitsForMore("fragment_wait") && !TurnRules.nothingSaid("fragment_wait"))
    @Test fun otherVerdictsDoNotWait() = assertFalse(TurnRules.waitsForMore("short_noise") || TurnRules.waitsForMore(null))
    @Test fun anOpeningStaysOpenTenSeconds() = assertTrue(TurnRules.keepsOpenForMore(true, 9_000L) && !TurnRules.keepsOpenForMore(true, 11_000L) && !TurnRules.keepsOpenForMore(false, 1_000L))
    @Test fun thePlaceholderIsNotJoinedAsAWord() {
        assertEquals("later today", TurnRules.joinedText("…", "later today", "…"))
        assertEquals("open the", TurnRules.joinedText("open the", "…", "…"))
        assertEquals("open the door", TurnRules.joinedText("open the", "door", "…"))
    }

    @Test fun scrapWhileQuestionWaitsIsTentative() {
        assertEquals(Action.TENTATIVE, TurnRules.decide(unheard = false, questionWaiting = true, wouldJoin = false, scrap = true))
        assertEquals(Action.NEW, TurnRules.decide(unheard = false, questionWaiting = false, wouldJoin = false, scrap = true))
        assertEquals(Action.JOIN, TurnRules.decide(unheard = false, questionWaiting = true, wouldJoin = true, scrap = true))
        assertEquals(true, TurnRules.isScrap("as we"))
        assertEquals(false, TurnRules.isScrap("Stop."))
        assertEquals(false, TurnRules.isScrap("what time is it"))
    }
}
