package dev.pan.app.service

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The load widget's readings (board 1231): /proc/stat, /proc/self/stat and the words it shows. */
class LoadWidgetTest {
    @Test fun readsTheCpuLine() {
        // user nice system idle iowait irq softirq steal guest guest_nice
        val a = LoadWidget.parseCpuLine("cpu  100 0 50 800 50 0 0 0 0 0")!!
        assertArrayEquals(longArrayOf(150, 1000), a)
        val b = LoadWidget.parseCpuLine("cpu  160 0 70 860 60 0 0 0 0 0")!!
        assertEquals(53, LoadWidget.cpuBusyPercent(a, b))     // 80 more busy of 150 more
        assertNull(LoadWidget.cpuBusyPercent(a, a))
        assertNull(LoadWidget.parseCpuLine("cpu0 1 2 3 4"))
        assertNull(LoadWidget.parseCpuLine("intr 5"))
    }

    @Test fun readsItsOwnTicks() {
        // pid (name with spaces) state ppid ... field 14 utime = 300, field 15 stime = 120
        val stat = "1234 (dev.pan.app x) S 1 1 0 0 -1 4194560 100 0 0 0 300 120 0 0 20 0 50 0 99 0 0"
        assertEquals(420L, LoadWidget.parseSelfTicks(stat))
        // 100 ticks = 1 s of CPU over 5 s on 4 cores = 5%.
        assertEquals(5, LoadWidget.selfPercent(420, 520, 5_000, 4))
        assertNull(LoadWidget.selfPercent(0, 10, 0, 4))
    }

    @Test fun wordsAndLoad() {
        val gb = 1024L * 1024 * 1024
        assertEquals("2.1/3.6 GB", LoadWidget.ramWords((2.1 * gb).toLong(), (3.6 * gb).toLong()))
        assertEquals(50, LoadWidget.loadPercent(4.0, 8))
        assertEquals(100, LoadWidget.loadPercent(20.0, 8))
    }
}
