package dev.pan.app.interpret

import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothServerSocket
import android.bluetooth.BluetoothSocket
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.os.ParcelUuid
import android.util.Log
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.json.JSONObject
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.IOException
import kotlin.concurrent.thread

/**
 * Two people's own ΠAN phones, near each other, agree to talk, with no account, no People entry and
 * no server (board 1202). Plain Bluetooth from Android itself, nothing from Google Play.
 *
 * While "Translate with a phone nearby" is open, the phone shows itself (a Bluetooth advert with the
 * name its owner chose and their language) and lists the other ΠAN phones doing the same. One person
 * taps the other's phone; the two connect over a Bluetooth L2CAP channel and agree on a key
 * (PeerHandshake), and both screens show the same six digits. Nothing is sent until BOTH people say
 * yes. Then each phone hears its own owner, and the lines go across encrypted (PeerCipher) and are
 * said on the other phone (PeerLink, InterpreterLoop). Either person can end it, and it ends by
 * itself after [IDLE_MS] with nobody talking. Nothing about the other person is kept after it ends.
 */
@SuppressLint("MissingPermission")   // the screen asks for Nearby devices before start()
object NearbyPeers {
    private const val TAG = "NearbyPeers"
    /** ΠAN's own, chosen at random: other apps' adverts are not listed. */
    val SERVICE: ParcelUuid = ParcelUuid.fromString("6d3f8a1e-0b52-4c9e-8f27-50414e2d5452")
    // Bluetooth's id for tests and for makers without one of their own: ΠAN has none yet.
    private const val MAKER = 0xFFFF
    const val IDLE_MS = 5 * 60_000L
    private const val HANDSHAKE_MS = 20_000L
    private const val ANSWER_MS = 90_000L
    private const val SEEN_MS = 12_000L

    data class Nearby(val key: String, val name: String, val lang: String, val psm: Int, val seenAt: Long,
                      internal val device: BluetoothDevice)

    sealed interface State {
        data object Off : State
        /** Looking: the phones nearby, newest first. */
        data class Looking(val nearby: List<Nearby>, val note: String? = null) : State
        /** Connecting to the one he tapped, or someone is connecting to him. */
        data class Joining(val name: String) : State
        /** Both screens show [code]; each person says yes or no. [asked]: the other person asked. */
        data class Confirm(val name: String, val lang: String, val code: String, val asked: Boolean, val saidYes: Boolean) : State
        data class Talking(val name: String, val lang: String) : State
        data class Ended(val why: String) : State
    }

    private val _state = MutableStateFlow<State>(State.Off)
    val state: StateFlow<State> = _state

    /** The talk began (their language) or ended (null): the service turns the interpreter on or off. */
    @Volatile var onTalk: ((String?) -> Unit)? = null

    private var appContext: Context? = null
    private var myName = ""
    private var myLang = PeerPlan.ENGLISH
    private var server: BluetoothServerSocket? = null
    private var advertising: AdvertiseCallback? = null
    private var scanning: ScanCallback? = null
    private val seen = LinkedHashMap<String, Nearby>()
    @Volatile private var session: Session? = null
    @Volatile private var looking = false

    private fun adapter(c: Context) = (c.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager).adapter

    /** Show this phone and look for others. [name]: what the other person sees; [lang]: what its owner speaks. */
    @Synchronized fun start(context: Context, name: String, lang: String) {
        if (session != null) return      // a talk is on: it shows on screen with its own End
        stopLooking()
        appContext = context.applicationContext
        myName = name.trim().ifBlank { "A ΠAN phone" }
        myLang = lang
        val a = adapter(context)
        if (a == null || !a.isEnabled) { _state.value = State.Ended("Bluetooth is off. Turn it on and try again."); return }
        try {
            val s = a.listenUsingInsecureL2capChannel()
            server = s
            thread(name = "peer-accept", isDaemon = true) {
                while (server === s) {
                    val sock = try { s.accept() } catch (e: IOException) { break }
                    if (session != null) { runCatching { sock.close() }; continue }
                    begin(sock, asking = false, name = null)
                }
            }
            advertise(a, s.psm)
            scan(a)
            looking = true
            seen.clear()
            _state.value = State.Looking(emptyList())
            Log.i(TAG, "looking, psm ${s.psm}, ${myLang}")
        } catch (e: SecurityException) {
            stopLooking()
            _state.value = State.Ended("ΠAN needs the Nearby devices permission for this.")
        } catch (e: Exception) {
            stopLooking()
            Log.w(TAG, "start: ${e.message}")
            _state.value = State.Ended("This phone's Bluetooth would not start: ${e.message}")
        }
    }

