package dev.pan.app.security

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Base64
import dev.pan.app.network.PanServerClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec

/**
 * The text this phone signs once a minute (board 1245, docs/SIGNING-PLAN.md), the same as the hub's
 * service/src/device-proof.js reads it. Pure, so a JVM test holds it.
 */
object ManifestText {
    fun sha256Hex(s: String): String =
        MessageDigest.getInstance("SHA-256").digest(s.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }

    /** One turn's item: SHA-256 of "turn\n<turn key>\n<the words sent>". */
    fun turnItem(turnKey: String, text: String): String = sha256Hex("turn\n$turnKey\n$text")

    /** The manifest: device, minute, the previous manifest's hash ("-" for the first), one line per item. */
    fun build(device: String, minute: Long, prev: String, items: List<Pair<String, String>>): String =
        (listOf("pan-manifest-1", "device $device", "minute $minute", "prev $prev") + items.map { (kind, hash) -> "item $kind $hash" })
            .joinToString("\n")
}

/**
 * Signs what this phone sends (board 1245). A key in the phone's security chip (StrongBox when it has
 * one), made with the hub's one time challenge so its certificate chain proves the phone is real and
 * unmodified (the hub checks it: service/src/attestation.js). Each turn sent is noted as an item; once
 * a minute the items of the minutes gone by are signed as one manifest, chained to the one before,
 * kept until the hub has it, and sent in order.
 *
 * Nothing here may slow or break a turn: noting an item is a hash and a list add, and every failure
 * only logs. A phone whose key fails the check still works for everything; its data counts zero for
 * the data dividend. Separate from the meet card's key (ui/people/MeetCard.kt).
 */
object DeviceProof {
    private const val ALIAS = "pan_device_sign"
    private const val PREFS = "pan_device_proof"
    private const val MAX_QUEUE = 1440          // a day of minutes waiting for the hub
    private const val MAX_PENDING = 20_000      // items waiting for a key

    private val pending = ArrayList<Triple<Long, String, String>>()   // minute, kind, hash
    @Volatile private var registered = false
    @Volatile private var log: (String) -> Unit = {}

    /** A turn was sent (PanServerClient.askPanStream). Cheap; never throws. */
    fun noteTurn(turnKey: String, text: String, now: Long = System.currentTimeMillis()) {
        try {
            if (turnKey.isBlank()) return
            val h = ManifestText.turnItem(turnKey, text)
            synchronized(pending) {
                if (pending.any { it.third == h }) return   // the same turn sent again (a retry)
                if (pending.size < MAX_PENDING) pending.add(Triple(now / 60_000, "turn", h))
            }
        } catch (_: Throwable) {}
    }

    /** Runs for the service's life: the key once, then each minute's manifest. */
    fun loop(context: Context, scope: CoroutineScope, client: PanServerClient, logger: (String) -> Unit) {
        log = logger
        val app = context.applicationContext
        scope.launch(Dispatchers.IO) {
            delay(20_000)   // after the service's own start work
            while (true) {
                try {
                    if (!registered) registered = ensureKey(app, client)
                    if (registered) { seal(app); send(app, client) }
                } catch (e: Throwable) { log("Device proof: ${e.message}") }
                delay(if (registered) 60_000 else 5 * 60_000)
            }
        }
    }

    /**
     * His Allow with his fingerprint for a risky act (board 1339, hub act-proof.js): signs the lines
     * approve, device, hash of ΠAN's question and time with this phone's key. Null when there is no key.
     */
    fun signApproval(device: String, qHash: String, at: Long): String? = runCatching {
        val key = store().getKey(ALIAS, null) as? PrivateKey ?: return null
        val text = "approve\n$device\n$qHash\n$at"
        b64(Signature.getInstance("SHA256withECDSA").run { initSign(key); update(text.toByteArray(Charsets.UTF_8)); sign() })
    }.getOrNull()

    private fun prefs(c: Context) = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun b64(b: ByteArray) = Base64.encodeToString(b, Base64.NO_WRAP)

    private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    private fun publicFingerprint(): String? = store().getCertificate(ALIAS)?.publicKey?.encoded?.let { enc ->
        MessageDigest.getInstance("SHA-256").digest(enc).joinToString("") { "%02x".format(it) }.take(16)
    }

