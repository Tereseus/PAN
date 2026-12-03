package dev.pan.app.update

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The words at the top of Home while an update runs (the owner, Dec 3: "Put a percentage up there"). */
class UpdateStatusTest {
    @After fun clear() = UpdateStatus.done()

    @Test fun nothingWhenIdle() {
        assertNull(UpdateStatus.label(null, 1_000L))
    }

    @Test fun percentWhileUpdating() {
        UpdateStatus.updating(45, now = 1_000L)
        assertEquals("Updating 45%", UpdateStatus.label(UpdateStatus.stage.value, 2_000L))
    }

    @Test fun percentIsKeptInRange() {
        UpdateStatus.updating(140, now = 1_000L)
        assertEquals("Updating 100%", UpdateStatus.label(UpdateStatus.stage.value, 1_000L))
        UpdateStatus.updating(-5, now = 1_000L)
        assertEquals("Updating 0%", UpdateStatus.label(UpdateStatus.stage.value, 1_000L))
    }

    @Test fun installingAtTheHandOff() {
        UpdateStatus.updating(95, now = 1_000L)
        UpdateStatus.installing(now = 2_000L)
        assertEquals("Installing", UpdateStatus.label(UpdateStatus.stage.value, 2_500L))
    }

    @Test fun doneClearsIt() {
        UpdateStatus.installing(now = 1_000L)
        UpdateStatus.done()
        assertNull(UpdateStatus.label(UpdateStatus.stage.value, 1_000L))
    }

    @Test fun anOldReportIsNotShown() {
        UpdateStatus.updating(30, now = 1_000L)
        assertNull(UpdateStatus.label(UpdateStatus.stage.value, 1_000L + UpdateStatus.STALE_MS + 1))
    }

    @Test fun spanMapsAStepOntoTheWhole() {
        assertEquals(0, UpdateStatus.span(0f, 0, 80))
        assertEquals(40, UpdateStatus.span(0.5f, 0, 80))
        assertEquals(80, UpdateStatus.span(2f, 0, 80))
        assertEquals(90, UpdateStatus.span(1f, 0, 90))
    }
}
