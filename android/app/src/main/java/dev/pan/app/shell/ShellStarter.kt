package dev.pan.app.shell

import android.Manifest
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.provider.Settings
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import dev.pan.app.network.HubLocator
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.URL
import kotlin.coroutines.resume

/**
 * Starting ΠAN's own shell on this phone with no computer (boards 1233, 1332). The hub runs adb on
 * the home network (service/src/android-shell-start.js); this side finds Wireless debugging's ports
 * on the phone itself (it announces them on the network, as Android does for every computer) and
 * sends them with the app's own path and user id.
 *
 * First time: he turns on Wireless debugging and taps "Pair device with pairing code". ΠAN sees the
 * pairing port appear and asks for the six digits in a notification he can type into without
 * leaving that screen (the code changes if he leaves it).
 * After that: the first start gave ΠAN the secure settings permission, so whenever the shell is
 * not running and the phone is on Wi-Fi, ΠAN switches Wireless debugging on itself, asks the hub to
 * start the shell, and switches it off again. No tap.
 */
object ShellStarter {
    private const val TAG = "PanShellStart"
    private const val CHANNEL = "pan_alerts"
    private const val NOTE_ID = 47_391
    const val ACTION_CODE = "dev.pan.app.SHELL_PAIR_CODE"
    const val KEY_CODE = "code"
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    @Volatile private var lastTry = 0L
    @Volatile var lastResult: String = ""; private set

    fun canSwitchDebugging(ctx: Context): Boolean =
        ctx.checkSelfPermission(Manifest.permission.WRITE_SECURE_SETTINGS) == PackageManager.PERMISSION_GRANTED

    /** This phone's own address on Wi-Fi, or null when it is not on Wi-Fi. */
    fun wifiAddress(ctx: Context): String? {
        val cm = ctx.getSystemService(ConnectivityManager::class.java) ?: return null
        val net = cm.allNetworks.firstOrNull { cm.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true } ?: return null
        return cm.getLinkProperties(net)?.linkAddresses?.map { it.address }?.filterIsInstance<Inet4Address>()?.firstOrNull()?.hostAddress
    }

    /** The port of a service this phone itself announces (Wireless debugging's), or null within the time. */
    suspend fun ownPort(ctx: Context, type: String, ip: String, ms: Long = 8_000): Int? {
        val nsd = ctx.getSystemService(NsdManager::class.java) ?: return null
        return withTimeoutOrNull(ms) {
            suspendCancellableCoroutine { cont ->
                var done = false
                lateinit var listener: NsdManager.DiscoveryListener
                fun finish(port: Int?) {
                    if (done) return
                    done = true
                    runCatching { nsd.stopServiceDiscovery(listener) }
                    cont.resume(port)
                }
                listener = object : NsdManager.DiscoveryListener {
                    override fun onDiscoveryStarted(t: String) {}
                    override fun onDiscoveryStopped(t: String) {}
                    override fun onStartDiscoveryFailed(t: String, e: Int) { finish(null) }
                    override fun onStopDiscoveryFailed(t: String, e: Int) {}
                    override fun onServiceLost(s: NsdServiceInfo) {}
                    override fun onServiceFound(s: NsdServiceInfo) {
                        @Suppress("DEPRECATION")
                        nsd.resolveService(s, object : NsdManager.ResolveListener {
                            override fun onResolveFailed(s: NsdServiceInfo, e: Int) {}
                            override fun onServiceResolved(r: NsdServiceInfo) {
                                @Suppress("DEPRECATION")
                                if (r.host?.hostAddress == ip) synchronized(this@ShellStarter) { finish(r.port) }
                            }
                        })
                    }
                }
                nsd.discoverServices(type, NsdManager.PROTOCOL_DNS_SD, listener)
                cont.invokeOnCancellation { if (!done) runCatching { nsd.stopServiceDiscovery(listener) } }
            }
        }
    }

