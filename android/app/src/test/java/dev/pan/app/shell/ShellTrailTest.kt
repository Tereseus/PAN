package dev.pan.app.shell

import android.view.accessibility.AccessibilityEvent
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Board 1395: what he does on the phone, kept in the shell; never a password. */
class ShellTrailTest {
    @After fun clear() = ShellTrail.reset()

    @Test fun kinds() {
        assertEquals("tap", ShellTrail.kindOf(AccessibilityEvent.TYPE_VIEW_CLICKED))
        assertEquals("screen", ShellTrail.kindOf(AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED))
        assertNull(ShellTrail.kindOf(AccessibilityEvent.TYPE_VIEW_SCROLLED))
    }

    @Test fun neverAPassword() {
        assertEquals("", ShellTrail.labelOf(listOf("hunter2"), null, null, password = true, kind = "typed"))
        assertEquals("a password field", ShellTrail.labelOf(listOf("x"), null, null, password = true, kind = "tap"))
        assertEquals("Send", ShellTrail.labelOf(listOf(), "Send", null, password = false, kind = "tap"))
    }

    @Test fun typingIsOneEntry() {
        ShellTrail.add(1000, "com.chat", "typed", "h", 0)
        ShellTrail.add(2000, "com.chat", "typed", "hello", 0)
        ShellTrail.add(3000, "com.chat", "tap", "Send", 0)
        ShellTrail.add(20_000, "com.chat", "typed", "next", 0)
        val e = ShellTrail.since(0).getJSONArray("entries")
        assertEquals(3, e.length())
        assertEquals("hello", e.getJSONObject(0).getString("label"))
        assertEquals(1, ShellTrail.since(e.getJSONObject(1).getLong("seq")).getJSONArray("entries").length())
    }

    @Test fun keepsAtMostMax() {
        for (i in 0 until ShellTrail.MAX + 50) ShellTrail.add(i * 10_000L, "a", "tap", "b$i", 0)
        assertEquals(ShellTrail.MAX, ShellTrail.since(0).getJSONArray("entries").length())
    }
}
