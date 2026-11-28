package dev.pan.app.ui.settings

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ReportSendTest {
    @Test fun words() {
        assertEquals("Sent to your hub. It will look at your last few turns.", ReportSend.result(200, true))
        assertTrue(ReportSend.result(null, false).startsWith("Not sent. Your hub could not be reached"))
        assertTrue(ReportSend.result(404, false).contains("older"))
        assertTrue(ReportSend.result(500, false).contains("error 500"))
        assertTrue(ReportSend.result(200, false).startsWith("Not sent"))
        assertEquals("pixel-10-pro", ReportSend.deviceId("Pixel 10 Pro"))
    }
}
