package dev.pan.app.service

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

// Board 1326: an app asked for by name is found among the launcher's apps.
class AppPickTest {
    private val apps = listOf(
        AppPick.App("Maps Go", "com.google.android.apps.mapslite"),
        AppPick.App("Maps", "com.google.android.apps.maps"),
        AppPick.App("Messenger", "com.facebook.orca"),
        AppPick.App("Messages", "com.google.android.apps.messaging"),
        AppPick.App("Google Calendar", "com.google.android.calendar"),
    )

    @Test fun exactLabelWins() = assertEquals("com.facebook.orca", AppPick.pick("messenger", apps)?.pkg)
    @Test fun packageNameWorks() = assertEquals("com.google.android.apps.messaging", AppPick.pick("com.google.android.apps.messaging", apps)?.pkg)
    @Test fun shortestStartWins() = assertEquals("com.google.android.apps.maps", AppPick.pick("map", apps)?.pkg)
    @Test fun containsLast() = assertEquals("com.google.android.calendar", AppPick.pick("calendar", apps)?.pkg)
    @Test fun noneOrBlank() { assertNull(AppPick.pick("Uber", apps)); assertNull(AppPick.pick("  ", apps)) }
}
