package dev.pan.app.vpn

import java.io.ByteArrayOutputStream
import java.math.BigInteger
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * The hub's address record (pan-link record.go), read by the HTTPS link: the Kotlin twin of
 * FindHubFull, for a phone with no Go in it (the China edition) and for HTTPS mode in the full
 * one. Nothing from Android in it, so desktop tests check it against a record Go made.
 *
 * The record sits on Pkarr's public relays: signed with the hub's Ed25519 record key (the
 * phone got its public half when it paired, over the pinned connection), the addresses and
 * the HTTPS part sealed with XChaCha20-Poly1305 under the record secret. Nothing of ours runs
 * anywhere: the relays are public, and a relay can only fail to answer or answer with an older
 * record, which is refused by its sequence number.
 */
object HubRecord {

    val RELAYS = listOf("https://relay.pkarr.org", "https://pkarr.pubky.org", "https://pkarr.pubky.app")

    /** What the record says: addresses best first, its sequence number, the HTTPS port and pins. */
    data class Found(val addrs: List<String>, val seq: Long, val tlsPort: Int, val tlsPins: List<String>)

    private const val MAX_VALUE = 1000

    /** How Pkarr writes a public key in a relay's URL. */
    fun zbase32(b: ByteArray): String {
        val alphabet = "ybndrfg8ejkmcpqxot1uwisza345h769"
        val out = StringBuilder()
        var buf = 0L
        var bits = 0
        for (c in b) {
            buf = (buf shl 8) or (c.toLong() and 0xff)
            bits += 8
            while (bits >= 5) {
                out.append(alphabet[((buf shr (bits - 5)) and 31).toInt()])
                bits -= 5
            }
        }
        if (bits > 0) out.append(alphabet[((buf shl (5 - bits)) and 31).toInt()])
        return out.toString()
    }

    /**
     * Checks a relay's answer (signature, sequence number, DNS packet) against the hub's record
     * key and opens it with the record secret. Throws when anything does not check out.
     */
    fun read(pub: ByteArray, secret: ByteArray, body: ByteArray): Found {
        require(body.size in 72..(72 + MAX_VALUE)) { "address record has the wrong size" }
        val sig = body.copyOfRange(0, 64)
        val seqBytes = body.copyOfRange(64, 72)
        val v = body.copyOfRange(72, body.size)
        val seq = java.nio.ByteBuffer.wrap(seqBytes).long
        val signable = "3:seqi${java.lang.Long.toUnsignedString(seq)}e1:v${v.size}:".toByteArray() + v
        require(Ed25519.verify(pub, signable, sig)) { "address record signature doesn't match the hub's key" }
        val main = txtStrings(v, "_pan") ?: throw IllegalArgumentException("no PAN Link address in the record")
        require(main.size >= 2 && main[0] == "pan=1") { "not a PAN Link address record" }
        val addrs = String(open(secret, main.drop(1).joinToString(""), "pan=1")).split(",").filter { it.isNotBlank() }
        var port = 0
        var pins = emptyList<String>()
        runCatching {
            val t = txtStrings(v, "_pantls") ?: return@runCatching
            if (t.size < 2 || t[0] != "pantls=1") return@runCatching
            val parts = String(open(secret, t.drop(1).joinToString(""), "pantls=1")).split(",")
            val p = parts[0].toInt()
            val ps = parts.drop(1).filter { it.length == 43 }
            if (p in 1..65535 && ps.isNotEmpty()) { port = p; pins = ps }
        }
        return Found(addrs, seq, port, pins)
    }

