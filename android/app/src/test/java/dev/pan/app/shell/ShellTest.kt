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
        assertTrue(line.startsWith("for p in \$(pgrep -f dev.pan.app.shell.ShellServer); do [ \$p != \$\$ ] && kill \$p; done; sleep 1; "))
        assertTrue(line.contains("; CLASSPATH=/data/app/~~x==/dev.pan.app-y==/base.apk setsid app_process"))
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

    @Test fun phoneUseActionsAreArgumentListsOrDoneInTheServer() {
        assertEquals(listOf("input", "-d", "0", "tap", "540", "2000"), ok("tap", mapOf("x" to 540, "y" to 2000)).argv)
        assertEquals(listOf("input", "-d", "7", "keyevent", "4"), ok("key", mapOf("code" to 4, "display" to 7)).argv)
        assertEquals(listOf("am", "start", "--display", "7", "-a", "android.intent.action.VIEW", "-d", "geo:0,0?q=cafe"),
            ok("start", mapOf("uri" to "geo:0,0?q=cafe", "display" to 7)).argv)
        assertEquals("act", ok("tap", mapOf("x" to 1, "y" to 1)).level)
        val here = ShellCommands.check("text", mapOf("text" to "γεια σου", "display" to 7)) as ShellCommands.Checked.Here
        assertEquals(7, here.display)
        assertTrue(ShellCommands.check("ui_read", emptyMap()) is ShellCommands.Checked.Here)
        assertTrue(ShellCommands.check("start", mapOf("package" to "com.facebook.orca")) is ShellCommands.Checked.Here)
    }

    @Test fun phoneUseRefusesKeysAndValuesOutsideItsList() {
        assertTrue(ShellCommands.check("key", mapOf("code" to 26)) is ShellCommands.Checked.Bad)        // power
        assertTrue(ShellCommands.check("key", mapOf("code" to 24)) is ShellCommands.Checked.Bad)        // volume
        assertTrue(ShellCommands.check("tap", mapOf("x" to "1; reboot", "y" to 2)) is ShellCommands.Checked.Bad)
        assertTrue(ShellCommands.check("start", mapOf("uri" to "http://x y")) is ShellCommands.Checked.Bad)
        assertTrue(ShellCommands.check("hidden_close", mapOf("display" to 0)) is ShellCommands.Checked.Bad)
        assertTrue(ShellCommands.check("text", mapOf("text" to "")) is ShellCommands.Checked.Bad)
    }

    @Test fun displayOfFindsTheScreenACommandAimsAt() {
        assertEquals(7, ShellServer.displayOf(listOf("input", "-d", "7", "tap", "1", "2")))
        assertEquals(9, ShellServer.displayOf(listOf("am", "start", "--display", "9", "-n", "a.b/.C")))
        assertEquals(null, ShellServer.displayOf(listOf("dumpsys", "battery")))
    }

    @Test fun onlyTheSocketOfTheAppsOwnUserIsAnswered() {
        val tcp6 = """  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0000000000000000FFFF00000100007F:B91F 0000000000000000FFFF00000100007F:D2D4 01 00000000:00000000 00:00000000 00000000  2000        0 1 1 0
   1: 0000000000000000FFFF00000100007F:D2D4 0000000000000000FFFF00000100007F:B91F 01 00000000:00000000 00:00000000 00000000 10065        0 2 1 0"""
        // The caller's own row: its local port is the one the server sees, its remote the server's.
        assertEquals(10065, ShellServer.uidOf(0xD2D4, 0xB91F, listOf(tcp6)))
        assertEquals(null, ShellServer.uidOf(0xAAAA, 0xB91F, listOf(tcp6)))
        assertEquals(47_391, 0xB91F)
    }
}
