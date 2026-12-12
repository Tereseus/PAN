package dev.pan.app.service

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MoneyLockTest {
    @Test fun readsThePlayCategory() {
        assertEquals("FINANCE", MoneyLock.categoryOf("""..."applicationCategory":"FINANCE","operatingSystem"..."""))
        assertEquals("COMMUNICATION", MoneyLock.categoryOf("""{"applicationCategory" : "COMMUNICATION"}"""))
        assertNull(MoneyLock.categoryOf("<html>nothing here</html>"))
    }

    @Test fun findsTheSiteInAnAddressBar() {
        assertEquals("chase.com", MoneyLock.hostOf("https://www.chase.com/personal/login?x=1"))
        assertEquals("secure.chase.com", MoneyLock.hostOf("secure.chase.com"))
        assertEquals("example.com", MoneyLock.hostOf("http://user@example.com:443/"))
        assertNull(MoneyLock.hostOf("search for chase"))
        assertNull(MoneyLock.hostOf(""))
    }

    @Test fun aSiteIsLockedWithEveryPartOfIt() {
        val sites = setOf("chase.com", "nbg.gr")
        assertTrue(MoneyLock.siteLocked("chase.com", sites))
        assertTrue(MoneyLock.siteLocked("secure01b.chase.com", sites))
        assertTrue(MoneyLock.siteLocked("www.nbg.gr", sites))
        assertFalse(MoneyLock.siteLocked("notchase.com", sites))
        assertFalse(MoneyLock.siteLocked("com", sites))
        assertFalse(MoneyLock.siteLocked(null, sites))
    }

    @Test fun moneyAppsAreLockedEvenToOpen() {
        assertTrue(MoneyLock.verdictFor(MoneyLock.Kind.MONEY, "Chase", justOpen = true).locked)
        assertTrue(MoneyLock.verdictFor(MoneyLock.Kind.MONEY, "Chase", justOpen = false).locked)
        // An app whose kind is not known may be brought to the front, never read or touched.
        assertFalse(MoneyLock.verdictFor(MoneyLock.Kind.UNKNOWN, "X", justOpen = true).locked)
        assertTrue(MoneyLock.verdictFor(MoneyLock.Kind.UNKNOWN, "X", justOpen = false).locked)
        assertFalse(MoneyLock.verdictFor(MoneyLock.Kind.PLAIN, "Maps", justOpen = false).locked)
    }

    @Test fun theAddressComesFromTheBrowsersOwnBar() {
        fun read(id: String, text: String) = JSONObject().put("package", "com.android.chrome")
            .put("elements", JSONArray().put(JSONObject().put("id", id).put("text", text)))
        assertEquals("chase.com", MoneyLock.addressOn(read("com.android.chrome:id/url_bar", "chase.com/login")))
        assertEquals("nbg.gr", MoneyLock.addressOn(read("org.mozilla.firefox:id/mozac_browser_toolbar_url_view", "https://www.nbg.gr")))
        // A text box on the page that happens to hold an address is not the address bar.
        assertNull(MoneyLock.addressOn(read("com.android.chrome:id/search_box", "chase.com")))
    }
}