    /** Ask the phone he tapped. */
    fun ask(n: Nearby) {
        if (session != null) return
        _state.value = State.Joining(n.name)
        thread(name = "peer-ask", isDaemon = true) {
            try {
                // Scanning slows a connection down a lot on most phones.
                stopScan()
                val sock = n.device.createInsecureL2capChannel(n.psm)
                sock.connect()
                begin(sock, asking = true, name = n.name)
            } catch (e: Exception) {
                Log.w(TAG, "ask: ${e.message}")
                back("Could not reach ${n.name}. Try again, closer.")
            }
        }
    }

    /** Yes or no to the code on screen. */
    fun answer(yes: Boolean) {
        val s = session ?: return
        if (!yes) { s.close("You said no.", tell = true, said = "no"); return }
        s.mineYes = true
        (_state.value as? State.Confirm)?.let { _state.value = it.copy(saidYes = true) }
        thread(name = "peer-yes", isDaemon = true) {
            s.sendSealed(JSONObject().put("t", "yes"))
            s.maybeTalk()
        }
    }

    /** End the talk, or stop looking. */
    fun stop(why: String = "Ended.") {
        val s = session
        if (s != null) s.close(why, tell = true) else { stopLooking(); _state.value = State.Off }
    }

    /** After an ended talk was read: back to nothing on screen. */
    fun dismiss() { if (session == null) { stopLooking(); _state.value = State.Off } }

    private fun begin(sock: BluetoothSocket, asking: Boolean, name: String?) {
        val s = Session(sock, asking)
        synchronized(this) {
            if (session != null) { runCatching { sock.close() }; return }
            session = s
        }
        _state.value = State.Joining(name ?: "A phone nearby")
        thread(name = "peer-session", isDaemon = true) { s.run() }
    }

    /** A failed try: back to the list when still looking, else ended. */
    private fun back(why: String) {
        if (looking) {
            appContext?.let { c -> adapter(c)?.let { scan(it) } }
            _state.value = State.Looking(seen.values.toList(), why)
        } else _state.value = State.Ended(why)
    }

