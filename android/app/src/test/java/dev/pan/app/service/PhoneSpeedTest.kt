package dev.pan.app.service

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PhoneSpeedTest {
    private val day = 86_400_000L

    @Test fun averagesTheLastTurnsWithinTwoWeeks() {
        val now = 100 * day
        val stored = "${now - 20 * day}:9000,${now - 2 * day}:400,${now - day}:600"
        assertEquals(500L to 2, PhoneSpeed.averageOf(stored, now))
    }

    @Test fun noneIsNull() {
        assertNull(PhoneSpeed.averageOf("", 5L))
        assertNull(PhoneSpeed.averageOf("junk,also:junk", 5L))
    }

    @Test fun keepsOnlyTheLastThirty() {
        val now = 10 * day
        val stored = (1..40).joinToString(",") { "${now - 1000 + it}:${if (it <= 10) 10_000 else 100}" }
        assertEquals(100L to 30, PhoneSpeed.averageOf(stored, now))
    }
}
