package dev.pan.app.vpn

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.math.BigInteger
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.cert.X509Certificate
import java.security.spec.ECGenParameterSpec
import java.util.Date
import javax.net.ssl.SSLContext
import javax.security.auth.x500.X500Principal

/**
 * The HTTPS link on the phone (docs/FEATURES.md, "HTTPS link"): the other way to the hub, beside
 * WireGuard, and the only one in the China edition. Its parts are in [HttpsLinkCore].
 *
 * The phone's key lives in the Android Keystore and never leaves it; the hub knows the phone
 * by that key's pin. What the link needs besides (the hub's pin, port, addresses and this
 * phone's id) is in pan-https.json in app-private storage.
 *
 * Keeping it working (board 1247, Dec 5 2026), with no server of ours:
 *  - Each time it reaches the hub (any network; at once after a network change, then every
 *    half hour) it asks GET /.pan-link/tls-info for the hub's current addresses, so a new home
 *    IPv6 prefix is picked up; those newest addresses are tried first, older ones after.
 *  - When no address answers, it reads the hub's address record from Pkarr's public relays
 *    ([HubRecord]): signed and sealed, it carries the addresses, the HTTPS port and pins.
 *  - Hub certificate rotation (pan-link tlsrotate.go): it trusts the current pin and the next
 *    one the hub announced, says which it holds (?have=), and keeps the new one once the hub
 *    shows it. One that missed the whole overlap takes the pin from the record.
 *  - [rotateKey]: a new key for this phone, sent over the old one (Settings > This phone).
 */
class HttpsLink(private val context: Context, private val log: (String) -> Unit) {

    companion object {
        private const val KEY_ALIAS = "pan_link_https"
        /** The other Keystore slot: a new key is made here before the old one is dropped. */
        private const val KEY_ALIAS_B = "pan_link_https_b"
        /** How often the hub's addresses and pins are asked for while it is reachable. */
        private const val INFO_MS = 30 * 60_000L
        /** The least time between two address record lookups. */
        private const val LOOKUP_MS = 2 * 60_000L
        /** Older addresses kept after the newest ones, in case the hub goes back to them. */
        private const val OLD_KEPT = 8
        /** With no traffic for this long, a ping checks the hub is still there. */
        private const val PING_MS = 60_000L
        /** Connected = a TLS connection to the hub worked within this long. */
        private const val FRESH_MS = 180_000L
    }

    private val file = File(context.filesDir, "pan-https.json")
    private val startedAt = System.currentTimeMillis()

    private fun state(): JSONObject? = runCatching { JSONObject(file.readText()) }.getOrNull()
        ?.takeIf { it.optString("device_id").isNotEmpty() }

    private fun save(j: JSONObject) {
        val tmp = File(file.parentFile, file.name + ".tmp")
        tmp.writeText(j.toString())
        if (!tmp.renameTo(file)) { file.delete(); tmp.renameTo(file) }
    }

    fun paired(): Boolean = state() != null && key() != null

    // ---- The phone's key, in the Keystore ----

    private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun alias(st: JSONObject?): String = st?.optString("key_alias").orEmpty().ifEmpty { KEY_ALIAS }
    private fun otherAlias(a: String) = if (a == KEY_ALIAS) KEY_ALIAS_B else KEY_ALIAS

    private fun key(alias: String = alias(state())): Pair<PrivateKey, X509Certificate>? = runCatching {
        val ks = keyStore()
        val k = ks.getKey(alias, null) as? PrivateKey ?: return null
        val c = ks.getCertificate(alias) as? X509Certificate ?: return null
        k to c
    }.getOrNull()