    /** The hub has this phone's key: true. Else makes a new key with a fresh challenge and sends its chain. */
    private suspend fun ensureKey(c: Context, client: PanServerClient): Boolean {
        val fp = publicFingerprint()
        val state = client.hubJson("GET", "/api/v1/device-proof/key") ?: return false
        if (state.first == 404) return false   // a hub without device signing yet
        if (state.first == 200 && state.second.optBoolean("have") && fp != null && state.second.optString("fingerprint") == fp) return true
        val ch = client.hubJson("GET", "/api/v1/device-proof/challenge") ?: return false
        if (ch.first != 200) return false
        val challenge = Base64.decode(ch.second.optString("challenge"), Base64.DEFAULT)
        val (strongbox, ms) = makeKey(c, challenge)
        val chain = store().getCertificateChain(ALIAS)?.map { b64(it.encoded) } ?: return false
        val r = client.hubJson("POST", "/api/v1/device-proof/key", JSONObject().put("chain", JSONArray(chain)).put("strongbox", strongbox)) ?: return false
        if (r.first != 200) { log("Device proof: the hub did not take the key (${r.first}: ${r.second.optString("error")})"); return false }
        // A new key starts a new chain: what was signed with the old one can no longer go up.
        prefs(c).edit().putString("prev", "-").putString("queue", "[]").apply()
        log("Device proof: signing key made in ${if (strongbox) "StrongBox" else "the TEE"} in $ms ms; real phone check ${if (r.second.optBoolean("attest_ok")) "passed (${r.second.optString("level")})" else "failed: ${r.second.optString("reason")}"}")
        return true
    }

    /** Makes the key, StrongBox first. Returns (in StrongBox, ms it took). */
    private fun makeKey(c: Context, challenge: ByteArray): Pair<Boolean, Long> {
        runCatching { store().deleteEntry(ALIAS) }
        fun gen(strongbox: Boolean) {
            val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256)
                .setAttestationChallenge(challenge)
                .apply { if (strongbox && Build.VERSION.SDK_INT >= 28) setIsStrongBoxBacked(true) }
                .build()
            KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore").apply { initialize(spec) }.generateKeyPair()
        }
        val t0 = System.nanoTime()
        val strong = try { gen(true); true } catch (_: StrongBoxUnavailableException) { gen(false); false } catch (e: java.security.ProviderException) { gen(false); false }
        return strong to (System.nanoTime() - t0) / 1_000_000
    }

    /** Signs the items of every minute that has ended, one manifest each, and queues them. */
    private fun seal(c: Context, now: Long = System.currentTimeMillis()) {
        val nowMin = now / 60_000
        val done: List<Triple<Long, String, String>>
        synchronized(pending) {
            done = pending.filter { it.first < nowMin }
            pending.removeAll(done.toSet())
        }
        if (done.isEmpty()) return
        val p = prefs(c)
        val device = dev.pan.app.service.PanAccessibilityService.hubDeviceId.ifBlank { dev.pan.app.di.DeviceNameHolder.name }
        var prev = p.getString("prev", "-") ?: "-"
        val queue = runCatching { JSONArray(p.getString("queue", "[]")) }.getOrDefault(JSONArray())
        val key = store().getKey(ALIAS, null) as? PrivateKey ?: return
        for ((minute, items) in done.groupBy { it.first }.toSortedMap()) {
            val body = ManifestText.build(device, minute, prev, items.map { it.second to it.third })
            val t0 = System.nanoTime()
            val sig = Signature.getInstance("SHA256withECDSA").run { initSign(key); update(body.toByteArray(Charsets.UTF_8)); sign() }
            val ms = (System.nanoTime() - t0) / 1_000_000
            queue.put(JSONObject().put("body", body).put("sig", b64(sig)))
            prev = ManifestText.sha256Hex(body)
            log("Device proof: signed minute $minute (${items.size} items) in $ms ms")
        }
        while (queue.length() > MAX_QUEUE) queue.remove(0)
        p.edit().putString("prev", prev).putString("queue", queue.toString()).apply()
    }

    /** Sends the queue in order; stops at the first one the hub could not take. */
    private suspend fun send(c: Context, client: PanServerClient) {
        val p = prefs(c)
        val queue = runCatching { JSONArray(p.getString("queue", "[]")) }.getOrDefault(JSONArray())
        var sent = 0
        while (sent < queue.length()) {
            val m = queue.getJSONObject(sent)
            val r = client.hubJson("POST", "/api/v1/device-proof/manifest", m) ?: break
            if (r.first == 409) { registered = false; break }   // the hub lost this key: make a new one
            if (r.first != 200) break
            if (!r.second.optBoolean("verified")) log("Device proof: the hub did not verify a manifest: ${r.second.optString("reason")}")
            sent++
        }
        if (sent > 0) {
            val rest = JSONArray()
            for (i in sent until queue.length()) rest.put(queue.get(i))
            p.edit().putString("queue", rest.toString()).apply()
        }
    }
}