    /**
     * Asks every relay at once and takes the newest record that checks out. One older than
     * [minSeq] (the newest this phone has used) is refused. Blocking; at most [timeoutMs].
     */
    fun find(keyB64: String, secretB64: String, minSeq: Long, relays: List<String> = RELAYS, timeoutMs: Long = 15_000): Found {
        val pub = Base64.getDecoder().decode(keyB64)
        val secret = Base64.getDecoder().decode(secretB64)
        require(pub.size == 32 && secret.size == 32) { "this pairing has no address record keys yet" }
        val z = zbase32(pub)
        val pool = Executors.newFixedThreadPool(relays.size.coerceAtLeast(1)) { r -> Thread(r, "PanRecord").apply { isDaemon = true } }
        try {
            val jobs = relays.map { r -> pool.submit<Found> { read(pub, secret, get("${r.trimEnd('/')}/$z", timeoutMs.toInt())) } }
            val deadline = System.currentTimeMillis() + timeoutMs
            var best: Found? = null
            var firstErr: Throwable? = null
            for (j in jobs) {
                val f = runCatching { j.get((deadline - System.currentTimeMillis()).coerceAtLeast(1), TimeUnit.MILLISECONDS) }
                    .onFailure { if (firstErr == null) firstErr = it.cause ?: it }
                    .getOrNull() ?: continue
                if (best == null || java.lang.Long.compareUnsigned(f.seq, best.seq) > 0) best = f
            }
            val b = best ?: throw java.io.IOException("no relay had the address record: ${firstErr?.message}")
            if (java.lang.Long.compareUnsigned(b.seq, minSeq) < 0) throw java.io.IOException("the relays only have an older address record")
            return b
        } finally {
            pool.shutdownNow()
        }
    }

    private fun get(url: String, timeoutMs: Int): ByteArray {
        val c = URL(url).openConnection() as HttpURLConnection
        try {
            c.connectTimeout = timeoutMs
            c.readTimeout = timeoutMs
            when (c.responseCode) {
                200 -> {}
                404 -> throw java.io.IOException("no address record for this hub")
                else -> throw java.io.IOException("relay answered ${c.responseCode}")
            }
            val out = ByteArrayOutputStream()
            val buf = ByteArray(2048)
            c.inputStream.use { i ->
                while (out.size() <= 72 + MAX_VALUE) {
                    val n = i.read(buf)
                    if (n < 0) break
                    out.write(buf, 0, n)
                }
            }
            return out.toByteArray()
        } finally {
            c.disconnect()
        }
    }

    // ---- The DNS packet (pan-link txtPacket / txtStrings) ----

    /** The strings of the TXT record at [name] in a DNS packet, or null when there is none. */
    fun txtStrings(p: ByteArray, name: String): List<String>? {
        fun u16(o: Int) = ((p[o].toInt() and 0xff) shl 8) or (p[o + 1].toInt() and 0xff)
        require(p.size >= 12) { "damaged address record" }
        val qd = u16(4)
        val an = u16(6)
        var off = 12
        repeat(qd) {
            val (_, next) = readName(p, off)
            require(next + 4 <= p.size) { "damaged address record" }
            off = next + 4
        }
        repeat(an) {
            val (n, next) = readName(p, off)
            require(next + 10 <= p.size) { "damaged address record" }
            val typ = u16(next)
            val rdlen = u16(next + 8)
            val start = next + 10
            require(start + rdlen <= p.size) { "damaged address record" }
            if (typ == 16 && n.equals(name, ignoreCase = true)) {
                val out = ArrayList<String>()
                var i = start
                while (i < start + rdlen) {
                    val l = p[i].toInt() and 0xff
                    require(i + 1 + l <= start + rdlen) { "damaged address record" }
                    out.add(String(p, i + 1, l, Charsets.ISO_8859_1))
                    i += 1 + l
                }
                return out
            }
            off = start + rdlen
        }
        return null
    }

    private fun readName(p: ByteArray, start: Int): Pair<String, Int> {
        val labels = ArrayList<String>()
        var off = start
        var next = -1
        var hops = 0
        while (hops < 16) {
            require(off < p.size) { "name runs off the packet" }
            val l = p[off].toInt() and 0xff
            when {
                l == 0 -> return labels.joinToString(".") to (if (next < 0) off + 1 else next)
                l and 0xC0 == 0xC0 -> {
                    require(off + 1 < p.size) { "name runs off the packet" }
                    if (next < 0) next = off + 2
                    off = ((l and 0x3F) shl 8) or (p[off + 1].toInt() and 0xff)
                    hops++
                }
                else -> {
                    require(off + 1 + l <= p.size) { "name runs off the packet" }
                    labels.add(String(p, off + 1, l, Charsets.ISO_8859_1))
                    off += 1 + l
                }
            }
        }
        throw IllegalArgumentException("name loops")
    }

