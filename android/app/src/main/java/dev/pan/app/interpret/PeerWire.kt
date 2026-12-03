package dev.pan.app.interpret

import org.json.JSONObject
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.IOException
import java.nio.ByteBuffer
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.PublicKey
import java.security.SecureRandom
import java.security.spec.ECGenParameterSpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * One line between two people's own ΠAN phones (board 1202). [text] is what its owner said, in
 * [lang]. [pivot] is the line in English, when the sending phone has it: every phone carries its
 * owner's language both ways with English, so English is the one language both ends can start from.
 * [say] is the line already in the other person's language ([sayLang]), when the sending phone could
 * make it. [final] is false for a piece of a line he is still saying.
 */
data class PeerLine(
    val text: String,
    val lang: String,
    val pivot: String? = null,
    val say: String? = null,
    val sayLang: String? = null,
    val final: Boolean = true,
) {
    fun json(): JSONObject = JSONObject().put("t", "line").put("text", text).put("lang", lang).put("final", final).also { j ->
        pivot?.let { j.put("pivot", it) }
        if (say != null && sayLang != null) j.put("say", say).put("sayLang", sayLang)
    }

    companion object {
        fun of(j: JSONObject): PeerLine? {
            val text = j.optString("text")
            val lang = j.optString("lang")
            if (lang.isBlank()) return null
            fun opt(k: String) = j.optString(k).takeIf { j.has(k) && it.isNotBlank() }
            return PeerLine(text, lang, opt("pivot"), opt("say"), opt("sayLang"), j.optBoolean("final", true))
        }
    }
}

/**
 * Two phones that have never met agree on a key, and both people check a six digit code (the way
 * Bluetooth pairing compares numbers), without an account or anyone else's server.
 *
 * The one who asks commits to its key first (a hash of it and a random number), the other then sends
 * its key and number, and only then does the first reveal its own. So someone in between cannot try
 * keys until the codes match: each side's half was fixed before it saw the other's. The code comes
 * from both keys and both numbers; the two people see the same six digits only when nobody sits in
 * between. Keys: P-256 ECDH, then HKDF-SHA256, one AES-GCM key each way.
 *
 * Pure: no Android, so it is tested on the computer (PeerWireTest).
 */
class PeerHandshake(val asking: Boolean, private val myName: String, private val myLang: String,
                    private val random: SecureRandom = SecureRandom()) {
    private val keys: KeyPair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1"), random) }.generateKeyPair()
    private val myPub = keys.public.encoded
    private val myNonce = ByteArray(16).also { random.nextBytes(it) }
    private var theirCommit: ByteArray? = null
    private var theirPub: ByteArray? = null
    private var theirNonce: ByteArray? = null

    var theirName: String = ""; private set
    var theirLang: String = ""; private set
    /** The six digits both people compare, once both halves are known. */
    var code: String? = null; private set

    /** The asking side's first message. */
    fun first(): JSONObject {
        check(asking)
        return hello().put("commit", b64(commit(myPub, myNonce)))
    }

    /**
     * The other side's message; the answer to send back, or null. Throws when it does not fit: a
     * revealed key that is not the one committed to, or a message out of turn.
     */
    fun onPeer(m: JSONObject): JSONObject? {
        if (code != null) throw IOException("handshake already done")
        return when (m.optString("t")) {
            "hello" -> if (asking) {
                if (theirPub != null) throw IOException("second hello")
                takeHello(m)
                theirPub = unb64(m.getString("pub")); theirNonce = unb64(m.getString("nonce"))
                code = codeOf()
                JSONObject().put("t", "reveal").put("pub", b64(myPub)).put("nonce", b64(myNonce))
            } else {
                if (theirCommit != null) throw IOException("second hello")
                takeHello(m)
                theirCommit = unb64(m.getString("commit"))
                hello().put("pub", b64(myPub)).put("nonce", b64(myNonce))
            }
            "reveal" -> {
                val c = theirCommit ?: throw IOException("reveal before hello")
                if (asking) throw IOException("reveal to the one who asked")
                val pub = unb64(m.getString("pub")); val nonce = unb64(m.getString("nonce"))
                if (!MessageDigest.isEqual(c, commit(pub, nonce))) throw IOException("their key is not the one they promised")
                theirPub = pub; theirNonce = nonce
                code = codeOf()
                null
            }
            else -> throw IOException("unexpected ${m.optString("t")}")
        }
    }

    /** The two keys for the talk, once [code] is known. */
    fun cipher(): PeerCipher {
        checkNotNull(code)
        val agree = KeyAgreement.getInstance("ECDH")
        agree.init(keys.private)
        agree.doPhase(publicKey(theirPub!!), true)
        val shared = agree.generateSecret()
        val salt = askerNonce() + answererNonce()
        val prk = hmac(salt, shared)
        val toAnswerer = hmac(prk, "pan peer asker>answerer".toByteArray() + 1.toByte())
        val toAsker = hmac(prk, "pan peer answerer>asker".toByteArray() + 1.toByte())
        return if (asking) PeerCipher(toAnswerer, toAsker) else PeerCipher(toAsker, toAnswerer)
    }

    private fun hello() = JSONObject().put("t", "hello").put("v", 1).put("name", myName.take(40)).put("lang", myLang)

    private fun takeHello(m: JSONObject) {
        if (m.optInt("v") != 1) throw IOException("other version ${m.optInt("v")}")
        theirName = m.optString("name").take(40).ifBlank { "A phone" }
        theirLang = m.optString("lang").ifBlank { throw IOException("no language") }
    }

    private fun askerPub() = if (asking) myPub else theirPub!!
    private fun answererPub() = if (asking) theirPub!! else myPub
    private fun askerNonce() = if (asking) myNonce else theirNonce!!
    private fun answererNonce() = if (asking) theirNonce!! else myNonce

    private fun codeOf(): String {
        val h = MessageDigest.getInstance("SHA-256").digest("pan peer code".toByteArray() + askerPub() + answererPub() + askerNonce() + answererNonce())
        val n = ByteBuffer.wrap(h, 0, 4).int.toLong() and 0xffffffffL
        return "%06d".format(n % 1_000_000)
    }

    companion object {
        fun commit(pub: ByteArray, nonce: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest("pan peer commit".toByteArray() + pub + nonce)
        private fun publicKey(b: ByteArray): PublicKey = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(b))
        fun hmac(key: ByteArray, data: ByteArray): ByteArray = Mac.getInstance("HmacSHA256").run { init(SecretKeySpec(key, "HmacSHA256")); doFinal(data) }
        fun b64(b: ByteArray): String = Base64.getEncoder().encodeToString(b)
        fun unb64(s: String): ByteArray = Base64.getDecoder().decode(s)
    }
}

