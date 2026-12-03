package dev.pan.app.ui.settings

import org.junit.Assert.assertEquals
import org.junit.Test

/** What a version tap says while turning developer options on. */
class DevOptionsTest {
    @Test
    fun tapsLeft() {
        assertEquals("4 more taps to turn on developer options", DevOptions.tapsLeftText(4))
        assertEquals("1 more tap to turn on developer options", DevOptions.tapsLeftText(1))
        assertEquals(7, DevOptions.TAPS_TO_TURN_ON)
    }
}
