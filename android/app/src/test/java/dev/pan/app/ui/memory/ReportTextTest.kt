package dev.pan.app.ui.memory

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ReportTextTest {
    @Test fun titles() {
        assertEquals("You reported", ReportText.title("his_report"))
        assertEquals("You said something was wrong", ReportText.title("complaint"))
        assertEquals("Sent from the app", ReportText.title("app"))
        assertEquals("The hub noticed", ReportText.title("models"))
        assertEquals("The hub noticed", ReportText.title(null))
    }

    @Test fun plainerFaults() {
        assertEquals("No model could answer, for the router", ReportText.plainWhat("every model failed (router)"))
        assertEquals("No model could answer", ReportText.plainWhat("every model failed"))
        assertEquals("Slow first reply", ReportText.plainWhat("slow first reply"))
        assertEquals("The models", ReportText.plainPart("models"))
    }

    @Test fun turnHow() {
        assertEquals("Hub: pan-gemma-r4, 2.3 s, a question that needs knowledge",
            ReportText.turnHow("world", "ollama:pan-gemma-r4:latest", 2300))
        assertEquals("Cloud: claude-haiku, 1.0 s", ReportText.turnHow(null, "anthropic:claude-haiku", 1000))
        assertNull(ReportText.turnHow(null, null, null))
    }
}
