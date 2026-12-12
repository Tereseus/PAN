package dev.pan.app.ui.home

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ShownFilesTest {
    @Test fun keptNameTakesTheIdAndTheExtension() {
        assertEquals("mxe2abc123.jpg", ShownFiles.keptName("/api/v1/shown/mxe2abc123", "Cover.JPG"))
        assertEquals("mxe2abc123", ShownFiles.keptName("/api/v1/shown/mxe2abc123", "README"))
        assertEquals("x.png", ShownFiles.keptName("/api/v1/shown/../x", "a.png"))
    }
    @Test fun kinds() {
        assertTrue(ShownFiles.isImage("image/png"))
        assertFalse(ShownFiles.isImage("application/pdf"))
        assertTrue(ShownFiles.isText("application/json"))
    }
    @Test fun badDetailIsNull() {
        assertNull(ShownFiles.parse(null))
        assertNull(ShownFiles.parse("{}"))
    }
}
