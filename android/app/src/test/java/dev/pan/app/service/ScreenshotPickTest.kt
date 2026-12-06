package dev.pan.app.service

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ScreenshotPickTest {
    private val start = 1_800_000_000L

    @Test fun onlyTheScreenshotsFolder() {
        assertTrue(ScreenshotPick.inScreenshots("Pictures/Screenshots/"))
        assertTrue(ScreenshotPick.inScreenshots("DCIM/Screenshots"))
        assertFalse(ScreenshotPick.inScreenshots("DCIM/Camera/"))
        assertFalse(ScreenshotPick.inScreenshots("Pictures/Screenshots/Old/"))
        assertFalse(ScreenshotPick.inScreenshots(""))
    }

    @Test fun onlyNewOnesNeverTheBacklog() {
        val rows = listOf(
            ScreenshotPick.Row(1, start - 3600, "Pictures/Screenshots/"),   // from before the watch began
            ScreenshotPick.Row(2, start + 100, "DCIM/Camera/"),              // a camera photo
            ScreenshotPick.Row(3, start + 100, "Pictures/Screenshots/"),     // the one just taken
            ScreenshotPick.Row(4, start + 5, "Pictures/Screenshots/"),       // taken long before this change
        )
        assertEquals(listOf(3L), ScreenshotPick.newOnes(rows, start, start + 102, emptySet()).map { it.id })
        // Sent once only.
        assertTrue(ScreenshotPick.newOnes(rows, start, start + 102, setOf(3L)).isEmpty())
    }

    @Test fun aBigScreenshotIsReadSmaller() {
        assertEquals(1, ScreenshotPick.sampleSize(1080, 2400))
        assertEquals(2, ScreenshotPick.sampleSize(1440, 3200))
        assertEquals(1, ScreenshotPick.sampleSize(800, 600))
    }
}
