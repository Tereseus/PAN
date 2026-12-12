package dev.pan.app.ui.memory

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Board 1276: what goes to the ΠAN team never carries his words or the turns. */
class TeamReportTest {
    private val row = ReportRow(
        id = 1, kind = "complaint", part = "router", what = "x", version = "v1", detail = "", lastAt = null, times = 1,
        hisWords = "my private words about my brother", diagnosis = "The web search was not offered to the smart model.",
        diagnosisModel = "Claude", craft = "Craft-3", appVersion = "0.5.146",
        turns = listOf(ReportTurn(null, "a private line", "a reply", null, null, null)),
    )

    @Test fun onlyTheDiagnosisGoes() {
        val body = ReportText.teamReport(row)
        assertTrue(body.contains("The web search was not offered"))
        assertFalse(body.contains("private"))
        assertTrue(body.contains("app 0.5.146"))
    }

    @Test fun theAddressIsTheProjectsNewIssue() {
        val url = ReportText.teamIssueUrl(row)
        assertTrue(url.startsWith("https://github.com/Tereseus/PAN/issues/new?title="))
        assertFalse(url.contains("private"))
    }
}
