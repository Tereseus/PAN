package dev.pan.app.talk

import dev.pan.app.network.dto.TalkTurnDto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TalkMergeTest {
    private val now = 1_000_000L
    private fun turn(own: Boolean, ageMs: Long = 60_000L, said: String = "It is Everest.") =
        TalkTurnDto(id = 1, at = now - ageMs, turn = "turn-a1", his = "what is the tallest mountain", said = said, from = "the car", own = own)

    @Test fun anotherDevicesTurnComesInWholeAndGoesIntoTheHistory() {
        val p = TalkMerge.plan(turn(own = false), now, hasHis = false, hasSaid = false, saidShown = false)
        assertTrue(p.addHis); assertTrue(p.addSaid); assertTrue(p.toHistory); assertFalse(p.later)
    }

    @Test fun aTurnAlreadyHereIsNotAddedAgain() {
        val p = TalkMerge.plan(turn(own = false), now, hasHis = true, hasSaid = true, saidShown = false)
        assertEquals(TalkMerge.Plan(), p)
    }

    @Test fun aQuietTurnBringsOnlyHisLine() {
        val p = TalkMerge.plan(turn(own = false, said = ""), now, hasHis = false, hasSaid = false, saidShown = false)
        assertTrue(p.addHis); assertFalse(p.addSaid)
    }

    @Test fun ownTurnNeverAddsHisLineTwice() {
        val p = TalkMerge.plan(turn(own = true), now, hasHis = false, hasSaid = false, saidShown = false)
        assertFalse(p.addHis)
        assertTrue(p.addSaid)
    }

    @Test fun ownReplyThatNeverArrivedIsFilledInAfterTheWait() {
        val young = TalkMerge.plan(turn(own = true, ageMs = 5_000L), now, hasHis = true, hasSaid = false, saidShown = false)
        assertTrue(young.later); assertFalse(young.addSaid)
        val old = TalkMerge.plan(turn(own = true, ageMs = 25_000L), now, hasHis = true, hasSaid = false, saidShown = false)
        assertTrue(old.addSaid); assertTrue(old.toHistory)
    }

    @Test fun ownReplyAlreadyShownOrLongGoneIsLeft() {
        assertEquals(TalkMerge.Plan(), TalkMerge.plan(turn(own = true), now, hasHis = true, hasSaid = false, saidShown = true))
        assertEquals(TalkMerge.Plan(), TalkMerge.plan(turn(own = true, ageMs = 10 * 60_000L), now, hasHis = true, hasSaid = false, saidShown = false))
    }

    @Test fun shownMatchesTheSameWordsOrACutStart() {
        assertTrue(TalkMerge.shown("It is Everest, about 8,849 metres", listOf("it is everest about 8 849 metres")))
        assertTrue(TalkMerge.shown("It is Everest, about 8,849 metres high.", listOf("It is Everest, about 8,849")))
        assertFalse(TalkMerge.shown("It is Everest.", listOf("Something else entirely")))
        assertFalse(TalkMerge.shown("", listOf("")))
    }

    @Test fun greekAndJapaneseRepliesCompareByLetters() {
        assertTrue(TalkMerge.shown("Καλημέρα! Πώς πάει;", listOf("καλημέρα πώς πάει")))
        assertTrue(TalkMerge.shown("こんにちは。", listOf("こんにちは")))
    }

    @Test fun detailNamesTheDeviceOnlyForAnotherDevice() {
        val other = org.json.JSONObject(TalkMerge.detail(turn(own = false)))
        assertEquals("the car", other.optString("from")); assertEquals("turn-a1", other.optString("turn"))
        val mine = org.json.JSONObject(TalkMerge.detail(turn(own = true)))
        assertFalse(mine.has("from")); assertTrue(mine.optBoolean("synced"))
    }

    @Test fun noTurnIdOrNoWordsMeansNothing() {
        assertEquals(TalkMerge.Plan(), TalkMerge.plan(turn(own = false).copy(turn = ""), now, false, false, false))
        assertEquals(TalkMerge.Plan(), TalkMerge.plan(turn(own = false, said = " ").copy(his = " "), now, false, false, false))
    }

    // Board 1313: ΠAN's words said outside a turn (a relay failure note) come with no line of his.
    // Another device shows ΠAN's line; the device that spoke it already did, and a shown one is not doubled.
    @Test fun aPanOnlyTurnShowsItsLineOnce() {
        assertEquals(TalkMerge.Plan(addSaid = true, toHistory = true), TalkMerge.plan(turn(own = false).copy(his = " "), now, false, false, false))
        assertEquals(TalkMerge.Plan(), TalkMerge.plan(turn(own = true).copy(his = " "), now, false, false, false))
        assertEquals(TalkMerge.Plan(), TalkMerge.plan(turn(own = false).copy(his = " "), now, false, true, false))
    }
}
