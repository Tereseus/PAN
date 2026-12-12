package dev.pan.app.ui.firstrun

import android.Manifest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

// Board 1306: one ask per screen, each with its reason, the microphone first.
class FirstRunTest {
    @Test fun androidFourteenAsksFiveThingsMicrophoneFirst() {
        val asks = FirstRun.asks(34)
        assertEquals(5, asks.size)
        assertEquals(listOf(Manifest.permission.RECORD_AUDIO), asks[0].perms)
        assertTrue(asks.all { it.why.isNotBlank() && it.title.isNotBlank() })
    }

    @Test fun androidTwelveHasNoNotificationAsk() {
        val asks = FirstRun.asks(31)
        assertEquals(4, asks.size)
        assertTrue(asks.none { Manifest.permission.POST_NOTIFICATIONS in it.perms })
    }

    @Test fun everyPermissionTheAppAskedForUpfrontIsStillAsked() {
        val all = FirstRun.asks(34).flatMap { it.perms }.toSet()
        for (p in listOf(Manifest.permission.RECORD_AUDIO, Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION,
                Manifest.permission.READ_CALENDAR, Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT,
                Manifest.permission.POST_NOTIFICATIONS)) assertTrue(p, p in all)
    }
}
