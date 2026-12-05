package dev.pan.app.vpn

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.util.Log
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.json.JSONObject
import javax.inject.Inject
import javax.inject.Singleton

/**
 * PAN Link on the phone: plain WireGuard to the hub (pan-link, docs/INSTALL-PLAN.md).
 *
 * The phone pairs once with the text of the hub's pairing QR (a pan://pair link, handled
 * by PairActivity). After that the link gives the app a local port that forwards to PAN on
 * the hub, used exactly like the Tailscale proxy port, and PAN knows which device is
 * calling from the link's key instead of trusting addresses.
 *
 * The HTTPS link (HttpsLink.kt, docs/FEATURES.md) is the other way, chosen in Settings > This
 * phone (link_mode "wireguard", the default, or "https"). The China edition has no WireGuard
 * (Edition.tunnels is NoTunnels there), so it is always "https".
 *
 * It needs only internet access, not the VPN permission. Packets for the hub's Tailscale
 * address go through the app's own Tailscale (tsnet) when it runs, which on home Wi-Fi
 * that keeps devices apart, or away from a home that lets nothing in, is the only way.
 */
@Singleton
class LinkManager @Inject constructor(
    @ApplicationContext private val context: Context,
    // Lazy: the log shipper sends through the HTTP client, whose hub finder asks this class.
    private val logShipper: dagger.Lazy<dev.pan.app.network.LogShipper>,
) {
    companion object {
        private const val TAG = "PanLink"
        /** How long a status check is trusted, so per-request callers stay cheap. */
        private const val STATUS_TTL_MS = 2_000L
        const val MODE_WIREGUARD = "wireguard"
        const val MODE_HTTPS = "https"
    }

    private val tunnels: Tunnels get() = Edition.tunnels
    /** The HTTPS link: the China edition's only link, and the choice beside WireGuard here. */
    private val https by lazy { HttpsLink(context) { note(it) } }
    private val prefs get() = context.getSharedPreferences("pan_link", Context.MODE_PRIVATE)

    /** [MODE_WIREGUARD] (the default) or [MODE_HTTPS]; always HTTPS in the China edition. */
    val mode: String
        get() = if (!tunnels.present) MODE_HTTPS
                else prefs.getString("link_mode", MODE_WIREGUARD) ?: MODE_WIREGUARD
    private val onHttps: Boolean get() = mode == MODE_HTTPS

    /** The pairing holds the phone's private key, so it stays in app-private storage. */
    private val dataDir: String get() = context.filesDir.absolutePath

    private val _port = MutableStateFlow(0)
    /** The link's local port, 0 while it is down. */
    val port: StateFlow<Int> = _port

    @Volatile private var lastCheck = 0L
    @Volatile private var lastConnected = false
    @Volatile private var lastState = ""
    @Volatile private var lastLookup = ""
    @Volatile private var lastMeet = ""
    @Volatile private var callbackRegistered = false

    /**
     * Logs a link event here and on the hub (PAN's /api/v1/logs, source "pan-link"), so a
     * test away from home can be read back afterwards. Unsent lines wait for the hub.
     */
    private fun note(msg: String) {
        Log.i(TAG, msg)
        runCatching { logShipper.get().info("pan-link", msg) }
    }

    fun isPaired(): Boolean =
        if (onHttps) https.paired() else runCatching { tunnels.linkPaired(dataDir) }.getOrDefault(false)

    /** Starts the link if this phone is paired. Safe to call again; returns the port or 0. */
    @Synchronized
    fun startIfPaired(): Int {
        if (!isPaired()) return 0
        return try {
            val p = if (onHttps) https.start() else tunnels.linkStart(dataDir)
            if (_port.value != p) {
                note("link up, local port $p")
                linkUpAt = SystemClock.elapsedRealtime()
            }
            _port.value = p
            registerNetworkCallback()
            p
        } catch (e: Exception) {
            note("link start failed: ${e.message}")
            0
        }
    }

    /**
     * Pairs with a pan://pair code, then starts the link. Blocking: call it off the main
     * thread. Returns the device id the hub gave this phone.
     */
    fun pair(code: String): String {
        val name = android.os.Build.MODEL
        val id = if (onHttps) {
            https.pair(code, name).also { note("paired over HTTPS as $it ($name)") }
        } else {
            waitForTailscale()
            tunnels.linkPair(dataDir, code, name).also { note("paired as $it ($name)") }
        }
        startIfPaired()
        return id
    }

    /**
     * Switches the link (Settings > This phone). From a WireGuard pairing to HTTPS, the phone
     * first adds its HTTPS key through the WireGuard link, so no new code is needed. Blocking:
     * call it off the main thread. Returns null, or in plain words why it could not.
     */
    @Synchronized
    fun setMode(want: String): String? {
        if (!tunnels.present || want == mode) return null
        if (want == MODE_HTTPS && !https.paired() && runCatching { tunnels.linkPaired(dataDir) }.getOrDefault(false)) {
            val base = baseUrlIfConnected()
                ?: return "The link isn't reaching your computer right now, so it can't switch. Try again at home."
            val s = runCatching { JSONObject(status()) }.getOrDefault(JSONObject())
            val err = runCatching { https.addThrough(base, s.optString("device_id"), s.optString("hub_name")) }.exceptionOrNull()
            if (err != null) return err.message ?: "It could not switch."
        }
        if (want == MODE_WIREGUARD && https.paired() && !runCatching { tunnels.linkPaired(dataDir) }.getOrDefault(false)) {
            return "This phone was paired over HTTPS only. Scan a new pairing code to use the usual link."
        }
        if (want == MODE_HTTPS) runCatching { tunnels.linkStop() } else https.stop()
        prefs.edit().putString("link_mode", want).apply()
        note("link mode now $want")
        _port.value = 0
        lastCheck = 0L
        lastConnected = false
        startIfPaired()
        return null
    }

    /** Whether this phone has an HTTPS key with its hub (Settings > This phone shows the renew button then). */
    fun httpsPaired(): Boolean = https.paired()

    /**
     * A new HTTPS key for this phone (Settings > This phone), sent over the current link: the
     * HTTPS link itself, or the WireGuard tunnel. Blocking. Returns null, or why it could not.
     */
    fun rotateHttpsKey(): String? {
        val err = https.rotateKey(if (onHttps) null else baseUrlIfConnected())
        note(if (err == null) "https link: new key for this phone" else "https link: new key failed: $err")
        return err
    }

    private val httpsInfoBusy = java.util.concurrent.atomic.AtomicBoolean(false)

    /** Debug builds only (TEST_HTTPS): key, stale or info, as [HttpsLink.test] says. */
    fun testHttps(what: String): String =
        if (what == "key") rotateHttpsKey() ?: "new key in use" else https.test(what)

    /**
     * Pairs through the app's current way to PAN (the Tailscale proxy at [baseUrl]): PAN
     * asks pan-link on the hub for a code (POST /api/v1/link/pair, owner only) and this
     * phone uses it at once, so a phone that already reaches PAN needs no QR. Blocking:
     * call it off the main thread. Returns the device id the hub gave this phone.
     */
    fun pairThroughPan(baseUrl: String): String {
        val name = android.os.Build.MODEL
        val c = java.net.URL("$baseUrl/api/v1/link/pair").openConnection() as java.net.HttpURLConnection
        try {
            c.requestMethod = "POST"
            c.doOutput = true
            c.connectTimeout = 10_000
            c.readTimeout = 20_000
            c.setRequestProperty("Content-Type", "application/json")
            c.setRequestProperty("X-Device-Name", name)
            c.outputStream.use { it.write(JSONObject().put("name", name).toString().toByteArray()) }
            val status = c.responseCode
            val body = (if (status in 200..299) c.inputStream else c.errorStream)
                ?.bufferedReader()?.use { it.readText() } ?: ""
            val json = runCatching { JSONObject(body) }.getOrNull()
            if (status != 200 || json == null || !json.has("uri")) {
                throw IllegalStateException(json?.optString("error")?.ifBlank { null } ?: "PAN answered $status")
            }
            note("pairing code from PAN, pairing")
            return pair(json.getString("uri"))
        } finally {
            c.disconnect()
        }
    }

    /**
     * The hub's Tailscale address may be the only way in, and the app's Tailscale starts
     * with the app. When remote access is on but not up yet, give it a moment first.
     */
    private fun waitForTailscale() {
        val wanted = context.getSharedPreferences("pan_vpn", Context.MODE_PRIVATE)
            .getBoolean("enabled", false)
        if (!wanted) return
        val until = SystemClock.elapsedRealtime() + 20_000
        while (SystemClock.elapsedRealtime() < until) {
            val up = runCatching { tunnels.tailscaleRunning() && tunnels.tailscaleStatus().connected }.getOrDefault(false)
            if (up) return
            Thread.sleep(500)
        }
        Log.w(TAG, "Tailscale not up after 20 s; pairing over the other addresses")
    }

    /** JSON from the Go side: paired, running, device_id, port, via, since_handshake_s, connected. */
    fun status(): String =
        if (onHttps) https.status() else runCatching { tunnels.linkStatus(dataDir) }.getOrDefault("{}")

    /**
     * The local port's URL while the link has had a handshake with the hub in the last
     * three minutes, else null (callers then use the Tailscale proxy as before).
     */
    fun baseUrlIfConnected(): String? {
        val p = _port.value
        if (p <= 0) return null
        val now = SystemClock.elapsedRealtime()
        if (now - lastCheck > STATUS_TTL_MS) {
            lastCheck = now
            val s = runCatching { JSONObject(status()) }.getOrNull()
            lastConnected = s?.optBoolean("connected") ?: false
            val state = if (lastConnected) "connected, ${s?.optString("path")} path ${s?.optString("via")}" else "not connected"
            if (state != lastState) {
                lastState = state
                note("link $state")
            }
            // When the hub can't be reached on any saved address, the link looks it up
            // through its address record (pan-link record.go); say what that found.
            val lookup = s?.optString("lookup").orEmpty()
            if (lookup.isNotEmpty() && lookup != lastLookup) {
                lastLookup = lookup
                note("address record: $lookup")
            }
            // Meeting in the middle (pan-link punch.go): this phone's outside address and
            // what the link last did about it, so the hub's log shows it.
            val meet = listOf(s?.optString("outside").orEmpty(), if (s?.optBoolean("hard") == true) "hard network" else "",
                s?.optString("meet").orEmpty()).filter { it.isNotEmpty() }.joinToString("; ")
            if (meet.isNotEmpty() && meet != lastMeet) {
                lastMeet = meet
                note("meet: $meet")
            }
        }
        // On WireGuard, a phone that also has an HTTPS key keeps its details current through the
        // tunnel (the hub's addresses, a rotated certificate), half hourly at most.
        if (lastConnected && !onHttps && https.paired() && httpsInfoBusy.compareAndSet(false, true)) {
            Thread({ try { https.refreshThrough("http://127.0.0.1:$p") } finally { httpsInfoBusy.set(false) } },
                "PanHttpsInfo").apply { isDaemon = true }.start()
        }
        return if (lastConnected) "http://127.0.0.1:$p" else null
    }

    /** Which way the link goes while connected ("over your home network"...), else null. */
    fun pathWords(): String? {
        val s = runCatching { JSONObject(status()) }.getOrNull() ?: return null
        if (!s.optBoolean("connected")) return null
        return when (s.optString("path")) {
            "local" -> "over your home network"
            "tailscale" -> "through the backup route"
            "internet" -> "over the internet"
            else -> null
        }
    }

    /** One plain line for the app's screens: whether the link works and which way it goes. */
    fun summary(): String {
        if (!isPaired()) return "Not paired. Open the pairing code from PAN on your computer on this phone."
        val s = runCatching { JSONObject(status()) }.getOrNull() ?: return "Paired. Status unknown."
        val hub = "\"" + s.optString("hub_name").ifBlank { "your PAN computer" } + "\""
        if (!s.optBoolean("running")) return "Paired with $hub. Starting…"
        val since = s.optLong("since_handshake_s", -1)
        if (!s.optBoolean("connected")) {
            val last = if (since >= 0) " Last contact ${ago(since)}." else ""
            // "away": pan-link's own words for why (link.AwayWords): finding a direct way,
            // or this network cannot reach the home at all.
            val away = s.optString("away").ifBlank { "The app uses the backup route meanwhile." }
            return "Paired with $hub, but not reaching it.$last $away"
        }
        val way = when (s.optString("path")) {
            "local" -> " over your home network"
            "tailscale" -> " through the backup route"
            "internet" -> " directly, from outside your home"
            else -> ""
        }
        return if (onHttps) "Connected to $hub$way, over HTTPS. Last contact ${ago(since)}."
               else "Connected to $hub$way. Last handshake ${ago(since)}."
    }

    private fun ago(s: Long): String = if (s < 90) "$s s ago" else "${s / 60} min ago"

    /** Stops the link and deletes this phone's pairing. */
    fun forget() {
        runCatching { tunnels.linkForget(dataDir) }
        runCatching { https.forget() }
        _port.value = 0
        lastConnected = false
        Log.i(TAG, "pairing forgotten")
    }

    /** Network events arrive and are acted on here, off the main thread. */
    private val netHandler by lazy {
        Handler(HandlerThread("PanLinkNet").apply { start() }.looper)
    }

    private val moveLink = Runnable {
        if (onHttps) https.networkChanged() else runCatching { tunnels.linkNetworkChanged() }
        lastCheck = 0L
    }

    /**
     * When the phone changes networks (leaves home Wi-Fi, mobile data comes back), move the
     * link to whichever hub address works now. Without this it still moves, after ~15 s.
     * It follows the network the phone's own traffic uses (the best one that isn't a VPN),
     * so a second network coming and going in the background (mobile data that keeps
     * failing to connect, say) doesn't touch a link that works.
     */
    private fun registerNetworkCallback() {
        if (callbackRegistered) return
        callbackRegistered = true
        startWakeWatch()
        val cm = context.getSystemService(ConnectivityManager::class.java) ?: return
        val request = NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
            .build()
        try {
            cm.registerBestMatchingNetworkCallback(request, object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) = changed("now on ${describe(cm, network)}")
                override fun onLost(network: Network) = changed("lost")
            }, netHandler)
        } catch (e: Exception) {
            callbackRegistered = false
            Log.w(TAG, "network callback not registered: ${e.message}")
        }
    }

    private fun describe(cm: ConnectivityManager, network: Network): String {
        val caps = runCatching { cm.getNetworkCapabilities(network) }.getOrNull() ?: return "network $network"
        return when {
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "Wi-Fi"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "mobile data"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "Ethernet"
            else -> "network $network"
        }
    }

    /**
     * The app's own Tailscale just came up, so the hub's Tailscale addresses work now.
     * Away from home they are the only way in, and the link's first tries went out before
     * Tailscale could carry them; without this the link waits for WireGuard's next try.
     */
    fun tailscaleReady() {
        if (_port.value > 0) changed("Tailscale up")
    }

    /**
     * One switch fires several events (the old network lost, the new one available). The
     * link moves once, half a second after the last of them, when the new routes are in.
     */
    private fun changed(why: String) {
        note("network: $why")
        netHandler.removeCallbacks(moveLink)
        netHandler.postDelayed(moveLink, 500)
        changedAt = android.os.SystemClock.elapsedRealtime()
        checking = true
        netHandler.removeCallbacks(recheck)
        netHandler.postDelayed(recheck, LinkRecovery.CHECK_MS)
    }

    /** Debug builds only (TEST_NET_CHANGE): a network change, and with dead=true the next check sees no handshake. */
    @Volatile private var testDeadOnce = false
    fun testNetworkChange(dead: Boolean) {
        testDeadOnce = dead
        changed("test change${if (dead) " (link treated as dead)" else ""}")
        if (dead) changedAt -= LinkRecovery.GRACE_MS
    }

    @Volatile private var changedAt = 0L
    @Volatile private var restartedAt = 0L
    /** When the link last came up (startIfPaired), for [downCheck]. */
    @Volatile private var linkUpAt = 0L
    /** The checks below are running: from a change until a handshake comes. */
    @Volatile private var checking = false

    /**
     * After a network change: logs how the link stands, and restarts it when it has not shaken
     * hands with the hub since the change (LinkRecovery). Runs every 15 s, slower after 10 and
     * 30 minutes, until a handshake comes: it used to stop after 10 minutes, and the car unit
     * sat unreachable for the rest of the drive (task 1100). Checks the app's Tailscale too.
     */
    private val recheck: Runnable = object : Runnable {
        override fun run() {
            val now = android.os.SystemClock.elapsedRealtime()
            val sinceChange = now - changedAt
            if (_port.value <= 0) {
                // A restart below that failed (no network yet, say) left the link off, and the
                // checks used to end here for good: nothing started it again until the app did.
                if (!isPaired()) { checking = false; return }
                note("link: off ${sinceChange / 1000} s after the network change, starting it again")
                startIfPaired()
                netHandler.postDelayed(this, LinkRecovery.nextCheckMs(sinceChange))
                return
            }
            val s = runCatching { org.json.JSONObject(status()) }.getOrNull() ?: org.json.JSONObject()
            val hs = if (testDeadOnce) { testDeadOnce = false; -1L } else s.optLong("since_handshake_s", -1)
            if (LinkRecovery.shookHandsSince(hs, sinceChange)) {
                checking = false
                note("link connected after the network change, ${s.optString("path")} path ${s.optString("via")}")
                return
            }
            // "via" is only where WireGuard sent last: with no answer it stays on the first saved
            // address (the home one), though every handshake also goes to the hub's Tailscale
            // address, through the app's Tailscale. Say so, or the log reads as home only (Nov 27).
            val tailnetHub = s.optString("tailnet_hub")
            val alsoTailnet = if (tailnetHub.isNotEmpty()) ", also tried through Tailscale" else ", no Tailscale address saved for the hub"
            note("link: no handshake ${sinceChange / 1000} s after the network change (last ${if (hs < 0) "never" else "$hs s ago"}), via ${s.optString("via")}$alsoTailnet")
            checkTailscale(s.optString("tailnet_hub"), sinceChange)
            if (LinkRecovery.shouldRestart(hs, sinceChange, now - restartedAt)) {
                restartedAt = now
                note("link: restarting it on the new network")
                synchronized(this@LinkManager) {
                    if (onHttps) https.stop() else runCatching { tunnels.linkStop() }
                    _port.value = 0
                    lastCheck = 0L
                }
                startIfPaired()
            }
            netHandler.postDelayed(this, LinkRecovery.nextCheckMs(sinceChange))
        }
    }

    // ---- The app's own Tailscale (task 1100) ----

    @Volatile private var tailscaleRestartedAt = 0L
    private val tailscaleBusy = java.util.concurrent.atomic.AtomicBoolean(false)
    /** The health check pings and a restart blocks up to ~15 s, so neither runs on the network thread. */
    private val tailscaleThread by lazy { java.util.concurrent.Executors.newSingleThreadExecutor { r -> Thread(r, "PanLinkTailscale") } }

    /** The device's own clock time for log lines: they reach the hub in batches, stamped when they arrive. */
    private fun clock(): String = java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.US).format(java.util.Date())

    /**
     * The link has no handshake since a change. When remote access is on, read how the app's
     * Tailscale stands (running, state, address, a ping to the hub's Tailscale address) and
     * restart it, same node, when it is dead (LinkRecovery.tailscaleUnhealthy). On Nov 27 the car
     * unit's Tailscale had been dead for hours, its link could only go out that way, and nothing
     * noticed.
     */
    private fun checkTailscale(hubTailnetIp: String, sinceChangeMs: Long) {
        val wanted = context.getSharedPreferences("pan_vpn", Context.MODE_PRIVATE).getBoolean("enabled", false)
        if (!tunnels.present || !wanted || !tailscaleBusy.compareAndSet(false, true)) return
        tailscaleThread.execute {
            try {
                val h = runCatching { JSONObject(tunnels.tailscaleHealth(hubTailnetIp)) }.getOrNull() ?: JSONObject()
                val running = h.optBoolean("running")
                val state = h.optString("state")
                val ip = h.optString("ip")
                val ping = h.optLong("ping_ms", -2)
                val unhealthy = LinkRecovery.tailscaleUnhealthy(running, state, ip, ping)
                val pingWords = when {
                    ping >= 0 -> "ping $ping ms"
                    ping == -1L -> "ping failed (" + h.optString("ping_error").take(60) + ")"
                    else -> "no ping"
                }
                val warnings = h.optJSONArray("warnings")?.length() ?: 0
                note("tailscale at ${clock()}: ${if (running) state.ifBlank { "unknown" } else "off"}, ip ${ip.ifBlank { "none" }}, online ${h.opt("online") ?: "?"}, derp ${h.optString("derp").ifBlank { "?" }}, $pingWords, $warnings warnings")
                val now = SystemClock.elapsedRealtime()
                if (!LinkRecovery.shouldRestartTailscale(unhealthy, sinceChangeMs, now - tailscaleRestartedAt)) return@execute
                tailscaleRestartedAt = now
                if (!running) {
                    // Never started in this run, or stopped: the connection service starts it.
                    if (tunnels.serviceRunning()) {
                        note("tailscale at ${clock()}: off while remote access is on, starting it")
                        tunnels.serviceReconnect()
                    } else {
                        // The connection service is gone too (Android stopped it, say). It used to
                        // stay gone: start it, as the app does at its own start.
                        note("tailscale at ${clock()}: off while remote access is on, starting the connection service")
                        runCatching {
                            tunnels.startService(context, connect = true)
                        }.onFailure { note("tailscale at ${clock()}: could not start the connection service: ${it.message}") }
                    }
                    return@execute
                }
                note("tailscale at ${clock()}: restarting it (same node)")
                val t0 = SystemClock.elapsedRealtime()
                val err = runCatching { tunnels.restartTailscale() }.exceptionOrNull()
                note("tailscale at ${clock()}: ${if (err == null) "restarted" else "restart failed: " + err.message} in ${SystemClock.elapsedRealtime() - t0} ms")
                // Move the link now, without counting this as a new network change, so the slower
                // check schedule carries on.
                netHandler.post(moveLink)
            } finally {
                tailscaleBusy.set(false)
            }
        }
    }

    // ---- Waking from sleep (task 1100) ----

    @Volatile private var lastSleepGap = -1L
    @Volatile private var wakeReceiverRegistered = false

    /**
     * Every 15 s, and when the screen comes on: elapsedRealtime counts deep sleep and uptimeMillis
     * doesn't, so a jump in the gap between them means the device slept. Then the link gets a
     * network change, and the Tailscale check with it: the car unit sleeps when the car is off.
     */
    private val wakeTick: Runnable = object : Runnable {
        override fun run() {
            sleepCheck("tick")
            downCheck()
            netHandler.postDelayed(this, LinkRecovery.CHECK_MS)
        }
    }

    /**
     * The link is down with no network change or sleep seen (LinkRecovery.downWithNoChange): start
     * the same checks a change starts, Tailscale check and restart included. They go on until a
     * handshake comes, so this fires once per time the link goes down.
     */
    private fun downCheck() {
        if (_port.value <= 0 || checking) return
        val s = runCatching { JSONObject(status()) }.getOrNull() ?: return
        val upMs = SystemClock.elapsedRealtime() - linkUpAt
        if (!LinkRecovery.downWithNoChange(s.optBoolean("connected"), upMs, checking)) return
        val hs = s.optLong("since_handshake_s", -1)
        changed("link down with no network change (last handshake ${if (hs < 0) "never" else "$hs s ago"}, ${clock()})")
        // The link already had its time to shake hands: check at the first tick, not after the grace.
        changedAt -= LinkRecovery.GRACE_MS
    }

    private fun sleepCheck(why: String) {
        val gap = SystemClock.elapsedRealtime() - SystemClock.uptimeMillis()
        val prev = lastSleepGap
        lastSleepGap = gap
        if (prev < 0) return
        val slept = LinkRecovery.sleptMs(prev, gap)
        if (slept > LinkRecovery.SLEEP_MS && _port.value > 0) changed("woke after ${slept / 1000} s asleep ($why, ${clock()})")
    }

    private fun startWakeWatch() {
        netHandler.removeCallbacks(wakeTick)
        netHandler.post(wakeTick)
        if (wakeReceiverRegistered) return
        wakeReceiverRegistered = true
        val filter = android.content.IntentFilter().apply {
            addAction(android.content.Intent.ACTION_SCREEN_ON)
            addAction(android.content.Intent.ACTION_USER_PRESENT)
        }
        val receiver = object : android.content.BroadcastReceiver() {
            override fun onReceive(c: Context?, i: android.content.Intent?) {
                val why = if (i?.action == android.content.Intent.ACTION_SCREEN_ON) "screen on" else "unlocked"
                netHandler.post { sleepCheck(why) }
            }
        }
        runCatching {
            androidx.core.content.ContextCompat.registerReceiver(context, receiver, filter, null, netHandler,
                androidx.core.content.ContextCompat.RECEIVER_NOT_EXPORTED)
        }.onFailure { wakeReceiverRegistered = false; Log.w(TAG, "wake receiver not registered: ${it.message}") }
    }
}
