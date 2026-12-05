package dev.pan.app.ui.home

import dev.pan.app.network.ReportWatch
import dev.pan.app.ui.home.ReportMarkdown.Block
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReportMarkdownTest {
    @Test fun headingsListsAndLines() {
        val b = ReportMarkdown.parse("## Packing list\n- tent\n  - pegs\n1. Leave at 8\n2) Drive\n\nPlain words.\n\n")
        assertEquals(Block.Heading("Packing list", 2), b[0])
        assertEquals(Block.Item("tent", "•", 0), b[1])
        assertEquals(Block.Item("pegs", "•", 1), b[2])
        assertEquals(Block.Item("Leave at 8", "1.", 0), b[3])
        assertEquals(Block.Item("Drive", "2.", 0), b[4])
        assertEquals(Block.Gap, b[5])
        assertEquals(Block.Line("Plain words."), b[6])
        assertEquals(7, b.size)
    }

    @Test fun tableWithoutItsDashLine() {
        val b = ReportMarkdown.parse("| Way | Time |\n|---|:---:|\n| Train | 2 h |\n| Plane | 1 h |")
        assertEquals(listOf(Block.Table(listOf(listOf("Way", "Time"), listOf("Train", "2 h"), listOf("Plane", "1 h")))), b)
    }

    @Test fun fencesAreDropped() {
        assertEquals(listOf(Block.Line("a")), ReportMarkdown.parse("```markdown\na\n```"))
    }

    @Test fun notesAreAskedForEverySecondRightAfterAReply() {
        ReportWatch.seen()
        assertEquals(5000L, ReportWatch.pollMs(1_000L, 5000L))
        ReportWatch.expect(1_000L)
        assertTrue(ReportWatch.soon(5_000L))
        assertEquals(1000L, ReportWatch.pollMs(5_000L, 5000L))
        assertFalse(ReportWatch.soon(1_000L + ReportWatch.WATCH_MS))
        ReportWatch.expect(1_000L)
        ReportWatch.seen()
        assertEquals(5000L, ReportWatch.pollMs(2_000L, 5000L))
    }
}