    private fun apk(ctx: Context) = ctx.applicationInfo.sourceDir
    private fun uid(ctx: Context) = ctx.applicationInfo.uid

    /**
     * One start. code: the pairing code the first time, else null. Switches Wireless debugging on
     * and off itself when it may. Returns a plain sentence of how it went.
     */
    suspend fun start(ctx: Context, code: String? = null, pairPort: Int? = null, force: Boolean = false): String {
        if (!force && ShellClient.up()) return "ΠAN's shell is already running.".also { lastResult = it }
        val ip = wifiAddress(ctx) ?: return "The phone must be on your home Wi-Fi to start ΠAN's shell.".also { lastResult = it }
        val hub = HubLocator.current ?: return "The hub is not reachable now.".also { lastResult = it }
        val mine = canSwitchDebugging(ctx)
        val wasOn = Settings.Global.getInt(ctx.contentResolver, "adb_wifi_enabled", 0) == 1
        if (!wasOn && mine) runCatching { Settings.Global.putInt(ctx.contentResolver, "adb_wifi_enabled", 1) }
        try {
            var connect = ownPort(ctx, "_adb-tls-connect._tcp", ip)
            // Dec 8, on a test phone: for an evening every start every 10 minutes said "did not answer" while
            // Wireless debugging showed on. Once more after switching it off and on (Android restarts
            // the service and announces it again), with longer to answer, and the reason kept.
            if (connect == null && mine) {
                runCatching { Settings.Global.putInt(ctx.contentResolver, "adb_wifi_enabled", 0) }
                delay(1_500)
                runCatching { Settings.Global.putInt(ctx.contentResolver, "adb_wifi_enabled", 1) }
                connect = ownPort(ctx, "_adb-tls-connect._tcp", ip, 20_000)
                if (connect == null) {
                    val on = Settings.Global.getInt(ctx.contentResolver, "adb_wifi_enabled", 0)
                    Log.w(TAG, "no connect port after a restart: adb_wifi_enabled=$on ip=$ip")
                    return (if (on == 1) "Wireless debugging did not answer, even after a restart (this Wi-Fi may not be allowed for it)."
                        else "Android turned Wireless debugging off (this Wi-Fi may not be allowed for it).").also { lastResult = it }
                }
            }
            if (connect == null) return (if (mine) "Wireless debugging did not answer." else "Turn on Wireless debugging first (Settings, Developer options).").also { lastResult = it }
            val body = JSONObject().put("ip", ip).put("connect_port", connect).put("apk", apk(ctx)).put("uid", uid(ctx)).put("pkg", ctx.packageName)
            if (code != null) body.put("code", code).put("pair_port", pairPort)
            val r = post("$hub/api/v1/android/shell/start", body)
            Log.i(TAG, "start: ${r.optBoolean("ok")} ${r.optString("error")} ${r.optJSONArray("steps")}")
            lastResult = if (r.optBoolean("ok")) "ΠAN's shell is running." else "It did not start: ${r.optString("error", "no answer from the hub")}."
            return lastResult
        } finally {
            // Off again, so nothing else can connect, when ΠAN switched it on (or may now, after the first start).
            if (!wasOn && canSwitchDebugging(ctx)) runCatching { Settings.Global.putInt(ctx.contentResolver, "adb_wifi_enabled", 0) }
        }
    }

    /** Called now and then by the service: start the shell again after a restart, if ΠAN may. */
    /** An older server that does not know "quit": started again over Wi-Fi, which ends the old one first. */
    fun replaceOld(ctx: Context, log: (String) -> Unit) {
        if (!ShellClient.enabled(ctx) || !canSwitchDebugging(ctx)) return
        val now = System.currentTimeMillis()
        if (now - lastTry < 10 * 60_000L) return
        lastTry = now
        scope.launch { log("ΠAN shell: replacing the older server: ${start(ctx, force = true)}") }
    }

