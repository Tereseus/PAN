package dev.pan.app.ui.home

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

class ReplyPartsTest {
    @Test fun tierFromModelId() {
        assertEquals("hub", ReplyParts.tierOf("ollama:pan-gemma-r4:latest"))
        assertEquals("hub", ReplyParts.tierOf("reader:syrinx-lfm-r24"))
        assertEquals("cloud", ReplyParts.tierOf("anthropic:claude-haiku-4-5"))
        assertEquals("cloud", ReplyParts.tierOf("sdk:sonnet"))
        assertEquals("cloud", ReplyParts.tierOf("cerebras:qwen-3-235b"))
        assertEquals("cloud", ReplyParts.tierOf("openrouter:some/model"))
        assertEquals("cloud", ReplyParts.tierOf("gemini-2.5-flash"))
        assertEquals("cloud", ReplyParts.tierOf("claude-opus"))
        assertNull(ReplyParts.tierOf(""))
        assertNull(ReplyParts.tierOf("mystery"))
    }

    @Test fun rowsNamedByWhereTheyRan() {
        val rows = ReplyParts.rows(TurnTimes(
            stopMs = 200, upMs = 100, backMs = 150, firstMs = 1000, doneMs = 3000,
            hubMs = 300, hearMs = 120, checksMs = 180, modelFirstMs = 450, modelWholeMs = 2100,
            model = "Gemma, tuned (on your computer)", modelId = "ollama:pan-gemma-r4:latest",
            why = "a project question", speakPauseMs = 400, speakPauseMaxMs = 300,
        ))
        assertEquals(listOf(
            "You waited 1.2 s after you stopped. The whole reply took 3.2 s",
            "Phone 0.5 s: hearing you stop 0.2 s, sending your words 0.1 s, the way back 0.2 s",
            "Hub 0.3 s: hearing you again 0.1 s, checks 0.2 s",
            "Hub: Gemma, tuned. 0.5 s to start talking, 2.1 s in all",
            "Speaking: 0.4 s of pauses, the longest 0.3 s",
            "Why: a project question",
        ), rows)
        assertFalse(rows.any { it.contains("first word", ignoreCase = true) })
    }

    @Test fun hubLabelWins() {
        val rows = ReplyParts.rows(TurnTimes(modelFirstMs = 900, tier = "cloud", tierLabel = "Cloud: Claude", modelId = "ollama:x"))
        assertEquals(listOf("Cloud: Claude. 0.9 s to start talking"), rows)
        assertEquals("Hub: No model, worked out by code",
            ReplyParts.rows(TurnTimes(tierLabel = "Hub: No model, worked out by code")).single())
    }

    @Test fun tierGivenWithoutLabel() {
        assertEquals("Cloud: Claude Haiku", ReplyParts.modelLabel(TurnTimes(tier = "cloud", model = "Claude Haiku")))
        assertEquals("Model: thing", ReplyParts.modelLabel(TurnTimes(modelId = "x:thing")))
    }

    @Test fun olderLinesHaveNoFirstWordWording() {
        val rows = ReplyParts.olderRows(1500, 4000, 300, 600, 900, "world", "anthropic:claude-haiku", null, null)
        assertEquals(listOf(
            "You waited 1.5 s. The whole reply took 4.0 s",
            "Hub: hearing you 0.3 s, the model began after 0.6 s, sent to this phone after 0.9 s",
            "Phone and the way back: 0.6 s",
            "Cloud: the bigger model. Why: a question that needs knowledge",
        ), rows)
    }
}
