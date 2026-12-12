package dev.pan.app.ui.settings

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

// Board 1323: screen control reads as on only when Android lists ΠAN's own service.
class ScreenControlTest {
    private val full = "com.thepanproject.pan/dev.pan.app.service.PanAccessibilityService"
    private val short = "com.thepanproject.pan/dev.pan.app.service.PanAccessibilityService"

    @Test fun onWhenListedAmongOthers() {
        assertTrue(ScreenControl.onIn("com.other/.Svc:$full", full, short))
    }

    @Test fun offWhenNotListedOrEmpty() {
        assertFalse(ScreenControl.onIn("com.other/.Svc", full, short))
        assertFalse(ScreenControl.onIn(null, full, short))
        assertFalse(ScreenControl.onIn("dev.pan.app/dev.pan.app.service.PanAccessibilityService", full, short))
    }
}