    fun keepRunning(ctx: Context, log: (String) -> Unit) {
        if (!ShellClient.enabled(ctx) || !canSwitchDebugging(ctx)) return
        val now = System.currentTimeMillis()
        if (now - lastTry < 10 * 60_000L) return
        lastTry = now
        scope.launch {
            if (ShellClient.up() || wifiAddress(ctx) == null) return@launch
            log("ΠAN shell: starting it again: ${start(ctx)}")
        }
    }

    /**
     * The first time: watch for the pairing screen (its port appears while "Pair device with pairing
     * code" is open) and ask for the six digits in a notification.
     */
    fun beginPairing(ctx: Context) {
        scope.launch {
            val ip = wifiAddress(ctx) ?: run { lastResult = "The phone must be on your home Wi-Fi."; return@launch }
            lastResult = "Waiting for the pairing code screen…"
            val port = ownPort(ctx, "_adb-tls-pairing._tcp", ip, 5 * 60_000L)
                ?: run { lastResult = "The pairing screen did not open within five minutes."; return@launch }
            ctx.getSharedPreferences(ShellClient.PREFS, Context.MODE_PRIVATE).edit().putInt("pair_port", port).apply()
            askCode(ctx)
        }
    }

    private fun askCode(ctx: Context) {
        val input = RemoteInput.Builder(KEY_CODE).setLabel("Six digit pairing code").build()
        val pi = PendingIntent.getBroadcast(ctx, NOTE_ID, Intent(ACTION_CODE).setPackage(ctx.packageName),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE)
        val action = NotificationCompat.Action.Builder(0, "Type the code", pi).addRemoteInput(input).build()
        val n = NotificationCompat.Builder(ctx, CHANNEL).setSmallIcon(android.R.drawable.ic_lock_idle_lock)
            .setContentTitle("ΠAN: the pairing code").setContentText("Type the six digits shown on the pairing screen here.")
            .addAction(action).setAutoCancel(true).build()
        ctx.getSystemService(NotificationManager::class.java)?.notify(NOTE_ID, n)
    }

    /** The code typed into the notification. */
    class CodeReceiver : BroadcastReceiver() {
        override fun onReceive(ctx: Context, intent: Intent) {
            val code = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(KEY_CODE)?.toString()?.filter { it.isDigit() } ?: return
            val port = ctx.getSharedPreferences(ShellClient.PREFS, Context.MODE_PRIVATE).getInt("pair_port", 0)
            val done = goAsync()
            scope.launch {
                val said = if (code.length != 6 || port == 0) "The pairing code is six digits." else start(ctx.applicationContext, code, port)
                val n = NotificationCompat.Builder(ctx, CHANNEL).setSmallIcon(android.R.drawable.ic_lock_idle_lock)
                    .setContentTitle("ΠAN's shell").setContentText(said).setAutoCancel(true).build()
                ctx.getSystemService(NotificationManager::class.java)?.notify(NOTE_ID, n)
                done.finish()
            }
        }
    }

    private fun post(url: String, body: JSONObject): JSONObject = try {
        val c = (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 5000; readTimeout = 90_000; requestMethod = "POST"; doOutput = true
            setRequestProperty("Content-Type", "application/json")
            setRequestProperty("X-Device-Id", dev.pan.app.service.PanAccessibilityService.hubDeviceId)
            setRequestProperty("X-Device-Name", dev.pan.app.di.DeviceNameHolder.name)
        }
        c.outputStream.write(body.toString().toByteArray())
        val text = (if (c.responseCode in 200..299) c.inputStream else c.errorStream)?.bufferedReader()?.readText() ?: "{}"
        JSONObject(text)
    } catch (e: Exception) { JSONObject().put("ok", false).put("error", "the hub did not answer (${e.javaClass.simpleName})") }

    /** Settings > Developer options, where Wireless debugging is. */
    fun openDeveloperOptions(ctx: Context) {
        runCatching { ctx.startActivity(Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
    }

    const val ONE_LINE = "Turn on Wireless debugging in Developer options, tap Pair device with pairing code, and type the six digits into ΠAN's notification."
}
