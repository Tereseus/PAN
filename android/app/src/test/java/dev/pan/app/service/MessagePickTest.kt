package dev.pan.app.service

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MessagePickTest {
    private fun raw(
        pkg: String = "com.discord", category: String? = null, messaging: Boolean = false,
        title: String = "Alex", text: String = "hi", bigText: String = "", conv: String = "",
        group: Boolean = false, lines: List<MessagePick.Line> = emptyList(), summary: Boolean = false, ongoing: Boolean = false,
    ) = MessagePick.Raw(pkg, "Discord", category, messaging, title, text, bigText, conv, group, lines, 1_000_000L, summary, ongoing)

    @Test fun aKnownMessengerIsReadWithoutACategory() {
        val m = MessagePick.pick(raw())
        assertEquals(1, m.size)
        assertEquals("Alex", m[0].sender)
        assertEquals("hi", m[0].text)
    }

    @Test fun messagingStyleGivesEachLine() {
        val m = MessagePick.pick(raw(pkg = "com.example.chat", messaging = true, conv = "general", group = true,
            lines = listOf(MessagePick.Line("Alex", "what does the hub cost?", 5_000), MessagePick.Line("Ana", "  ", 6_000))))
        assertEquals(1, m.size)
        assertEquals("general", m[0].conversation)
        assertTrue(m[0].group)
        assertEquals(5_000L, m[0].at)
    }

    @Test fun emailUsesTheLongText() {
        val m = MessagePick.pick(raw(pkg = "com.google.android.gm", category = "email", title = "Bank", text = "Subject", bigText = "Subject\nThe whole body"))
        assertEquals("Subject The whole body", m[0].text)
    }

    @Test fun ownNotificationsSummariesAndOngoingAreSkipped() {
        assertTrue(MessagePick.pick(raw(pkg = "dev.pan.app")).isEmpty())
        assertTrue(MessagePick.pick(raw(summary = true)).isEmpty())
        assertTrue(MessagePick.pick(raw(ongoing = true)).isEmpty())
    }

    @Test fun otherAppsAreNotMessages() {
        assertFalse(MessagePick.isMessage(raw(pkg = "com.spotify.music", category = "transport")))
    }

    @Test fun aCountIsNotAMessage() {
        assertTrue(MessagePick.pick(raw(text = "3 new messages")).isEmpty())
        assertTrue(MessagePick.pick(raw(text = "2 messages from 2 chats")).isEmpty())
    }

    @Test fun theSameLineHasTheSameKey() {
        val a = MessagePick.pick(raw())[0]
        assertEquals(MessagePick.key(a), MessagePick.key(a.copy()))
        assertNotEquals(MessagePick.key(a), MessagePick.key(a.copy(text = "hello")))
    }
}