    // ---- XChaCha20-Poly1305, as Go's chacha20poly1305.NewX seals ----

    /** Opens base64url (no padding) of nonce(24) + ciphertext + tag, with [ad] as associated data. */
    fun open(key: ByteArray, sealedB64: String, ad: String): ByteArray {
        val sealed = Base64.getUrlDecoder().decode(sealedB64)
        require(sealed.size >= 24 + 16) { "damaged address record" }
        val sub = hchacha20(key, sealed.copyOfRange(0, 16))
        val nonce = ByteArray(12).also { System.arraycopy(sealed, 16, it, 4, 8) }
        val c = runCatching { Cipher.getInstance("ChaCha20-Poly1305") }
            .recoverCatching { Cipher.getInstance("ChaCha20/Poly1305/NoPadding") }.getOrThrow()
        c.init(Cipher.DECRYPT_MODE, SecretKeySpec(sub, "ChaCha20"), IvParameterSpec(nonce))
        c.updateAAD(ad.toByteArray())
        return try {
            c.doFinal(sealed, 24, sealed.size - 24)
        } catch (e: Exception) {
            throw IllegalArgumentException("the address record doesn't open with this pairing's key (a device was removed since)")
        }
    }

    /** HChaCha20: the subkey XChaCha20 uses for the first 16 bytes of its nonce. */
    fun hchacha20(key: ByteArray, nonce16: ByteArray): ByteArray {
        fun le(b: ByteArray, o: Int) = (b[o].toInt() and 0xff) or ((b[o + 1].toInt() and 0xff) shl 8) or
            ((b[o + 2].toInt() and 0xff) shl 16) or ((b[o + 3].toInt() and 0xff) shl 24)
        val s = IntArray(16)
        s[0] = 0x61707865; s[1] = 0x3320646e; s[2] = 0x79622d32; s[3] = 0x6b206574
        for (i in 0 until 8) s[4 + i] = le(key, i * 4)
        for (i in 0 until 4) s[12 + i] = le(nonce16, i * 4)
        fun qr(a: Int, b: Int, c: Int, d: Int) {
            s[a] += s[b]; s[d] = Integer.rotateLeft(s[d] xor s[a], 16)
            s[c] += s[d]; s[b] = Integer.rotateLeft(s[b] xor s[c], 12)
            s[a] += s[b]; s[d] = Integer.rotateLeft(s[d] xor s[a], 8)
            s[c] += s[d]; s[b] = Integer.rotateLeft(s[b] xor s[c], 7)
        }
        repeat(10) {
            qr(0, 4, 8, 12); qr(1, 5, 9, 13); qr(2, 6, 10, 14); qr(3, 7, 11, 15)
            qr(0, 5, 10, 15); qr(1, 6, 11, 12); qr(2, 7, 8, 13); qr(3, 4, 9, 14)
        }
        val out = ByteArray(32)
        val words = intArrayOf(s[0], s[1], s[2], s[3], s[12], s[13], s[14], s[15])
        for (i in 0 until 8) for (j in 0 until 4) out[i * 4 + j] = (words[i] ushr (8 * j)).toByte()
        return out
    }

    // ---- Ed25519 verification (RFC 8032 section 5.1.7), for phones whose Android has none ----

