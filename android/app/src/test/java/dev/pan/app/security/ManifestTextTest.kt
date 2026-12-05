package dev.pan.app.security

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The phone and the hub must work out the same hashes (board 1245): the expected values here are the
 * hub's own (service/src/device-proof.js itemHash and manifestHash) for the same inputs.
 */
class ManifestTextTest {
    @Test fun turnItemMatchesTheHub() {
        assertEquals("2f9d010f40b8059d374e9ccdfe3d794989e301a1b680acb5a051fb863d2f6974", ManifestText.turnItem("k1", "what time is it"))
        // Greek and Japanese go in as UTF-8 on both sides.
        assertEquals("f551a26124e41b95ed928e881284267ef6f3b6cfcfc97378ef1df24b13110aac", ManifestText.turnItem("k2", "τι ώρα είναι 今何時"))
    }

    @Test fun manifestTextMatchesTheHub() {
        val body = ManifestText.build("pixel-6-pro", 100, "-", listOf("turn" to ManifestText.turnItem("k1", "what time is it")))
        assertEquals("pan-manifest-1\ndevice pixel-6-pro\nminute 100\nprev -\nitem turn 2f9d010f40b8059d374e9ccdfe3d794989e301a1b680acb5a051fb863d2f6974", body)
        assertEquals("dbadf5164fabece3f40b3148e216276f957c6cb7b70919504577366022289eda", ManifestText.sha256Hex(body))
    }
}
