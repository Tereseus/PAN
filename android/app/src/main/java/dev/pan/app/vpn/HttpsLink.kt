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
 */
class HttpsLink(private val context: Context, private val log: (String) -> Unit) {

    companion object {
        private const val KEY_ALIAS = "pan_link_https"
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

    private fun key(): Pair<PrivateKey, X509Certificate>? = runCatching {
        val ks = keyStore()
        val k = ks.getKey(KEY_ALIAS, null) as? PrivateKey ?: return null
        val c = ks.getCertificate(KEY_ALIAS) as? X509Certificate ?: return null
        k to c
    }.getOrNull()

    /** A new key (P-256) with the self-signed certificate the Keystore makes for it. */
    private fun newKey(): Pair<PrivateKey, X509Certificate> {
        runCatching { keyStore().deleteEntry(KEY_ALIAS) }
        val g = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
        g.initialize(
            KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_NONE, KeyProperties.DIGEST_SHA256,
                    KeyProperties.DIGEST_SHA384, KeyProperties.DIGEST_SHA512)
                .setCertificateSubject(X500Principal("CN=pan-link device"))
                .setCertificateSerialNumber(BigInteger.valueOf(System.currentTimeMillis()))
                .setCertificateNotBefore(Date(System.currentTimeMillis() - 86_400_000L))
                .setCertificateNotAfter(Date(System.currentTimeMillis() + 20L * 365 * 86_400_000L))
                .build())
        g.generateKeyPair()
        return key() ?: throw IllegalStateException("the Keystore kept no key")
    }

    private fun ctx(st: JSONObject): SSLContext {
        val (k, c) = key() ?: throw IllegalStateException("no key")
        return HttpsLinkCore.context(k, arrayOf(c), st.getString("hub_pin"))
    }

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
        save(st)
        return st.getString("device_id")
    }

    /**
     * A phone paired over WireGuard adds its HTTPS key through the tunnel at [wgBaseUrl] (the
     * WireGuard link's local port), so it can switch with no new code. [deviceId] and
     * [hubName] come from the WireGuard pairing. Blocking.
     */
    fun addThrough(wgBaseUrl: String, deviceId: String, hubName: String) {
        val (_, cert) = key() ?: newKey()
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
            save(JSONObject()
                .put("device_id", deviceId)
                .put("hub_name", j.optString("hub_name").ifEmpty { hubName })
                .put("hub_pin", j.getString("hub_pin"))
                .put("port", j.getInt("port"))
                .put("endpoints", j.optJSONArray("endpoints") ?: JSONArray()))
        } finally {
            c.disconnect()
        }
    }

    // ---- Running ----

    @Volatile private var proxy: HttpsLinkCore.Proxy? = null
    @Volatile private var pinger: Thread? = null

    /** Starts the local port if paired; returns it, or 0. */
    @Synchronized
    fun start(): Int {
        val st = state() ?: return 0
        proxy?.let { if (it.port > 0) return it.port }
        val p = HttpsLinkCore.Proxy(
            ctx = { ctx(state() ?: st) },
            addrs = { val s = state() ?: st; HttpsLinkCore.addrs(endpoints(s), s.getInt("port")) },
            log = log)
        val port = p.start()
        proxy = p
        // Checks the hub now (to know the way at once), then whenever a minute passes with no
        // traffic, and again at once after a network change (which interrupts the sleep).
        pinger = Thread({
            while (proxy === p) {
                if (p.last == null || System.currentTimeMillis() - p.lastOkAt > PING_MS) p.ping()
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

    /** The phone moved networks: try every address again, now. */
    fun networkChanged() {
        val p = proxy ?: return
        p.networkChanged()
        pinger?.interrupt()
    }

    /** Deletes the pairing and the key. */
    fun forget() {
        stop()
        file.delete()
        runCatching { keyStore().deleteEntry(KEY_ALIAS) }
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
        if (p != null && ok == 0L && now - startedAt > 20_000 && p.lastError.isNotEmpty()) {
            j.put("away", "It can't reach your computer over HTTPS from this network.")
        }
        return j.toString()
    }
}
