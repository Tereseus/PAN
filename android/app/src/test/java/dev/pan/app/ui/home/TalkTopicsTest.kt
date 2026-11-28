package dev.pan.app.ui.home

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TalkTopicsTest {
    private val moon = TopicMark("tm1", "next full moon")
    private val fish = TopicMark("tf2", "fishing season")

    // org.json is Android's own and is not there in a JVM test: the JSON steps are kept thin, the rules tested here.
    @Test fun noTurnWithoutDetail() {
        assertNull(TalkTopics.turnOf(null))
        assertNull(TalkTopics.turnOf(""))
        assertNull(TalkTopics.turnOf("""{"first_ms":900}"""))
    }

    @Test fun hubRowsToTurnMap() {
        val rows = listOf(
            Triple("a1", "tm1", "next full moon"),
            Triple("a2", "tm1", " next full moon "),
            Triple("", "tx", "no turn"),
            Triple("a3", "tf2", ""),
            Triple("a5", null, "no topic"),
            Triple("null", "tf2", "fishing season"),
            Triple("a4", "tf2", "fishing season"),
        )
        assertEquals(mapOf("a1" to moon, "a2" to moon, "a4" to fish), TalkTopics.fromRows(rows))
        assertEquals(emptyMap<String, TopicMark>(), TalkTopics.fromRows(emptyList()))
        assertEquals(emptyMap<String, TopicMark>(), TalkTopics.parse(null))
    }

    @Test fun dividerWhereTheTopicChanges() {
        // Newest first, as Home lists them: his line and ΠAN's reply share a turn.
        val turns = listOf("a4", "a4", null, "a3", "a2", "a2", "a1", "a1")
        val topics = mapOf("a1" to moon, "a2" to moon, "a3" to fish, "a4" to moon)
        val l = TalkTopics.layout(turns, topics)
        assertEquals(listOf(moon, moon, null, fish, moon, moon, moon, moon), l.map { it.mark })
        // Read oldest to newest: the first moon line, the fishing line, and the moon line after it start a run.
        assertEquals(listOf(false, true, false, true, false, false, false, true), l.map { it.startsTopic })
    }

    @Test fun linesWithoutATopicYetShowNothingAndKeepTheRun() {
        val turns = listOf("a3", "a2", "a1")
        val l = TalkTopics.layout(turns, mapOf("a1" to moon, "a3" to moon))
        assertEquals(listOf(moon, null, moon), l.map { it.mark })
        assertEquals(listOf(false, false, true), l.map { it.startsTopic })
        // An older hub: no topics at all, no marks, no dividers.
        assertTrue(TalkTopics.layout(turns, emptyMap()).all { it.mark == null && !it.startsTopic })
    }

    @Test fun waitingForTheNewestTurns() {
        val topics = mapOf("a1" to moon)
        assertTrue(TalkTopics.waiting(listOf("a2", "a1"), topics))
        assertFalse(TalkTopics.waiting(listOf("a1", null, "a1"), topics))
        assertFalse(TalkTopics.waiting(listOf(null, null), topics))
        assertFalse(TalkTopics.waiting(listOf("a1", "a1", "a1", "a1", "old"), topics))   // only the newest few
    }

    @Test fun deviceIdLikeTheHeader() {
        assertEquals("pixel-6", TalkTopics.deviceId("Pixel 6"))
    }
}
