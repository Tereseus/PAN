package dev.pan.app.vpn

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.net.InetAddress
import java.net.ServerSocket
import java.security.KeyPairGenerator
import java.security.Signature
import java.util.Base64

/**
 * The address record reader against a record pan-link made (tlsrotate_test.go
 * TestWriteKotlinVector, random test keys), and Ed25519 against the JDK's own.
 */
class HubRecordTest {

    private val key = "xDOeUn947lW0DLcW8wlEUlcW8V5kVvshEIFbvCfjveI="
    private val secret = "ZhGULBvZ5LrO1l+oVw2q8vKCKVHjWwroGrlW7i96wK8="
    private val pin = "74jlUvLrAC7JzQt0RdyNa3Jd2GeYERn3zFMfLWBhUew"
    private val z = "ao33hwu9xdzfmpycshmxgnkrkjmtphk6ctmxseeoofp5aj9dzzty"
    private val body = Base64.getDecoder().decode(
        "UYK7P/gTt4B+myu/NcNpET4JM48gj80Kryo2o5gQ09aF8OMURiZP1dhFlYQxsiKhNmwxWj1mEhegOmvcRsytAAAGKISjQPAAAACEAAAAAAIAAAAABF9wYW4AABAAAQAAASwAbQVwYW49MWZoMnp2U2NsMUdRdjJvZ2lTREE2b2JjRnN4RVM4NmJyc1J6Szl0SHhjekg4M0dfVWZkTVRYX0NxdjFkMFJTbXZ3eEN5SFJhTXJNcXhUU2g3WFlmbmV4SXhpS1FMY2MtOUxqMmZBX2cHX3BhbnRscwAAEAABAAABLACBCHBhbnRscz0xd2x1REExNUdkMV9vVk1vcDBsd1dGLXhudUx2d2Y4Q2xUOHpVT1NZR0dKRnRtVnJYaGJkT0NPVmNITi1VdU1IU1FfM0NVTzMtRXpuRlkzXzlMNEZYRXZKUXN0eDdpU1Nva0xSd1pZSUhHZXFWd0RSMl9qOXdFRU5v")
    private val pub = Base64.getDecoder().decode(key)
    private val sec = Base64.getDecoder().decode(secret)

    @Test fun readsARecordGoMade() {
        val f = HubRecord.read(pub, sec, body)
        assertEquals(listOf("[2001:db8::7]:41720", "192.0.2.20:41720"), f.addrs)
        assertEquals(1733400000000000L, f.seq)
        assertEquals(41721, f.tlsPort)
        assertEquals(listOf(pin), f.tlsPins)
        assertEquals(z, HubRecord.zbase32(pub))
    }

    @Test fun refusesAnyChange() {
        for (i in listOf(3, 66, 80, body.size - 5)) {
            val bad = body.copyOf().also { it[i] = (it[i].toInt() xor 1).toByte() }
            try { HubRecord.read(pub, sec, bad); fail("flipped byte $i accepted") } catch (_: Exception) {}
        }
        val otherSecret = ByteArray(32) { 7 }
        try { HubRecord.read(pub, otherSecret, body); fail("opened with another secret") } catch (_: Exception) {}
        val otherKey = pub.copyOf().also { it[0] = (it[0].toInt() xor 4).toByte() }
        try { HubRecord.read(otherKey, sec, body); fail("checked out against another key") } catch (_: Exception) {}
    }

    @Test fun ed25519MatchesTheJdk() {
        val g = KeyPairGenerator.getInstance("Ed25519")
        repeat(20) { i ->
            val kp = g.generateKeyPair()
            val raw = kp.public.encoded.takeLast(32).toByteArray() // X.509 SPKI: the key is the last 32 bytes
            val msg = ByteArray(i * 13) { (it * 31 + i).toByte() }
            val sig = Signature.getInstance("Ed25519").apply { initSign(kp.private); update(msg) }.sign()
            assertTrue("good signature $i", HubRecord.Ed25519.verify(raw, msg, sig))
            val bad = sig.copyOf().also { it[i % 64] = (it[i % 64].toInt() xor 1).toByte() }
            assertFalse("bad signature $i", HubRecord.Ed25519.verify(raw, msg, bad))
            assertFalse("other message $i", HubRecord.Ed25519.verify(raw, msg + 1, sig))
        }
    }

    @Test fun rfc8032Vector() {
        // RFC 8032 section 7.1, TEST 2.
        val pk = hex("3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c")
        val sig = hex("92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da" +
            "085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00")
        assertTrue(HubRecord.Ed25519.verify(pk, byteArrayOf(0x72), sig))
    }

    @Test fun hchachaVector() {
        // draft-irtf-cfrg-xchacha section 2.2.1.
        val k = hex("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f")
        val n = hex("000000090000004a0000000031415927")
        assertArrayEquals(hex("82413b4227b27bfed30e42508a877d73a0f9e4d58a74a853c12ec41326d3ecdc"), HubRecord.hchacha20(k, n))
    }

    @Test fun findsTheNewestOnRelays() {
        // Two relays: one has the record, one has nothing. The newest that checks out wins.
        val good = relay(200, body)
        val none = relay(404, ByteArray(0))
        try {
            val f = HubRecord.find(key, secret, 0L, listOf(none.first, good.first), 5_000)
            assertEquals(41721, f.tlsPort)
            try { HubRecord.find(key, secret, f.seq + 1, listOf(good.first), 5_000); fail("older record accepted") } catch (_: java.io.IOException) {}
        } finally { good.second.close(); none.second.close() }
    }

    /** A stand-in Pkarr relay on loopback: [answer] with [status] for this hub's key, 404 for any other. */
    private fun relay(status: Int, answer: ByteArray): Pair<String, ServerSocket> {
        val ss = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
        Thread {
            while (!ss.isClosed) {
                val c = try { ss.accept() } catch (_: Exception) { break }
                c.use {
                    val first = c.getInputStream().bufferedReader().readLine() ?: return@use
                    val path = first.split(" ").getOrElse(1) { "" }
                    val (code, b) = if (path == "/$z") status to answer else 404 to ByteArray(0)
                    c.getOutputStream().write("HTTP/1.1 $code X\r\nContent-Length: ${b.size}\r\nConnection: close\r\n\r\n".toByteArray() + b)
                }
            }
        }.apply { isDaemon = true }.start()
        return "http://127.0.0.1:${ss.localPort}" to ss
    }

    private fun hex(s: String) = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
}
