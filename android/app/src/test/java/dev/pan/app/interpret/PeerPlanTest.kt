package dev.pan.app.interpret

import dev.pan.app.interpret.PeerPlan.In
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Who translates what between two people's own phones (board 1202). */
class PeerPlanTest {
    @Test fun whichLanguageTheLoopLoads() {
        assertEquals("el", PeerPlan.loopLanguage("el", "ja", listOf("el", "ja")))
        assertNull(PeerPlan.loopLanguage("el", "ja", listOf("ja")))          // cannot hear its own owner
        assertEquals("ja", PeerPlan.loopLanguage("en", "ja", listOf("el", "ja")))
        assertEquals("el", PeerPlan.loopLanguage("en", "fr", listOf("el", "ja")))  // hears his English all the same
        assertNull(PeerPlan.loopLanguage("en", "fr", emptyList()))
    }

    @Test fun outFromEnglish() {
        val l = PeerPlan.lineOut("How much?", "en", "el", english = "How much?", direct = "Πόσο;")
        assertEquals(PeerLine("How much?", "en", "How much?", "Πόσο;", "el"), l)
        // No model for theirs here: English only, their phone does the rest.
        assertEquals(PeerLine("How much?", "en", "How much?", null, null), PeerPlan.lineOut("How much?", "en", "fr", "How much?", null))
    }

    @Test fun outIntoEnglish() {
        val l = PeerPlan.lineOut("Πόσο κάνει;", "el", "en", english = "How much is it?", direct = null)
        assertEquals("How much is it?", l.say); assertEquals("en", l.sayLang); assertEquals("How much is it?", l.pivot)
    }

    @Test fun outBetweenTwoOtherLanguages() {
        val l = PeerPlan.lineOut("Πόσο κάνει;", "el", "ja", english = "How much is it?", direct = null)
        assertNull(l.say); assertEquals("How much is it?", l.pivot); assertEquals("el", l.lang)
    }

    @Test fun outSameLanguageAndNothing() {
        assertEquals("Hi", PeerPlan.lineOut("Hi", "el", "el", null, null).say)
        val empty = PeerPlan.lineOut("", "en", "ja", "", "")
        assertNull(empty.say); assertNull(empty.pivot)
    }

    private val noModels: (String) -> Boolean = { false }

    @Test fun inReadyMade() {
        assertEquals(In.Say("Πόσο;"), PeerPlan.lineIn(PeerLine("How much?", "en", "How much?", "Πόσο;", "el"), "el", noModels))
        assertEquals(In.Say("How much?"), PeerPlan.lineIn(PeerLine("Πόσο;", "el", "How much?"), "en", noModels))
        assertEquals(In.Say("Γεια"), PeerPlan.lineIn(PeerLine("Γεια", "el"), "el", noModels))
    }

    @Test fun inFromEnglishOnThisPhone() {
        val l = PeerLine("Πόσο κάνει;", "el", "How much is it?")
        assertEquals(In.Translate("en>ja", "en", "How much is it?"), PeerPlan.lineIn(l, "ja") { it == "en>ja" })
        assertEquals(In.Hub("en", "How much is it?"), PeerPlan.lineIn(l, "ja", noModels))
    }

    @Test fun inWithNoEnglish() {
        // peer_person.py's test lines: Japanese only, and this phone has ja>en.
        val l = PeerLine("駅はどこですか", "ja")
        assertEquals(In.Translate("ja>en", "ja", "駅はどこですか"), PeerPlan.lineIn(l, "en") { it == "ja>en" })
        assertEquals(In.Hub("ja", "駅はどこですか"), PeerPlan.lineIn(l, "el") { it == "ja>en" })
    }

    @Test fun inSayForSomeoneElseIsNotUsed() {
        // A say in another language than this phone's (a mistake on the far side) is not spoken.
        val l = PeerLine("Hello", "en", "Hello", "こんにちは", "ja")
        assertEquals(In.Translate("en>el", "en", "Hello"), PeerPlan.lineIn(l, "el") { it == "en>el" })
    }

    @Test fun inEmptyPiece() {
        assertEquals(In.Nothing, PeerPlan.lineIn(PeerLine("", "en"), "el", noModels))
        assertEquals(In.Nothing, PeerPlan.lineIn(PeerLine("rest", "en", null, "", "el"), "el", noModels))
    }
}