    /** A new key (P-256) with the self-signed certificate the Keystore makes for it. */
    private fun newKey(alias: String = KEY_ALIAS): Pair<PrivateKey, X509Certificate> {
        runCatching { keyStore().deleteEntry(alias) }
        val g = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
        g.initialize(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_NONE, KeyProperties.DIGEST_SHA256,
                    KeyProperties.DIGEST_SHA384, KeyProperties.DIGEST_SHA512)
                .setCertificateSubject(X500Principal("CN=pan-link device"))
                .setCertificateSerialNumber(BigInteger.valueOf(System.currentTimeMillis()))
                .setCertificateNotBefore(Date(System.currentTimeMillis() - 86_400_000L))
                .setCertificateNotAfter(Date(System.currentTimeMillis() + 20L * 365 * 86_400_000L))
                .build())
        g.generateKeyPair()
        return key(alias) ?: throw IllegalStateException("the Keystore kept no key")
    }

    /** The hub pins this phone trusts: the current one, and the next during a rotation. */
    private fun pins(st: JSONObject): List<String> =
        listOf(st.optString("hub_pin"), st.optString("hub_pin_next")).filter { it.isNotEmpty() }.distinct()

    private fun ctx(st: JSONObject, alias: String = alias(st)): SSLContext {
        val (k, c) = key(alias) ?: throw IllegalStateException("no key")
        return HttpsLinkCore.context(k, arrayOf(c), pins(st))
    }

    private fun list(st: JSONObject, name: String): List<String> {
        val a = st.optJSONArray(name) ?: return emptyList()
        return (0 until a.length()).map { a.getString(it) }
    }

    private fun addrs(st: JSONObject) =
        HttpsLinkCore.addrsNewestFirst(endpoints(st), list(st, "endpoints_old"), st.getInt("port"))

    private fun endpoints(st: JSONObject): List<String> {
        val a = st.optJSONArray("endpoints") ?: return emptyList()
        return (0 until a.length()).map { a.getString(it) }
    }

    // ---- Pairing ----

    /** Pairs with a pan://pair code over HTTPS. Blocking. Returns the device id. */
    fun pair(code: String, name: String): String {
        val c = HttpsLinkCore.parseCode(code)
        val (k, cert) = newKey()
        val st = HttpsLinkCore.pair(c, HttpsLinkCore.context(k, arrayOf(cert), c.hubPin), name)
        st.put("key_alias", KEY_ALIAS)
        save(st)
        return st.getString("device_id")
    }

    /**
     * A phone paired over WireGuard adds its HTTPS key through the tunnel at [wgBaseUrl] (the
     * WireGuard link's local port), so it can switch with no new code. [deviceId] and
     * [hubName] come from the WireGuard pairing. Blocking.
     */
    fun addThrough(wgBaseUrl: String, deviceId: String, hubName: String) {
        val (_, cert) = key(KEY_ALIAS) ?: newKey(KEY_ALIAS)
        val c = java.net.URL("$wgBaseUrl/.pan-link/tls-key").openConnection() as java.net.HttpURLConnection
        try {
            c.requestMethod = "POST"
            c.doOutput = true
            c.connectTimeout = 10_000
            c.readTimeout = 15_000
            c.setRequestProperty("Content-Type", "application/json")
            c.outputStream.use { it.write(JSONObject().put("pin", HttpsLinkCore.pinOf(cert)).toString().toByteArray()) }
            val status = c.responseCode
            val body = (if (status in 200..299) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
            val j = runCatching { JSONObject(body) }.getOrDefault(JSONObject())
            if (status == 404) throw IllegalStateException("ΠAN on your computer does not have the HTTPS link yet.")
            if (status != 200 || j.optString("hub_pin").isEmpty()) {
                throw IllegalStateException(j.optString("error").ifEmpty { "the computer answered $status" })
            }
            val st = JSONObject()
                .put("device_id", deviceId)
                .put("hub_name", hubName)
                .put("key_alias", KEY_ALIAS)
            save(merge(st, j))
        } finally {
            c.disconnect()
        }
    }

    // ---- Running ----

    @Volatile private var proxy: HttpsLinkCore.Proxy? = null
    @Volatile private var pinger: Thread? = null
    /** The hub's info is asked for at the next successful connection (start, network change). */
    @Volatile private var infoDue = true
    @Volatile private var lookupAt = 0L
    /** What the last address record lookup found, for the status ("lookup"). */
    @Volatile private var lookupNote = ""

    /** Starts the local port if paired; returns it, or 0. */
    @Synchronized
    fun start(): Int {
        val st = state() ?: return 0
        proxy?.let { if (it.port > 0) return it.port }
        val p = HttpsLinkCore.Proxy(
            ctx = { ctx(state() ?: st) },
            addrs = { addrs(state() ?: st) },
            log = log,
            onPin = ::sawPin)
        val port = p.start()
        proxy = p
        infoDue = true
        // Checks the hub now (to know the way at once), then whenever a minute passes with no
        // traffic, and again at once after a network change (which interrupts the sleep).
        pinger = Thread({
            while (proxy === p) {
                if (p.last == null || System.currentTimeMillis() - p.lastOkAt > PING_MS) {
                    if (!p.ping()) lookUp(p)
                }
                val now = System.currentTimeMillis()
                val st2 = state()
                if (st2 != null && p.lastOkAt > 0 && now - p.lastOkAt < FRESH_MS &&
                    (infoDue || now - st2.optLong("info_at") > INFO_MS)) refresh(p)
                try { Thread.sleep(15_000) } catch (_: InterruptedException) {}
            }
        }, "PanHttpsPing").apply { isDaemon = true; start() }
        return port
    }

    @Synchronized
    fun stop() {
        proxy?.stop()
        proxy = null // first, so the pinger's loop ends when interrupted
        pinger?.interrupt()
        pinger = null
    }

    /** The phone moved networks: try every address again, now, and ask for the hub's addresses. */
    fun networkChanged() {
        val p = proxy ?: return
        p.networkChanged()
        infoDue = true
        lookupAt = 0L
        pinger?.interrupt()
    }

    // ---- Keeping the hub's addresses and pins current ----

    /** A connection's hub showed [pin]: when it is the next one, the rotation reached this phone. */
    @Synchronized
    private fun sawPin(pin: String) {
        val st = state() ?: return
        if (pin == st.optString("hub_pin") || pin != st.optString("hub_pin_next")) return
        st.put("hub_pin", pin).remove("hub_pin_next")
        save(st)
        log("https link: the computer's new certificate is in use; this phone has it")
    }

    /**
     * Puts the hub's answer (tls-info, tls-key) into the state: its addresses become the newest
     * ones, the ones before them move behind; the pins, port, name and record keys are taken.
     */
    private fun merge(st: JSONObject, j: JSONObject): JSONObject {
        val fresh = j.optJSONArray("endpoints")?.let { a -> (0 until a.length()).map { a.getString(it) } }.orEmpty()
        if (fresh.isNotEmpty()) {
            val before = endpoints(st) + list(st, "endpoints_old")
            st.put("endpoints", JSONArray(fresh))
            st.put("endpoints_old", JSONArray(before.filter { it !in fresh }.distinct().take(OLD_KEPT)))
        }
        j.optString("hub_pin").takeIf { it.isNotEmpty() }?.let { st.put("hub_pin", it) }
        val next = j.optString("hub_pin_next")
        if (next.isNotEmpty() && next != st.optString("hub_pin")) st.put("hub_pin_next", next) else st.remove("hub_pin_next")
        j.optInt("port").takeIf { it in 1..65535 }?.let { st.put("port", it) }
        j.optString("hub_name").takeIf { it.isNotEmpty() }?.let { st.put("hub_name", it) }
        j.optJSONObject("record")?.let { r ->
            val k = r.optString("key")
            if (k.isNotEmpty() && r.optString("secret").isNotEmpty()) {
                if (k != st.optString("record_key")) st.put("record_seq", 0L)
                st.put("record_key", k).put("record_secret", r.optString("secret"))
            }
        }
        st.put("info_at", System.currentTimeMillis())
        return st
    }

    private fun haveQuery(st: JSONObject) = "/.pan-link/tls-info?have=" + pins(st).joinToString(",")

    /** Asks the hub, over the HTTPS link, for its addresses and pins (GET /.pan-link/tls-info). */
    private fun refresh(p: HttpsLinkCore.Proxy) {
        runCatching {
            // Twice when the answer announced a new hub pin: the second ask says this phone holds it.
            for (i in 0 until 2) {
                val st = state() ?: return
                val (status, body) = HttpsLinkCore.request(p.connect(), "GET", haveQuery(st))
                if (status != 200 || !applyInfo(JSONObject(body))) break
            }
        }.onFailure { log("https link: could not ask for the computer's addresses: ${it.message}") }
    }

    /** Takes the hub's answer; true when it announced a hub pin this phone did not have. */
    @Synchronized
    private fun applyInfo(j: JSONObject): Boolean {
        val st = state() ?: return false
        val before = endpoints(st).toSet()
        val pinBefore = st.optString("hub_pin_next")
        merge(st, j)
        save(st)
        infoDue = false
        val added = endpoints(st).count { it !in before }
        if (added > 0) log("https link: the computer has $added new addresses (${endpoints(st).size} now), tried first from here on")
        val next = st.optString("hub_pin_next")
        if (next.isNotEmpty() && next != pinBefore) {
            log("https link: the computer announced a new certificate; this phone trusts it too now")
            return true
        }
        return false
    }

    /**
     * A phone on WireGuard keeps its HTTPS details current through the tunnel at [wgBaseUrl],
     * so a later switch, or a hub rotation, finds them right. Blocking.
     */
    fun refreshThrough(wgBaseUrl: String) {
        if (System.currentTimeMillis() - (state() ?: return).optLong("info_at") < INFO_MS) return
        for (i in 0 until 2) {
            val st = state() ?: return
            val c = java.net.URL(wgBaseUrl + haveQuery(st)).openConnection() as java.net.HttpURLConnection
            try {
                c.connectTimeout = 10_000
                c.readTimeout = 15_000
                if (c.responseCode != 200 || !applyInfo(JSONObject(c.inputStream.bufferedReader().use { it.readText() }))) return
            } catch (_: Exception) {
                return
            } finally {
                c.disconnect()
            }
        }
    }

    /**
     * No address answered: reads the hub's address record (at most every two minutes, at once
     * after a network change). New addresses go first; the pins and port are taken from it.
     */
    private fun lookUp(p: HttpsLinkCore.Proxy) {
        val st = state() ?: return
        val key = st.optString("record_key")
        val secret = st.optString("record_secret")
        val now = System.currentTimeMillis()
        if (key.isEmpty() || secret.isEmpty() || now - lookupAt < LOOKUP_MS) return
        lookupAt = now
        val t0 = System.currentTimeMillis()
        val f = runCatching { HubRecord.find(key, secret, st.optLong("record_seq")) }
            .onFailure { lookupNote = "failed: ${it.message}"; log("https link: address record: ${it.message}") }
            .getOrNull() ?: return
        synchronized(this) {
            val s2 = state() ?: return
            val j = JSONObject().put("endpoints", JSONArray(f.addrs))
            if (f.tlsPort > 0) j.put("port", f.tlsPort)
            if (f.tlsPins.isNotEmpty()) {
                // The record is signed with the hub's own record key: its pins are the hub's.
                j.put("hub_pin", f.tlsPins[0])
                f.tlsPins.getOrNull(1)?.let { j.put("hub_pin_next", it) }
            }
            merge(s2, j).put("record_seq", f.seq)
            s2.put("info_at", 0L) // still ask the hub itself once it answers
            save(s2)
        }
        lookupNote = "found ${f.addrs.size} addresses in ${System.currentTimeMillis() - t0} ms"
        log("https link: address record: $lookupNote")
        p.networkChanged()
        p.ping()
    }

    /**
     * Debug builds only (TEST_HTTPS). "stale": the saved addresses are replaced by one that
     * answers nothing, as after the home's IPv6 prefix changed while the phone was away; the
     * link then has to find the hub through the address record. "info": ask the hub now.
     */
    fun test(what: String): String {
        val p = proxy ?: return "the HTTPS link is not running"
        when (what) {
            "stale" -> synchronized(this) {
                val st = state() ?: return "not paired"
                st.put("endpoints", JSONArray(listOf("[2001:db8::1]:41720"))).put("endpoints_old", JSONArray())
                save(st)
                lookupNote = ""
                networkChanged()
                return "addresses replaced by a dead one; watch for the address record lookup"
            }
            "info" -> { infoDue = true; pinger?.interrupt(); return "asking the computer" }
        }
        return "unknown test $what"
    }

    // ---- A new key for this phone (Settings > This phone) ----

    /**
     * Makes a new key for this phone and gives the hub its pin over the current link (HTTPS, or
     * the WireGuard tunnel at [wgBaseUrl]); the old key stops working. Blocking. Returns null,
     * or in plain words why it could not.
     */
    @Synchronized
    fun rotateKey(wgBaseUrl: String?): String? {
        val st = state() ?: return "This phone has no HTTPS link to renew."
        val oldAlias = alias(st)
        val newAlias = otherAlias(oldAlias)
        val (_, cert) = runCatching { newKey(newAlias) }.getOrElse { return "The phone could not make a new key: ${it.message}" }
        val pin = HttpsLinkCore.pinOf(cert)
        val body = JSONObject().put("pin", pin).toString()
        val p = proxy
        val answer: Result<Pair<Int, String>> = when {
            p != null && p.port > 0 -> runCatching { HttpsLinkCore.request(p.connect(), "POST", "/.pan-link/tls-key", body) }
            wgBaseUrl != null -> runCatching { post(wgBaseUrl + "/.pan-link/tls-key", body) }
            else -> Result.failure(IllegalStateException("The link isn't reaching your computer right now. Try again at home."))
        }
        val ok = answer.getOrNull()?.first == 200 ||
            // No answer (the line dropped after the hub took it?): ask which key the hub knows.
            (answer.isFailure && hubKnows(st, newAlias, wgBaseUrl, pin))
        if (!ok) {
            runCatching { keyStore().deleteEntry(newAlias) }
            val why = answer.getOrNull()?.second?.let { runCatching { JSONObject(it).optString("error") }.getOrNull() }
            return answer.exceptionOrNull()?.message ?: why?.ifEmpty { null } ?: "Your computer did not take the new key."
        }
        st.put("key_alias", newAlias)
        answer.getOrNull()?.second?.let { b -> runCatching { merge(st, JSONObject(b)) } }
        save(st)
        runCatching { keyStore().deleteEntry(oldAlias) }
        p?.dropConnections() // kept connections still carry the old key
        log("https link: this phone has a new key; the old one no longer works")
        return null
    }

    /** Whether the hub knows this phone by the key in [alias] (pin [pin]). */
    private fun hubKnows(st: JSONObject, alias: String, wgBaseUrl: String?, pin: String): Boolean {
        if (wgBaseUrl != null) return runCatching {
            val c = java.net.URL("$wgBaseUrl/.pan-link/tls-info").openConnection() as java.net.HttpURLConnection
            try { JSONObject(c.inputStream.bufferedReader().use { it.readText() }).optString("your_pin") == pin } finally { c.disconnect() }
        }.getOrDefault(false)
        return runCatching {
            val (s, _) = HttpsLinkCore.dial(ctx(st, alias), addrs(st))
            val (status, body) = HttpsLinkCore.request(s, "GET", "/.pan-link/ping")
            status == 200 && JSONObject(body).optBoolean("paired")
        }.getOrDefault(false)
    }

    private fun post(url: String, body: String): Pair<Int, String> {
        val c = java.net.URL(url).openConnection() as java.net.HttpURLConnection
        try {
            c.requestMethod = "POST"
            c.doOutput = true
            c.connectTimeout = 10_000
            c.readTimeout = 15_000
            c.setRequestProperty("Content-Type", "application/json")
            c.outputStream.use { it.write(body.toByteArray()) }
            val status = c.responseCode
            return status to ((if (status in 200..299) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: "")
        } finally {
            c.disconnect()
        }
    }

    /** Deletes the pairing and the key. */
    fun forget() {
        stop()
        file.delete()
        runCatching { keyStore().deleteEntry(KEY_ALIAS) }
        runCatching { keyStore().deleteEntry(KEY_ALIAS_B) }
    }

    /**
     * The same JSON as the WireGuard link's status (LinkManager reads both): paired, running,
     * connected, since_handshake_s (since a TLS connection last worked), path, via, hub_name.
     */
    fun status(): String {
        val st = state() ?: return JSONObject().put("paired", false).put("mode", "https").toString()
        val p = proxy
        val now = System.currentTimeMillis()
        val ok = p?.lastOkAt ?: 0L
        val j = JSONObject()
            .put("mode", "https")
            .put("paired", true)
            .put("running", p != null && p.port > 0)
            .put("device_id", st.optString("device_id"))
            .put("hub_name", st.optString("hub_name"))
            .put("port", p?.port ?: 0)
            .put("connected", ok > 0 && now - ok < FRESH_MS)
            .put("since_handshake_s", if (ok > 0) (now - ok) / 1000 else -1)
            .put("path", HttpsLinkCore.pathOf(p?.last))
            .put("via", p?.last?.let { "${it.address.hostAddress} tcp ${it.port}" } ?: "")
        if (lookupNote.isNotEmpty()) j.put("lookup", lookupNote)
        if (st.optString("hub_pin_next").isNotEmpty()) j.put("rotation", "the computer announced a new certificate")
        if (p != null && ok == 0L && now - startedAt > 20_000 && p.lastError.isNotEmpty()) {
            j.put("away", "It can't reach your computer over HTTPS from this network.")
        }
        return j.toString()
    }
}