/**
 * The talk's two keys. Each sealed message carries its own count, which must go up: an old
 * message sent again is refused, and so is anything changed on the way (AES-GCM).
 */
class PeerCipher(private val sendKey: ByteArray, private val recvKey: ByteArray) {
    private var sent = 0L
    private var got = 0L

    @Synchronized fun seal(plain: ByteArray): ByteArray {
        val n = ++sent
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, SecretKeySpec(sendKey, "AES"), GCMParameterSpec(128, nonce(n)))
        return ByteBuffer.allocate(8).putLong(n).array() + c.doFinal(plain)
    }

    @Synchronized fun open(frame: ByteArray): ByteArray {
        if (frame.size < 8 + 16) throw IOException("short message")
        val n = ByteBuffer.wrap(frame, 0, 8).long
        if (n <= got) throw IOException("message out of order")
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, SecretKeySpec(recvKey, "AES"), GCMParameterSpec(128, nonce(n)))
        val out = try { c.doFinal(frame, 8, frame.size - 8) } catch (e: Exception) { throw IOException("message changed on the way") }
        got = n
        return out
    }

    private fun nonce(n: Long) = ByteArray(4) + ByteBuffer.allocate(8).putLong(n).array()
}

/**
 * What a ΠAN phone looking for a talk says about itself in its Bluetooth advert (the scan answer,
 * 27 bytes at most): "PA", the L2CAP channel to connect to, its owner's language (two letters) and
 * the name its owner chose, cut to 20 bytes.
 */
object PeerAdvert {
    private val MAGIC = byteArrayOf(0x50, 0x41)
    const val NAME_BYTES = 20

    data class Advert(val psm: Int, val lang: String, val name: String)

    fun make(psm: Int, lang: String, name: String): ByteArray =
        MAGIC + byteArrayOf((psm shr 8).toByte(), psm.toByte()) + lang.take(2).padEnd(2).toByteArray(Charsets.US_ASCII) + cut(name, NAME_BYTES)

    /** What another ΠAN phone's advert says, or null when it is not one. */
    fun parse(b: ByteArray?): Advert? {
        if (b == null || b.size < 6 || b[0] != MAGIC[0] || b[1] != MAGIC[1]) return null
        val psm = ((b[2].toInt() and 0xff) shl 8) or (b[3].toInt() and 0xff)
        val lang = String(b, 4, 2, Charsets.US_ASCII).trim()
        val name = String(b, 6, b.size - 6, Charsets.UTF_8).trim().ifBlank { "A ΠAN phone" }
        return if (psm > 0 && lang.isNotBlank()) Advert(psm, lang, name) else null
    }

    /** At most [max] bytes of [s] in UTF-8, never half a letter. */
    fun cut(s: String, max: Int): ByteArray {
        var out = ByteArray(0)
        var i = 0
        while (i < s.length) {
            val n = Character.charCount(s.codePointAt(i))
            val b = s.substring(i, i + n).toByteArray(Charsets.UTF_8)
            if (out.size + b.size > max) break
            out += b
            i += n
        }
        return out
    }
}

/** Messages on the wire: a length, then the bytes. */
object PeerFrames {
    const val MAX = 64 * 1024

    fun write(out: DataOutputStream, b: ByteArray) {
        synchronized(out) {
            out.writeInt(b.size)
            out.write(b)
            out.flush()
        }
    }

    fun read(inp: DataInputStream): ByteArray {
        val n = inp.readInt()
        if (n < 0 || n > MAX) throw IOException("message of $n bytes")
        return ByteArray(n).also { inp.readFully(it) }
    }
}
