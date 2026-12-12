package dev.pan.app.stt

import org.junit.Assert.assertEquals
import org.junit.Test

class JudgeCostTest {
    @Test fun fastPhoneKeepsTheOldLimit() {
        val c = JudgeCost()
        repeat(40) { c.add(120L + it * 3) }   // a Pixel 10: 120 to 237 ms
        assertEquals(800L, c.timeoutMs())
    }

    @Test fun slowCarUnitWaitsForItsOwnVerdict() {
        val c = JudgeCost()
        repeat(54) { c.add(560L + it * 4) }   // 560 to 772 ms, like the car unit
        repeat(6) { c.add(900L) }             // its slow tenth
        assertEquals(1100L, c.timeoutMs())
    }

    @Test fun aStuckLookNeverHoldsTheTurnLong() {
        val c = JudgeCost()
        repeat(30) { c.add(15_000L) }
        assertEquals(1600L, c.timeoutMs())
    }

    @Test fun tooFewLooksUseTheOldLimit() {
        val c = JudgeCost()
        repeat(10) { c.add(1200L) }
        assertEquals(800L, c.timeoutMs())
    }

    @Test fun keepsOnlyTheNewest() {
        val c = JudgeCost(keep = 20)
        repeat(20) { c.add(1400L) }
        repeat(20) { c.add(150L) }
        assertEquals(20, c.size())
        assertEquals(800L, c.timeoutMs())
    }
}