    private fun advertise(a: android.bluetooth.BluetoothAdapter, psm: Int) {
        val adv = a.bluetoothLeAdvertiser ?: throw IOException("no Bluetooth advertising on this phone")
        val payload = PeerAdvert.make(psm, myLang, myName)
        val cb = object : AdvertiseCallback() {
            override fun onStartFailure(errorCode: Int) { Log.w(TAG, "advertise failed: $errorCode") }
        }
        adv.startAdvertising(
            AdvertiseSettings.Builder().setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
                .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_MEDIUM).setConnectable(true).setTimeout(0).build(),
            AdvertiseData.Builder().addServiceUuid(SERVICE).setIncludeDeviceName(false).build(),
            AdvertiseData.Builder().addManufacturerData(MAKER, payload).build(),
            cb)
        advertising = cb
    }

    private fun scan(a: android.bluetooth.BluetoothAdapter) {
        val sc = a.bluetoothLeScanner ?: return
        if (scanning != null) return
        val cb = object : ScanCallback() {
            override fun onScanResult(callbackType: Int, r: ScanResult) { found(r) }
            override fun onBatchScanResults(results: MutableList<ScanResult>) { results.forEach { found(it) } }
            override fun onScanFailed(errorCode: Int) { Log.w(TAG, "scan failed: $errorCode") }
        }
        sc.startScan(listOf(ScanFilter.Builder().setServiceUuid(SERVICE).build()),
            ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(), cb)
        scanning = cb
    }

    private fun found(r: ScanResult) {
        val p = PeerAdvert.parse(r.scanRecord?.getManufacturerSpecificData(MAKER)) ?: return
        val now = System.currentTimeMillis()
        synchronized(seen) {
            seen[r.device.address] = Nearby(r.device.address, p.name, p.lang, p.psm, now, r.device)
            seen.values.removeAll { now - it.seenAt > SEEN_MS }
        }
        val st = _state.value
        if (st is State.Looking) _state.value = st.copy(nearby = synchronized(seen) { seen.values.sortedByDescending { it.seenAt } })
    }

    private fun stopScan() {
        val cb = scanning ?: return
        scanning = null
        runCatching { appContext?.let { adapter(it)?.bluetoothLeScanner?.stopScan(cb) } }
    }

    @Synchronized private fun stopLooking() {
        looking = false
        stopScan()
        advertising?.let { cb -> runCatching { appContext?.let { adapter(it)?.bluetoothLeAdvertiser?.stopAdvertising(cb) } } }
        advertising = null
        val s = server
        server = null
        runCatching { s?.close() }
    }

    /** One talk with one phone, from the first hello to the end. */
    private class Session(private val sock: BluetoothSocket, private val asking: Boolean) : PeerLink.Wire {
        private val inp = DataInputStream(sock.inputStream)
        private val out = DataOutputStream(sock.outputStream)
        private var cipher: PeerCipher? = null
        @Volatile var mineYes = false
        @Volatile private var theirYes = false
        @Volatile private var talking = false
        @Volatile private var closed = false
        @Volatile private var lastAt = System.currentTimeMillis()
        private var theirName = ""
        private var theirLang = ""

        fun run() {
            try {
                val hs = PeerHandshake(asking, myName, myLang)
                val timer = thread(isDaemon = true) {
                    try { Thread.sleep(HANDSHAKE_MS) } catch (e: InterruptedException) { return@thread }
                    if (hs.code == null) close("The other phone did not answer.")
                }
                if (asking) PeerFrames.write(out, hs.first().toString().toByteArray())
                while (hs.code == null) {
                    val reply = hs.onPeer(JSONObject(String(PeerFrames.read(inp), Charsets.UTF_8)))
                    if (reply != null) PeerFrames.write(out, reply.toString().toByteArray())
                }
                timer.interrupt()
                cipher = hs.cipher()
                theirName = hs.theirName
                theirLang = hs.theirLang
                _state.value = State.Confirm(theirName, theirLang, hs.code!!, asked = !asking, saidYes = false)
                Log.i(TAG, "code shown, they speak $theirLang")
                thread(isDaemon = true) {
                    try { Thread.sleep(ANSWER_MS) } catch (e: InterruptedException) { return@thread }
                    if (!talking) close("Nobody said yes in time.", tell = true)
                }
                while (!closed) {
                    val j = JSONObject(String(cipher!!.open(PeerFrames.read(inp)), Charsets.UTF_8))
                    when (j.optString("t")) {
                        "yes" -> { theirYes = true; maybeTalk() }
                        "no" -> close("$theirName said no.")
                        "end" -> close("$theirName ended it.")
                        "line" -> if (talking) PeerLine.of(j)?.let { lastAt = System.currentTimeMillis(); PeerLink.heard(it) }
                    }
                }
            } catch (e: Exception) {
                if (!closed) {
                    Log.w(TAG, "session: ${e.message}")
                    close(if (talking) "The other phone went away." else "Could not agree with the other phone: ${e.message}")
                }
            }
        }

        @Synchronized fun maybeTalk() {
            if (talking || closed || !mineYes || !theirYes) return
            talking = true
            lastAt = System.currentTimeMillis()
            stopLooking()
            _state.value = State.Talking(theirName, theirLang)
            PeerLink.use(this)
            onTalk?.invoke(theirLang)
            thread(name = "peer-idle", isDaemon = true) {
                while (!closed) {
                    try { Thread.sleep(15_000) } catch (e: InterruptedException) { return@thread }
                    if (System.currentTimeMillis() - lastAt > IDLE_MS) close("Nobody spoke for five minutes, so it ended.", tell = true)
                }
            }
        }

        fun sendSealed(j: JSONObject) {
            val c = cipher ?: return
            try { PeerFrames.write(out, c.seal(j.toString().toByteArray())) } catch (e: Exception) { Log.w(TAG, "send: ${e.message}") }
        }

        override fun send(line: PeerLine) {
            if (!talking || closed) return
            lastAt = System.currentTimeMillis()
            thread(name = "peer-send", isDaemon = true) { sendSealed(line.json()) }
        }

        /** PeerLink closing this wire: the talk is over. */
        override fun close() = close("Ended.", tell = true)

        fun close(why: String, tell: Boolean = false, said: String = "end") {
            synchronized(this) {
                if (closed) return
                closed = true
            }
            // Off the screen's thread: a Bluetooth write can wait.
            thread(name = "peer-close", isDaemon = true) {
                if (tell) sendSealed(JSONObject().put("t", said))
                runCatching { sock.close() }
            }
            val wasTalking = talking
            synchronized(NearbyPeers) { if (session === this) session = null }
            PeerLink.drop(this)
            if (wasTalking) onTalk?.invoke(null)
            if (wasTalking || !looking) { stopLooking(); _state.value = State.Ended(why) } else back(why)
            Log.i(TAG, "ended: $why")
        }
    }
}
