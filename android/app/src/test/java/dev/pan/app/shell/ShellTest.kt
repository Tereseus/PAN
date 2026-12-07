package dev.pan.app.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ShellTest {
    private fun ok(action: String, args: Map<String, Any?>) = ShellCommands.check(action, args) as ShellCommands.Checked.Ok

    @Test fun namedActionsBecomeArgumentLists() {
        assertEquals(listOf("dumpsys", "battery"), ok("dumpsys", mapOf("service" to "battery")).argv)
        assertEquals(listOf("svc", "usb", "setFunctions", "ncm"), ok("usb_tether", mapOf("on" to true)).argv)
        assertEquals(listOf("svc", "usb", "setFunctions"), ok("usb_tether", mapOf("on" to false)).argv)
        assertEquals("act", ok("force_stop", mapOf("package" to "com.android.ar.camera")).level)
        assertEquals(listOf("settings", "put", "global", "adb_wifi_enabled", "1"),
            ok("settings_put", mapOf("namespace" to "global", "key" to "adb_wifi_enabled", "value" to "1")).argv)
    }

    @Test fun grantNamesThisAppsOwnPackage() {
        // dev.pan.app in debug builds (these tests), com.thepanproject.pan in the release build.
        assertEquals(listOf("pm", "grant", dev.pan.app.BuildConfig.APPLICATION_ID, "android.permission.WRITE_SECURE_SETTINGS"),
            ok("grant_secure_settings", emptyMap()).argv)
        assertEquals("dev.pan.app", dev.pan.app.BuildConfig.APPLICATION_ID)
    }

    @Test fun refusesWhatCouldCarryASecondCommand() {
        val bad = listOf(
            "rm" to mapOf<String, Any?>(),
            "dumpsys" to mapOf("service" to "battery; reboot"),
            "force_stop" to mapOf("package" to "a.b && reboot"),
            "settings_put" to mapOf("namespace" to "global", "key" to "k", "value" to "\$(id)"),
            "install" to mapOf("path" to "/sdcard/../data/x.apk"),
            "usb_tether" to mapOf("on" to "yes"),
        )
        for ((a, args) in bad) assertTrue("$a $args", ShellCommands.check(a, args) is ShellCommands.Checked.Bad)
    }

    @Test fun startLineNamesTheAppAndOnlyTheApp() {
        val line = ShellStart.command("/data/app/~~x==/dev.pan.app-y==/base.apk", 10_234)
        assertTrue(line.startsWith("CLASSPATH=/data/app/~~x==/dev.pan.app-y==/base.apk setsid app_process"))
        assertTrue(line.contains("dev.pan.app.shell.ShellServer 10234 "))
        assertTrue(runCatching { ShellStart.command("/x.apk; reboot", 10_234) }.isFailure)
        assertTrue(runCatching { ShellStart.command("/x/base.apk", 2000) }.isFailure)
    }

    @Test fun autoTetherOnlyForKnownHostsUnlessAskedOrAlways() {
        val car = AutoTether.KnownHost("trinket-for-arm64", "the car screen", setOf("AA:BB"))
        val known = listOf(car)
        assertTrue(AutoTether.decide("off", true, false, setOf("AA:BB"), known, false) is AutoTether.Decision.Nothing)
        assertTrue(AutoTether.decide("known", false, false, setOf("AA:BB"), known, false) is AutoTether.Decision.Nothing)
        assertTrue(AutoTether.decide("known", true, true, setOf("AA:BB"), known, false) is AutoTether.Decision.Nothing)
        assertEquals(AutoTether.Decision.TurnOn("plugged into the car screen"), AutoTether.decide("known", true, false, setOf("AA:BB", "CC"), known, false))
        assertTrue(AutoTether.decide("known", true, false, setOf("ZZ"), known, false) is AutoTether.Decision.Ask)
        assertTrue(AutoTether.decide("known", true, false, emptySet(), known, true) is AutoTether.Decision.Nothing)
        assertTrue(AutoTether.decide("always", true, false, emptySet(), emptyList(), false) is AutoTether.Decision.TurnOn)
    }

    @Test fun learnKeepsTheBluetoothSeenAtHello() {
        val a = AutoTether.learn(emptyList(), "trinket-for-arm64", "car", setOf("AA:BB"))
        val b = AutoTether.learn(a, "trinket-for-arm64", "car", setOf("DD"))
        assertEquals(setOf("AA:BB", "DD"), b.single().bluetooth)
        assertEquals(b, AutoTether.learn(b, "x", "y", emptySet()))
    }
}
