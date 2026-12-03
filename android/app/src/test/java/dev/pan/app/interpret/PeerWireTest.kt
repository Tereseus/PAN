package dev.pan.app.interpret

import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.IOException

/** Two phones agree on a key and a code, and talk sealed (board 1202). */
class PeerWireTest {
    private fun pass(m: JSONObject) = JSONObject(m.toString())   // as it goes over the wire

    private fun shake(): Pair<PeerHandshake, PeerHandshake> {
        val a = PeerHandshake(asking = true, myName = "Pixel 10 Pro", myLang = "en")
        val b = PeerHandshake(asking = false, myName = "Τηλέφωνο", myLang = "el")
        val hello = a.first()
        assertTrue(!hello.has("pub"))                    // the asker only commits at first
        val back = b.onPeer(pass(hello))!!
        val reveal = a.onPeer(pass(back))!!
        assertNull(b.onPeer(pass(reveal)))
        return a to b
    }

    @Test fun bothSeeTheSameCodeAndNames() {
        val (a, b) = shake()
        assertEquals(6, a.code!!.length)
        assertEquals(a.code, b.code)
        assertEquals("Τηλέφωνο", a.theirName); assertEquals("el", a.theirLang)
        assertEquals("Pixel 10 Pro", b.theirName); assertEquals("en", b.theirLang)
    }

    @Test fun anotherTalkAnotherCode() {
        val codes = (1..5).map { shake().first.code }
        assertTrue(codes.toSet().size > 1)
    }

    @Test fun sealedBothWays() {
        val (a, b) = shake()
        val ca = a.cipher(); val cb = b.cipher()
        val line = PeerLine("How much is it?", "en", "How much is it?", "Πόσο κάνει;", "el")
        val got = PeerLine.of(JSONObject(String(cb.open(ca.seal(line.json().toString().toByteArray())))))
        assertEquals(line, got)
        assertEquals("ok", String(ca.open(cb.seal("ok".toByteArray()))))
    }

    @Test fun aChangedMessageIsRefused() {
        val (a, b) = shake()
        val s = a.cipher().seal("yes".toByteArray())
        s[s.size - 1] = (s[s.size - 1].toInt() xor 1).toByte()
        try { b.cipher().open(s); fail() } catch (e: IOException) { }
    }

    @Test fun anOldMessageSentAgainIsRefused() {
        val (a, b) = shake()
        val ca = a.cipher(); val cb = b.cipher()
        val first = ca.seal("one".toByteArray())
        cb.open(first)
        try { cb.open(first); fail() } catch (e: IOException) { }
        assertEquals("two", String(cb.open(ca.seal("two".toByteArray()))))
    }

    @Test fun aKeyNotTheOnePromisedIsRefused() {
        val a = PeerHandshake(true, "A", "en")
        val b = PeerHandshake(false, "B", "ja")
        val back = b.onPeer(pass(a.first()))!!
        val reveal = a.onPeer(pass(back))!!
        // Someone in between swaps in their own key after seeing B's.
        val other = PeerHandshake(true, "M", "en")
        other.first(); val otherReveal = other.onPeer(pass(PeerHandshake(false, "X", "ja").onPeer(pass(other.first()))!!))!!
        reveal.put("pub", otherReveal.getString("pub"))
        try { b.onPeer(pass(reveal)); fail() } catch (e: IOException) { assertTrue(e.message!!.contains("promised")) }
    }

    @Test fun someoneInBetweenGetsOtherCodes() {
        // A talks to M, M talks to B: each half is its own handshake, so the codes differ.
        val a = PeerHandshake(true, "A", "en"); val m1 = PeerHandshake(false, "A", "el")
        m1.onPeer(pass(a.first()))!!.let { a.onPeer(pass(it)) }!!.let { m1.onPeer(pass(it)) }
        val m2 = PeerHandshake(true, "A", "en"); val b = PeerHandshake(false, "B", "el")
        b.onPeer(pass(m2.first()))!!.let { m2.onPeer(pass(it)) }!!.let { b.onPeer(pass(it)) }
        assertEquals(a.code, m1.code); assertEquals(m2.code, b.code)
        assertNotEquals(a.code, b.code)
    }

    @Test fun outOfTurnIsRefused() {
        val b = PeerHandshake(false, "B", "ja")
        try { b.onPeer(JSONObject().put("t", "reveal").put("pub", "AA==").put("nonce", "AA==")); fail() } catch (e: IOException) { }
        try { b.onPeer(JSONObject().put("t", "hello").put("v", 2).put("lang", "en").put("commit", "AA==")); fail() } catch (e: IOException) { }
    }

    @Test fun framesRoundTrip() {
        val buf = ByteArrayOutputStream()
        PeerFrames.write(DataOutputStream(buf), "one".toByteArray())
        PeerFrames.write(DataOutputStream(buf), ByteArray(0))
        val inp = DataInputStream(ByteArrayInputStream(buf.toByteArray()))
        assertArrayEquals("one".toByteArray(), PeerFrames.read(inp))
        assertEquals(0, PeerFrames.read(inp).size)
        val big = ByteArrayOutputStream().also { DataOutputStream(it).writeInt(PeerFrames.MAX + 1) }
        try { PeerFrames.read(DataInputStream(ByteArrayInputStream(big.toByteArray()))); fail() } catch (e: IOException) { }
    }

    @Test fun lineJson() {
        val l = PeerLine("こんにちは", "ja", pivot = "Hello", final = false)
        val back = PeerLine.of(JSONObject(l.json().toString()))!!
        assertEquals(l, back)
        assertNull(PeerLine.of(JSONObject().put("text", "x")))
        // A say without its language is not kept.
        assertNull(PeerLine.of(PeerLine("a", "en", say = "b").json())!!.say)
    }

    @Test fun advert() {
        val name = "Το τηλέφωνό μου με πολύ μακρύ όνομα"
        val cut = PeerAdvert.cut(name, 20)
        assertTrue(cut.size <= 20)
        assertTrue(name.startsWith(String(cut, Charsets.UTF_8)))
        val ad = PeerAdvert.make(0x85, "el", name)
        assertTrue(ad.size <= 27)
        val p = PeerAdvert.parse(ad)!!
        assertEquals(0x85, p.psm); assertEquals("el", p.lang); assertEquals(String(cut, Charsets.UTF_8), p.name)
        assertEquals(0x1234, PeerAdvert.parse(PeerAdvert.make(0x1234, "ja", "x"))!!.psm)
        assertNull(PeerAdvert.parse(byteArrayOf(1, 2, 3, 4, 5, 6)))
        assertNull(PeerAdvert.parse(null))
    }
}
