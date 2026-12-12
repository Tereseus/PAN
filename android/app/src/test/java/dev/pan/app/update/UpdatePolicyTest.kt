package dev.pan.app.update

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdatePolicyTest {
    @Test fun onWifiAndNotInACallItFetches() = assertTrue(UpdatePolicy.fetchAtLaunch(metered = false, inCall = false))
    @Test fun onMobileDataOrAHotspotItWaits() = assertFalse(UpdatePolicy.fetchAtLaunch(metered = true, inCall = false))
    @Test fun duringACallItWaitsEvenOnWifi() = assertFalse(UpdatePolicy.fetchAtLaunch(metered = false, inCall = true))
    @Test fun meteredAndInACallItWaits() = assertFalse(UpdatePolicy.fetchAtLaunch(metered = true, inCall = true))

    // Board 1302: which hub build this app may take.
    private val publicApp = "com.thepanproject.pan"
    private val testApp = "dev.pan.app"

    @Test fun aNewerBuildOfThisAppIsAnUpdate() = assertTrue(UpdatePolicy.isUpdate(publicApp, 260, publicApp, 256))
    @Test fun theSameOrAnOlderBuildIsNot() {
        assertFalse(UpdatePolicy.isUpdate(publicApp, 256, publicApp, 256))
        assertFalse(UpdatePolicy.isUpdate(publicApp, 250, publicApp, 256))
    }
    @Test fun anotherAppsBuildIsNeverAnUpdateHoweverNew() {
        assertFalse(UpdatePolicy.isUpdate(testApp, 999, publicApp, 256))
        assertFalse(UpdatePolicy.isUpdate(publicApp, 999, testApp, 256))
    }
    @Test fun aHubWithNoBuildHasNothing() = assertFalse(UpdatePolicy.isUpdate("", -1, publicApp, 256))

    // Board 1302: the downloaded file itself, read before Android's installer gets it.
    private val key = setOf("aa11")
    private val oldKey = "0f0f"

    @Test fun theRightFileGoesToTheInstaller() =
        assertNull(UpdatePolicy.refuseInstall(publicApp, 260L, key, publicApp, 260, key))

    @Test fun anotherAppIsRefused() {
        val why = UpdatePolicy.refuseInstall(testApp, 260L, key, publicApp, 260, key)
        assertNotNull(why)
        assertTrue(why!!.contains(testApp))
    }

    @Test fun aBuildOtherThanTheOneTheHubNamedIsRefused() =
        assertEquals(
            "the update file is build 259, not build 260 as the hub said, so it was not installed",
            UpdatePolicy.refuseInstall(publicApp, 259L, key, publicApp, 260, key),
        )

    @Test fun anotherKeyIsRefusedInWords() {
        val why = UpdatePolicy.refuseInstall(publicApp, 260L, setOf("bb22"), publicApp, 260, key)
        assertNotNull(why)
        assertTrue(why!!.contains("different key"))
    }

    @Test fun aNewKeyThatRotatedFromThisAppsKeyPasses() =
        // The file's history holds this app's key, then the new one.
        assertNull(UpdatePolicy.refuseInstall(publicApp, 260L, setOf(oldKey, "cc33"), publicApp, 260, setOf(oldKey)))

    @Test fun whatCouldNotBeReadIsLeftToAndroid() {
        assertNull(UpdatePolicy.refuseInstall(null, null, emptySet(), publicApp, 260, key))
        assertNull(UpdatePolicy.refuseInstall(publicApp, 260L, emptySet(), publicApp, 260, key))
        assertNull(UpdatePolicy.refuseInstall(publicApp, 260L, key, publicApp, 260, emptySet()))
    }
}
