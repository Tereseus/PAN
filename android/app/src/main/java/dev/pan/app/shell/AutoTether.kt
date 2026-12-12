package dev.pan.app.shell

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import androidx.core.app.NotificationCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * USB tethering on by itself (board 1232, the owner Dec 5 2026: every time he gets in the car he
 * plugs the phone in and has to switch USB tethering on by hand). Pure: what to do when the phone
 * is plugged into a computer or car screen (a USB host, not a charger).
 *
 * The phone cannot see who the host is before it shares a network with it, so it goes by what it
 * can see: the Bluetooth around it right then (the car it is connected to, AccessoryHub.car). A host
 * becomes known when he says yes to it ([Watch.yes], the question's button) or switches USB tethering
 * on by hand while plugged in with that Bluetooth around ([hisOwnYes]): the phone keeps that
 * Bluetooth as the host's sign ([learn]). Still to come: one of his own ΠAN devices saying hello over
 * the cable (the cable port 7796, tts/TetherVoice.kt).
 * Mode (pref pan_shell "auto_tether", [DEFAULT_MODE] when unset): "off" does nothing; "known" turns
 * it on for a known host and asks once for any other; "always" turns it on for every host. An
 * unknown host never gets the phone's internet without a yes. Switching it on needs ΠAN's shell
 * (usb_tether).
 */
object AutoTether {
    data class KnownHost(val deviceId: String, val name: String, val bluetooth: Set<String>)

    sealed class Decision {
        data class TurnOn(val why: String) : Decision()
        data class Ask(val why: String) : Decision()
        data class Nothing(val why: String) : Decision()
    }

    /** The mode when the pref is not set: "known" (the owner, Dec 10). A cable he taught tethers by
     *  itself; any other is asked about once per plug, and only while ΠAN's shell runs. */
    const val DEFAULT_MODE = "known"
    const val ACTION_YES = "AUTO_TETHER_YES"
    const val NOTIF_ID = 47_232

    fun decide(
        mode: String,
        usbHost: Boolean,
        tetherOn: Boolean,
        bluetoothNow: Set<String>,
        known: List<KnownHost>,
        askedThisPlug: Boolean,
    ): Decision {
        if (mode != "known" && mode != "always") return Decision.Nothing("auto tethering is off")
        if (!usbHost) return Decision.Nothing("not plugged into a computer or car screen")
        if (tetherOn) return Decision.Nothing("tethering is already on")
        if (mode == "always") return Decision.TurnOn("on for every cable")
        val host = known.firstOrNull { k -> k.bluetooth.isNotEmpty() && k.bluetooth.any { it in bluetoothNow } }
        if (host != null) return Decision.TurnOn("plugged into ${host.name}")
        return if (askedThisPlug) Decision.Nothing("already asked for this cable") else Decision.Ask("a cable ΠAN does not know yet")
    }

    /** After his yes for a host: keep the Bluetooth seen now as its sign. */
    fun learn(known: List<KnownHost>, deviceId: String, name: String, bluetoothNow: Set<String>): List<KnownHost> {
        if (bluetoothNow.isEmpty()) return known
        val old = known.firstOrNull { it.deviceId == deviceId }
        val merged = KnownHost(deviceId, name, (old?.bluetooth ?: emptySet()) + bluetoothNow)
        return known.filter { it.deviceId != deviceId } + merged
    }

    /** What Android's USB state says: plugged into a host for data (a charger is not), and a tethering function on. */
    data class Usb(val host: Boolean, val tether: Boolean)

    /** From the USB state broadcast: its "connected" extra and the functions that are on (ncm, rndis, mtp...). */
    fun usb(connected: Boolean, functions: Set<String>): Usb =
        Usb(host = connected, tether = connected && ("ncm" in functions || "rndis" in functions))

    /**
     * He switched USB tethering on himself (ΠAN did not, [oursPending] false) while plugged in with
     * this Bluetooth around: his yes for this host. Not the first state seen (before null): tethering
     * that was already on when ΠAN started says nothing about who turned it on.
     */
    fun hisOwnYes(before: Usb?, now: Usb, oursPending: Boolean, bluetoothNow: Set<String>): Boolean =
        now.host && now.tether && before != null && !before.tether && !oursPending && bluetoothNow.isNotEmpty()

    /** The known hosts as kept in the pref (one per line; fields and Bluetooth names split by control characters). */
    fun save(known: List<KnownHost>): String =
        known.joinToString("\n") { k -> listOf(k.deviceId, k.name, k.bluetooth.joinToString("\u001E")).joinToString("\u001F") }

    fun load(s: String?): List<KnownHost> = (s ?: "").split('\n').mapNotNull { line ->
        val f = line.split('\u001F')
        if (f.size != 3 || f[0].isBlank()) null
        else KnownHost(f[0], f[1], f[2].split('\u001E').filter { it.isNotBlank() }.toSet())
    }

    private const val USB_STATE = "android.hardware.usb.action.USB_STATE"
    private val FUNCTIONS = listOf("ncm", "rndis", "mtp", "ptp", "adb", "midi", "accessory")
    private const val OURS_MS = 15_000L   // the cable goes away and back while the function changes
    private const val BT_WAIT_MS = 30_000L  // how long an unknown cable waits for a known car's Bluetooth

    /**
     * The phone's side (started by PanForegroundService): Android's USB state, and on each plug into
     * a host [decide], with [bluetooth] (the car the phone is connected to) as what is around.
     */
    class Watch(
        private val ctx: Context,
        private val scope: CoroutineScope,
        private val bluetooth: () -> Set<String>,
        private val log: (String) -> Unit,
    ) {
        private val prefs get() = ctx.getSharedPreferences(ShellClient.PREFS, Context.MODE_PRIVATE)
        private var last: Usb? = null
        private var asked = false
        private var tried = false
        @Volatile private var oursUntil = 0L
        private val receiver = object : BroadcastReceiver() {
            override fun onReceive(c: Context, i: Intent) = onUsb(i)
        }

        fun start() {
            // A system broadcast, sticky: the answer is the state right now.
            runCatching { ctx.registerReceiver(receiver, IntentFilter(USB_STATE)) }
                .onFailure { log("Cable internet: cannot watch the USB state: ${it.message}") }
        }

        fun stop() { runCatching { ctx.unregisterReceiver(receiver) } }

        private fun read(i: Intent?): Usb =
            usb(i?.getBooleanExtra("connected", false) == true, FUNCTIONS.filter { i?.getBooleanExtra(it, false) == true }.toSet())

        private fun known() = load(prefs.getString("tether_known", null))

        private fun remember(bt: Set<String>, why: String) {
            val name = bt.sorted().joinToString(", ")
            prefs.edit().putString("tether_known", save(learn(known(), "bt:$name", name, bt))).apply()
            log("Cable internet: $name kept as a cable he shares with ($why)")
        }

        private fun onUsb(i: Intent) {
            val now = read(i)
            val before = last
            last = now
            val ours = System.currentTimeMillis() < oursUntil
            if (!now.host) { if (!ours) { asked = false; tried = false }; return }
            val bt = bluetooth()
            if (hisOwnYes(before, now, ours, bt)) remember(bt, "he turned tethering on himself")
            if (tried || ours) return
            when (val d = decide(prefs.getString("auto_tether", DEFAULT_MODE) ?: DEFAULT_MODE, now.host, now.tether, bt, known(), asked)) {
                is Decision.TurnOn -> { tried = true; turnOn(d.why) }
                // The car's Bluetooth often connects a few seconds after the cable goes in: wait for
                // it before asking (the owner, Dec 11: it asked on every plug-in).
                is Decision.Ask -> { asked = true; waitThenAsk() }
                is Decision.Nothing -> {}
            }
        }

        /** An unknown cable: up to [BT_WAIT_MS] for a known car's Bluetooth to show up, then ask. */
        private fun waitThenAsk() = scope.launch(Dispatchers.IO) {
            val until = System.currentTimeMillis() + BT_WAIT_MS
            while (System.currentTimeMillis() < until) {
                delay(2_000)
                if (last?.host != true || tried) return@launch   // unplugged, or already on
                val bt = bluetooth()
                val host = known().firstOrNull { k -> k.bluetooth.any { it in bt } }
                if (host != null) { tried = true; turnOn("plugged into ${host.name}"); return@launch }
            }
            if (last?.host == true && !tried) ask()
        }

        /** His yes from the question's button: this host is known from now on, and tethering goes on. */
        fun yes() {
            (ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager)?.cancel(NOTIF_ID)
            val bt = bluetooth()
            if (bt.isNotEmpty()) remember(bt, "he said yes")
            else scope.launch(Dispatchers.IO) {
                // No Bluetooth yet: the car it connects to in the next minute is this cable's sign.
                repeat(30) { delay(2_000); val later = bluetooth(); if (later.isNotEmpty()) { remember(later, "he said yes"); return@launch } }
            }
            tried = true
            turnOn("he said yes")
        }

        private fun turnOn(why: String) = scope.launch(Dispatchers.IO) {
            if (!ShellClient.up()) { log("Cable internet: $why, but ΠAN's shell is not running, so tethering stays off"); return@launch }
            // ncm first (Pixels share the cable that way), then rndis. The USB function is what can be
            // seen here; whether Android also starts sharing the network is checked on a drive.
            for (f in listOf("ncm", "rndis")) {
                oursUntil = System.currentTimeMillis() + OURS_MS
                val r = ShellClient.call("usb_tether", JSONObject().put("on", true).put("function", f))
                if (r?.optBoolean("ok") != true) { log("Cable internet: the shell could not switch the cable to $f: ${r?.optString("error") ?: "no answer"}"); continue }
                delay(4_000)
                if (read(runCatching { ctx.registerReceiver(null, IntentFilter(USB_STATE)) }.getOrNull()).tether) { log("Cable internet: tethering on ($f), $why"); return@launch }
            }
            log("Cable internet: the cable did not switch to tethering ($why)")
        }

        private fun ask() = scope.launch(Dispatchers.IO) {
            if (!ShellClient.up()) return@launch   // a yes could not do anything
            val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return@launch
            nm.createNotificationChannel(NotificationChannel("pan_alerts", "ΠAN alerts", NotificationManager.IMPORTANCE_HIGH)
                .apply { description = "Reminders and other things ΠAN tells you" })
            val yes = PendingIntent.getService(ctx, NOTIF_ID, Intent(ctx, ctx.javaClass).setAction(ACTION_YES),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            val n = NotificationCompat.Builder(ctx, "pan_alerts")
                .setContentTitle("Share this phone's internet over the cable?")
                .setContentText("ΠAN does not know this cable yet. Yes turns USB tethering on, and on by itself next time.")
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setTimeoutAfter(10 * 60_000L)
                .addAction(0, "Share", yes)
                .build()
            nm.notify(NOTIF_ID, n)
            log("Cable internet: asked him about a cable ΠAN does not know")
        }
    }
}