    object Ed25519 {
        private val P: BigInteger = BigInteger.ONE.shiftLeft(255).subtract(BigInteger.valueOf(19))
        private val Q: BigInteger = BigInteger.ONE.shiftLeft(252).add(BigInteger("27742317777372353535851937790883648493"))
        private val D: BigInteger = BigInteger.valueOf(-121665).multiply(BigInteger.valueOf(121666).modInverse(P)).mod(P)
        private val SQRT_M1: BigInteger = BigInteger.valueOf(2).modPow(P.subtract(BigInteger.ONE).shiftRight(2), P)
        private val TWO_D: BigInteger = D.shiftLeft(1).mod(P)

        private class Pt(val x: BigInteger, val y: BigInteger, val z: BigInteger, val t: BigInteger)

        private val G: Pt = run {
            val y = BigInteger.valueOf(4).multiply(BigInteger.valueOf(5).modInverse(P)).mod(P)
            val x = recoverX(y, 0)!!
            Pt(x, y, BigInteger.ONE, x.multiply(y).mod(P))
        }

        private fun add(a: Pt, b: Pt): Pt {
            val aa = a.y.subtract(a.x).multiply(b.y.subtract(b.x)).mod(P)
            val bb = a.y.add(a.x).multiply(b.y.add(b.x)).mod(P)
            val cc = a.t.multiply(TWO_D).multiply(b.t).mod(P)
            val dd = a.z.shiftLeft(1).multiply(b.z).mod(P)
            val e = bb.subtract(aa); val f = dd.subtract(cc); val g = dd.add(cc); val h = bb.add(aa)
            return Pt(e.multiply(f).mod(P), g.multiply(h).mod(P), f.multiply(g).mod(P), e.multiply(h).mod(P))
        }

        private fun mul(s0: BigInteger, p0: Pt): Pt {
            var q = Pt(BigInteger.ZERO, BigInteger.ONE, BigInteger.ONE, BigInteger.ZERO)
            var p = p0
            var s = s0
            while (s.signum() > 0) {
                if (s.testBit(0)) q = add(q, p)
                p = add(p, p)
                s = s.shiftRight(1)
            }
            return q
        }

        private fun same(a: Pt, b: Pt): Boolean =
            a.x.multiply(b.z).subtract(b.x.multiply(a.z)).mod(P).signum() == 0 &&
                a.y.multiply(b.z).subtract(b.y.multiply(a.z)).mod(P).signum() == 0

        private fun recoverX(y: BigInteger, sign: Int): BigInteger? {
            if (y >= P) return null
            val y2 = y.multiply(y)
            val x2 = y2.subtract(BigInteger.ONE).multiply(D.multiply(y2).add(BigInteger.ONE).modInverse(P)).mod(P)
            if (x2.signum() == 0) return if (sign != 0) null else BigInteger.ZERO
            var x = x2.modPow(P.add(BigInteger.valueOf(3)).shiftRight(3), P)
            if (x.multiply(x).subtract(x2).mod(P).signum() != 0) x = x.multiply(SQRT_M1).mod(P)
            if (x.multiply(x).subtract(x2).mod(P).signum() != 0) return null
            if ((if (x.testBit(0)) 1 else 0) != sign) x = P.subtract(x)
            return x
        }

        private fun le(b: ByteArray): BigInteger = BigInteger(1, b.reversedArray())

        private fun decompress(s: ByteArray): Pt? {
            if (s.size != 32) return null
            var y = le(s)
            val sign = if (y.testBit(255)) 1 else 0
            y = y.clearBit(255)
            val x = recoverX(y, sign) ?: return null
            return Pt(x, y, BigInteger.ONE, x.multiply(y).mod(P))
        }

        fun verify(pub: ByteArray, msg: ByteArray, sig: ByteArray): Boolean {
            if (pub.size != 32 || sig.size != 64) return false
            val a = decompress(pub) ?: return false
            val rs = sig.copyOfRange(0, 32)
            val r = decompress(rs) ?: return false
            val s = le(sig.copyOfRange(32, 64))
            if (s >= Q) return false
            val h = le(MessageDigest.getInstance("SHA-512").digest(rs + pub + msg)).mod(Q)
            return same(mul(s, G), add(r, mul(h, a)))
        }
    }
}
