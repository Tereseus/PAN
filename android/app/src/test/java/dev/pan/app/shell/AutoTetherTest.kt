package dev.pan.app.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Board 1232: the USB state, his own yes, and the kept hosts. decide and learn are in ShellTest. */
class AutoTetherTest {
    @Test fun aChargerIsNoHost() {
        assertEquals(AutoTether.Usb(host = false, tether = false), AutoTether.usb(connected = false, functions = setOf("ncm")))
    }

    @Test fun aHostWithNcmOrRndisIsTethering() {
        assertEquals(AutoTether.Usb(host = true, tether = true), AutoTether.usb(true, setOf("ncm", "adb")))
        assertEquals(AutoTether.Usb(host = true, tether = true), AutoTether.usb(true, setOf("rndis")))
        assertEquals(AutoTether.Usb(host = true, tether = false), AutoTether.usb(true, setOf("mtp", "adb")))
    }

    @Test fun heTurnedItOnHimselfInTheCar() {
        val off = AutoTether.Usb(true, false)
        val on = AutoTether.Usb(true, true)
        assertTrue(AutoTether.hisOwnYes(off, on, oursPending = false, bluetoothNow = setOf("Test Car")))
        // ΠAN turned it on, not him.
        assertFalse(AutoTether.hisOwnYes(off, on, oursPending = true, bluetoothNow = setOf("Test Car")))
        // Nothing around to know the host by.
        assertFalse(AutoTether.hisOwnYes(off, on, oursPending = false, bluetoothNow = emptySet()))
        // Already on when ΠAN started: nobody knows who turned it on.
        assertFalse(AutoTether.hisOwnYes(null, on, oursPending = false, bluetoothNow = setOf("Test Car")))
        // Still on, no change.
        assertFalse(AutoTether.hisOwnYes(on, on, oursPending = false, bluetoothNow = setOf("Test Car")))
    }

    @Test fun aKnownCarTurnsItOnNextPlug() {
        val known = AutoTether.learn(emptyList(), "bt:Test Car", "Test Car", setOf("Test Car"))
        assertEquals(AutoTether.Decision.TurnOn("plugged into Test Car"),
            AutoTether.decide("known", true, false, setOf("Test Car"), known, false))
        assertTrue(AutoTether.decide("off", true, false, setOf("Test Car"), known, false) is AutoTether.Decision.Nothing)
        // The default is "known" (the owner, Dec 10): a taught car tethers, an unknown cable is asked about.
        assertEquals(AutoTether.Decision.TurnOn("plugged into Test Car"),
            AutoTether.decide(AutoTether.DEFAULT_MODE, true, false, setOf("Test Car"), known, false))
        assertTrue(AutoTether.decide(AutoTether.DEFAULT_MODE, true, false, setOf("Other Car"), known, false) is AutoTether.Decision.Ask)
    }

    @Test fun hostsSurviveSaving() {
        val known = listOf(
            AutoTether.KnownHost("bt:Test Car", "Test Car", setOf("Test Car")),
            AutoTether.KnownHost("bt:A, B", "A, B", setOf("A", "B")),
        )
        assertEquals(known, AutoTether.load(AutoTether.save(known)))
        assertEquals(emptyList<AutoTether.KnownHost>(), AutoTether.load(null))
        assertEquals(emptyList<AutoTether.KnownHost>(), AutoTether.load("junk"))
    }
}
