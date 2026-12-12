package dev.pan.app.service

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.hardware.camera2.CameraManager
import android.media.AudioManager
import android.net.Uri
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.provider.AlarmClock
import android.util.Log
import android.view.KeyEvent
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import dagger.hilt.android.AndroidEntryPoint
import dev.pan.app.MainActivity
import dev.pan.app.audio.FeedbackSounds
import dev.pan.app.camera.CameraAsk
import dev.pan.app.camera.CameraCapture
import dev.pan.app.data.DataRepository
import dev.pan.app.debug.TestAudio
import dev.pan.app.debug.VoiceEvents
import dev.pan.app.network.LogShipper
import dev.pan.app.network.PanServerClient
import dev.pan.app.network.SyncManager
import dev.pan.app.network.dto.Action
import dev.pan.app.network.dto.AudioUpload
import dev.pan.app.network.dto.HistoryRequest
// GeminiBrain/MediaPipe REMOVED — all AI via server (Cerebras/Gemini through Tailscale)
import dev.pan.app.audio.VoiceCollector
import dev.pan.app.audio.BargeInMonitor
import dev.pan.app.stt.GoogleStreamingStt
import dev.pan.app.tts.TtsManager
import dev.pan.app.util.Constants
import dev.pan.app.util.CpuBoost
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import javax.inject.Inject

@AndroidEntryPoint
class PanForegroundService : Service() {

    companion object {
        /** The phone card's Test (TierCards.kt): time ΠAN's voice building a short answer here. */
        const val PHONE_SPEED_TEST = "PHONE_SPEED_TEST"
        /** A car head unit's updater says how far it is (android/car/pan-update.sh, UpdateStatus). */
        const val ACTION_UPDATE_STATUS = "UPDATE_STATUS"
        /** The assistant button (VoiceAssistActivity): the next line is for ΠAN. */
        const val ACTION_ADDRESS_PAN = "ADDRESS_PAN"
        /** A line typed (or fixed by hand) in the box on Home. Extra "text". */
        const val ACTION_TYPED_LINE = "TYPED_LINE"
        /** The "Interpreting" badge on Home was tapped: stop here at once, and tell the hub. */
        const val ACTION_STOP_INTERPRETING = "STOP_INTERPRETING"
        /** The mic button's chooser: --es mode normal|listen|name (mute is TOGGLE_MIC --ez on false). */
        const val ACTION_SET_MODE = "SET_LISTEN_MODE"
        private const val TAG = "PanService"
        val lastAction = MutableStateFlow("")
        val micEnabled = MutableStateFlow(false) // Start muted — user unmutes when ready
        // STT engine status surface — read by MainViewModel for the UI badge.
        // Updated by the streaming STT loop with strings like "idle" / "listening" / "error: ...".
        val sttStatus = MutableStateFlow("idle")

        // PAN deliberation surfaces — drives the native PanThinkingCard.
        // Set true when a query is in flight to the server; flips false when the
        // first response chunk arrives.
        val isThinking = MutableStateFlow(false)
        // Conversational filler picked when a query goes out; cleared when first
        // chunk lands. Shown in the UI only — never spoken.
        val currentFiller = MutableStateFlow("")
        // What the user just asked (post-strip wake word).
        val lastQueryText = MutableStateFlow("")
        // What PAN replied with on the previous turn.
        val lastResponseText = MutableStateFlow("")
        // Wall-clock ms from query-send to stream complete. Drives the
        // ↳ X.Xs response-time badge in the native UI.
        val lastResponseMs = MutableStateFlow(0L)
        // ms until the first streaming chunk arrived (time-to-first-token-ish).
        val lastFirstChunkMs = MutableStateFlow(0L)

        // Conversational fillers — randomized per query so it doesn't feel robotic.
        private val CHAT_FILLERS = listOf(
            "Hold on, let me look that up.",
            "One sec, checking on that.",
            "Give me a moment.",
            "Let me think about that.",
            "Looking that up now.",
            "Pulling that up for you."
        )
        fun pickFiller(): String = CHAT_FILLERS.random()

        // (The audible filler was removed — see panSpeak/query path. The list
        // above is still used for the on-screen thinking card.)

        // Slack bridge — dedicated notification channel + RemoteInput plumbing.
        const val SLACK_CHANNEL_ID = "pan_slack"
        const val SLACK_REPLY_KEY = "slack_reply_text"   // RemoteInput result key
        const val SLACK_NOTIF_BASE = 2000                // notification-id namespace for Slack
        const val SLACK_POLL_INTERVAL_MS = 5000L

        // Generic alerts (meeting reminders, etc.) relayed through the SAME poll
        // queue as Slack but rendered as PLAIN notifications (no reply box).
        // Distinct channel + notif-id namespace so they never collide with Slack.
        const val ALERT_CHANNEL_ID = "pan_alerts"
        const val NAV_NOTIF_ID = 47_106                  // "take me to <place>" when Android blocks opening Maps
        const val SHOW_NOTIF_ID = 47_120                 // "show me how" when Android blocks opening ΠAN (board 1365)
        const val ALERT_NOTIF_BASE = 3000                // notification-id namespace for alerts
        // One notification per Claude thread, its latest answer (the owner, Dec 6: the thread's answers
        // stacked up in the shade). Above the alerts' range (3000 to 102999).
        const val THREAD_NOTIF_BASE = 200_000
        const val CALL_CHANNEL_ID = "pan_calls"          // someone on this ΠAN is calling, ΠAN muted: rings
        const val CALL_QUIET_CHANNEL_ID = "pan_calls_quiet"   // the same, ΠAN listening: it says who, the phone vibrates
        const val CALL_NOTIF_ID = 2900
    }

    @Inject lateinit var serverClient: PanServerClient
    @Inject lateinit var syncManager: SyncManager
    @Inject lateinit var logShipper: LogShipper
    @Inject lateinit var dataRepository: DataRepository
    @Inject lateinit var googleStt: GoogleStreamingStt
    @Inject lateinit var sherpaStt: dev.pan.app.stt.SherpaStreamingStt

    // Which recogniser is live.
    //
    // Google's is turn-based: it recognises ONE utterance and restarts, and that
    // restart is a real seam in the audio - it is where the first word of a
    // sentence goes missing, and the utterance boundary is a 3-4s silence
    // timeout, which is most of why this has never felt like a conversation.
    // Sherpa's is continuous: one stream, no restart, and the decoder decides
    // where a thought ended.
    //
    // Chosen the same way TtsManager chooses a voice - a pref, defaulting to the
    // known-good engine, switched explicitly - and resolved ONCE so it cannot
    // change underneath a running listen loop. The log line is deliberate: the
    // last engine swap in here shipped wired to nothing and nobody could tell.
    private val sttEngine: dev.pan.app.stt.SttEngine by lazy {
        val name = getSharedPreferences("pan_stt_prefs", MODE_PRIVATE)
            .getString("engine", "sherpa") ?: "sherpa"
        panLog("STT engine: $name (${if (name == "sherpa") "continuous" else "turn-based"})")
        if (name == "sherpa") sherpaStt else googleStt
    }
    @Inject lateinit var feedbackSounds: FeedbackSounds
    @Inject lateinit var tts: TtsManager
    @Inject lateinit var interpreter: dev.pan.app.interpret.InterpreterLoop
    // GeminiBrain removed — server handles all AI
    @Inject lateinit var voiceCollector: VoiceCollector
    @Inject lateinit var cameraCapture: CameraCapture
    @Inject lateinit var sensorContext: dev.pan.app.sensor.SensorContext
    @Inject lateinit var pendantBle: dev.pan.app.ble.PendantBle
    @Inject lateinit var linkManager: dev.pan.app.vpn.LinkManager
    @Inject lateinit var accessoryHub: dev.pan.app.accessory.AccessoryHub

    // Whether this service currently holds the MICROPHONE foreground-service
    // type. False when it started from the background (boot), where Android 14
    // refuses that type. STT must not run while this is false.
    @Volatile private var micForegroundActive = false

    private val serviceScope = CoroutineScope(Dispatchers.Default + SupervisorJob())
    private var screenshotWatcher: ScreenshotWatcher? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var wakeLock: PowerManager.WakeLock? = null
    private var notificationManager: NotificationManager? = null
    private lateinit var resistanceClient: ResistanceClient
    @Inject lateinit var localLlm: dev.pan.app.ai.LocalLlm
    @Inject lateinit var phoneActions: dev.pan.app.ai.PhoneActionModel
    private var lastPhoneModelSync = 0L
    private var autoTether: dev.pan.app.shell.AutoTether.Watch? = null

    // Dedup: prevent duplicate commands within 3 seconds
    private var lastProcessedText = ""
    private var lastProcessedTime = 0L
    private val DEDUP_WINDOW_MS = 3000L
    private val convoTracker = ConversationTracker()
    private var isMuted = false
    /** The mic was off when a call's sound started and the call turned it on (CallRules). */
    @Volatile private var micOpenedByCall = false
    // This car screen turned its own mic off because the phone in the car talks instead (car-seat.js).
    @Volatile private var micClosedByPhone = false
    // This car screen keeps listening and the phone in the car says its lines (car-seat.js 'split').
    @Volatile private var carSpeakerPhone: String? = null
    // This phone says the car screen's lines; the car's mic listens, so this phone sends no turns.
    @Volatile private var speaksForCar = false
    private val isCarScreen by lazy { dev.pan.app.sensor.SensorContext.isCarUnit(this) }
    /** When the hub first failed to answer during a call (elapsed time), 0 while it answers. */
    private var callPollFailedAt = 0L
    private var flashlightOn = false
    private var lastActionContext = "" // tracks what "it" / "that" refers to
    private var lastTtsDoneTime = 0L  // When TTS last finished speaking
    // A line he typed or tapped (Home's box, Allow, Deny) until onSpeech takes it (board 1363).
    @Volatile private var typedLine: String? = null
    private var panStoppedAt = 0L     // The same, but a barge-in does not clear it
    // How long PAN stays deaf after it finishes speaking.
    //
    // This is a BLUNT instrument sitting on top of two better ones: hardware AEC
    // (the reason playback uses USAGE_VOICE_COMMUNICATION with the audio mode set
    // to IN_COMMUNICATION) and stripEcho(), which matches the transcript against
    // PAN's own recent words and discards it when they overlap. Its only real job
    // is covering the acoustic tail still in the mic buffer the instant AudioTrack
    // stops - a few hundred ms, not over a second.
    //
    // 1200ms meant you had to wait more than a second after PAN stopped before it
    // could hear you, which is most of what makes it feel unconversational. Same
    // dial as the 300ms endpointing: if PAN starts transcribing its OWN last word,
    // raise THIS number rather than reaching for the whole pipeline.
    private val TTS_COOLDOWN_MS = 300L
    private val bargeInMonitor = BargeInMonitor()

    // Recent conversation history — sent to server so Claude has context
    private val conversationHistory = mutableListOf<Pair<String, String>>() // role, text
    // Ten lines forgot the start of a talk: asked about it later, Syrinx got 0 of 4 at ten lines
    // and 4 of 4 at forty (conversation test, 2026-11-05). Dropped ten at a time because a line
    // off the front changes the start of the prompt, and the hub reads everything after it again.
    private val MAX_HISTORY = 40
    private val HISTORY_TRIM = 10

    // A talk ends after half an hour of quiet. Before Nov 14 the history never ended: at 08:41 PAN
    // answered "what is the meaning of life" with "I still can't tell you", copied from the same
    // question at 04:03, four and a half hours earlier.
    private val TALK_GAP_MS = 30 * 60_000L
    private var lastHistoryAt = 0L

    private fun addToHistory(role: String, text: String) {
        val now = System.currentTimeMillis()
        if (lastHistoryAt > 0 && now - lastHistoryAt > TALK_GAP_MS && conversationHistory.isNotEmpty()) {
            panLog("New talk after ${(now - lastHistoryAt) / 60_000} min: ${conversationHistory.size} old lines set aside")
            conversationHistory.clear()
        }
        lastHistoryAt = now
        conversationHistory.add(role to text)
        if (conversationHistory.size > MAX_HISTORY) repeat(HISTORY_TRIM) { conversationHistory.removeAt(0) }
    }

    /** The hub's transcript replaces the phone's rougher guess at the same turn. */
    private fun replaceUserLine(phoneText: String, hubText: String) {
        val i = conversationHistory.indexOfLast { it.first == "User" && it.second == phoneText }
        if (i >= 0) conversationHistory[i] = "User" to hubText
    }

    // Spoken commands match the WHOLE utterance. Substring matching muted PAN on
    // "my commute was long" and unmuted it on "I had to wake up early" (voice plan,
    // phase 1). "pan" may lead or trail, "please" may come along.
    // The name in them is this device's own name for ΠAN when it has one (util/PanName.kt).
    private val MUTE_CMD get() = dev.pan.app.util.PanName.namePattern().let { n -> Regex("^(?:(?:hey |ok |okay )?$n[,.]?\\s+)?(?:please\\s+)?(?:mute(?: yourself)?|be quiet|shut up|stop listening|quiet)(?:\\s+please)?(?:[,]?\\s+$n)?[.!]?$") }
    private val UNMUTE_CMD get() = dev.pan.app.util.PanName.namePattern().let { n -> Regex("^(?:(?:hey |ok |okay )?$n[,.]?\\s+)?(?:please\\s+)?(?:unmute(?: yourself)?|wake up|start listening)(?:\\s+please)?(?:[,]?\\s+$n)?[.!]?$") }
    private val STOP_WORDS = Regex("\\b(?:stop|enough|shut up|quiet)\\b")
    // Only a plain report that the last action failed, not any sentence with
    // "not working" in it ("my code is not working" reported a music failure).
    private val DIDNT_WORK = Regex("^(?:(?:that|it) (?:didn'?t|did not) work|try something else|(?:that'?s|it'?s|that is|it is) not working)[.!]?$")
    // Only plain requests go to the calendar or the terminal. Any sentence with
    // "meeting", "email" or "check my" in it used to: "I have a meeting tomorrow and
    // I'm nervous" read out the calendar, "check my reasoning" waited 45 s on a
    // terminal.
    private val CALENDAR_ASK = Regex("^(?:what(?:'s| is| are)|whats|read|check|tell me|show me|do i have|is there|are there|any)\\b.*\\b(?:calendar|schedule|meetings?|appointments?)\\b")
    private val EMAIL_ASK = Regex("^(?:check|read|show me|open|any|do i have|what(?:'s| is| are)|whats)\\b.*\\b(?:e-?mails?|gmail|inbox|outlook)\\b|^send (?:an? )?(?:e-?mail|message)\\b")

    // Bumped by every new turn AND by a barge-in. A reply only speaks while its turn
    // is still current: cancelling the query does not un-post chunk callbacks that
    // are already queued, so an interrupted answer used to start talking again.
    private val replySeq = java.util.concurrent.atomic.AtomicInteger(0)

    private fun getHistoryContext(): String {
        if (conversationHistory.isEmpty()) return ""
        if (lastHistoryAt > 0 && System.currentTimeMillis() - lastHistoryAt > TALK_GAP_MS) return ""
        return conversationHistory.joinToString("\n") { (role, text) ->
            "$role: ${text.take(200)}"
        }
    }

    // The hub reads the conversation before his words arrive (voice-reader.js on the hub). The
    // long read goes when a reply ends, while PAN is still talking; when he starts talking it only
    // picks up the time. Runs on the main thread, which owns conversationHistory.
    private var lastWarmAt = 0L
    // Until then the next line is for ΠAN, whatever it sounds like (the assistant button).
    @Volatile private var addressedUntil = 0L

    // Music on this device's speakers (another app's): the mic hears the song, and in the car on
    // Nov 14 PAN answered the lyrics. Not PAN's own voice, which can play on the media path while
    // interpreting.
    /** Why PAN stayed quiet, for the small line on Home. Null = no line (he is still mid sentence). */
    private fun notForPanNote(reason: String?): String? = when (reason) {
        "still_talking" -> null
        "dictating" -> "Not for ΠAN: you were talking to Claude"
        "named_other" -> "Not for ΠAN: you said someone else's name"
        "other_voice" -> "Not for ΠAN: not your voice"
        "music_playing" -> "Not for ΠAN: music was playing"
        "long_line_room" -> "Not for ΠAN: sounded like talk in the room"
        "not_addressed" -> "Not for ΠAN: sounded like you were talking to someone else"
        "backchannel", "noise", "not_sure", "fault_unclear" -> "Not for ΠAN: nothing to answer"
        else -> "Not for ΠAN"
    }

    // PAN's one voice, and the voices this app no longer carries.
    private val MAIN_VOICE = "supertonic3"
    private val DEAD_VOICES = setOf("low", "medium", "high", "kokoro")

    // TEST_CAR (debug builds): car mode on any Bluetooth speaker, for testing without a car.
    @Volatile private var carForced = false
    private var testPlayer: android.media.MediaPlayer? = null

    // Car mode: held while PAN talks, so the car's music ducks under it.
    @Volatile private var carFocusHeld = false
    private val carFocus by lazy {
        android.media.AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            .setAudioAttributes(android.media.AudioAttributes.Builder()
                .setUsage(android.media.AudioAttributes.USAGE_ASSISTANT)
                .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .build()
    }

    private fun musicPlaying(): Boolean = try {
        (!tts.isSpeaking && (getSystemService(AUDIO_SERVICE) as AudioManager).isMusicActive) || musicInRoom()
    } catch (_: Exception) { false }

    // Music the phone does not play itself (a bar, a car radio): YAMNet on the mic (MusicDetector).
    private fun musicInRoom(): Boolean {
        val d = dev.pan.app.stt.MusicDetector.get(this)
        val heard = d.heardMusic()
        if (heard) panLog("Music in the room (YAMNet %.2f): only lines that name PAN".format(d.last))
        return heard
    }
    private fun warmHub() {
        val now = System.currentTimeMillis()
        if (sttEngine.queryPending || now - lastWarmAt < 2000L) return
        lastWarmAt = now
        serverClient.warm(getHistoryContext(), bench = TestAudio.active)
    }

    /**
     * The phone's own small model (board 1153), fetched from the hub while it can be reached: at most
     * every 6 hours, only on Wi-Fi (it is some hundreds of MB), quietly.
     */
    private fun syncPhoneModel() {
        val now = System.currentTimeMillis()
        if (now - lastPhoneModelSync < 6 * 3600_000L) return
        val cm = getSystemService(android.net.ConnectivityManager::class.java)
        val wifi = runCatching { cm?.getNetworkCapabilities(cm.activeNetwork)?.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_NOT_METERED) == true }.getOrDefault(false)
        if (!wifi) return
        lastPhoneModelSync = now
        serviceScope.launch { runCatching { if (phoneActions.syncFromHub(serverClient)) panLog("Phone action model updated from the hub") } }
    }

    /**
     * With no hub: the phone's own small model picks the phone action the line asks for, and the phone
     * does it (board 1153). Returns what to say, or null when it is not a phone action (or there is no
     * model yet), so the caller says why there is no answer.
     */
    private suspend fun phoneActionWithoutHub(line: String): String? {
        // Only with the hub out of reach and on a line with words (PhoneActionGate): a turn with no
        // answer from a hub that is there is the hub's, said by the caller's own words.
        if (!phoneActions.isReady() || !dev.pan.app.ai.PhoneActionGate.hasWords(line)) return null
        val hubAnswers = withTimeoutOrNull(dev.pan.app.ai.PhoneActionGate.PROBE_MS) { serverClient.checkHealth() } == true
        if (!dev.pan.app.ai.PhoneActionGate.mayRun(line, hubAnswers)) { panLog("No answer, but the hub is there: the phone's own model stays out"); return null }
        val a = phoneActions.decide(line).also {
            serviceScope.launch { kotlinx.coroutines.delay(125_000); phoneActions.releaseIfIdle() }
        } ?: return null
        panLog("No hub: the phone's own model says ${a}")
        fun act(type: String, args: Map<String, String>) =
            dispatchActions(listOf(Action(target = "device", device_type = "phone", type = type, args = args)), null, null, line)
        return when (a.optString("a")) {
            "flashlight" -> runCatching {
                val cam = getSystemService(CAMERA_SERVICE) as CameraManager
                val id = cam.cameraIdList.firstOrNull() ?: return null
                flashlightOn = a.optBoolean("on", !flashlightOn)
                cam.setTorchMode(id, flashlightOn)
                if (flashlightOn) "Flashlight on." else "Flashlight off."
            }.getOrNull()
            "battery" -> {
                val bm = getSystemService(BATTERY_SERVICE) as android.os.BatteryManager
                dev.pan.app.service.InstantWords.batteryLevel(bm.getIntProperty(android.os.BatteryManager.BATTERY_PROPERTY_CAPACITY))?.let { "Battery is at $it percent." }
            }
            "time" -> "It's " + java.text.DateFormat.getTimeInstance(java.text.DateFormat.SHORT).format(java.util.Date()) + "."
            "set_timer" -> a.optInt("seconds").takeIf { it > 0 }?.let { act("set_timer", mapOf("seconds" to "$it")); "Timer set." }
            "set_alarm" -> if (a.has("hour")) { act("set_alarm", mapOf("hour" to "${a.optInt("hour")}", "minute" to "${a.optInt("minute")}")); "Alarm set." } else null
            "media" -> a.optString("op").takeIf { it.isNotBlank() }?.let { act("media", mapOf("op" to it, "steps" to "${a.optInt("steps", 2)}")); "Okay." }
            "play_music" -> a.optString("query").takeIf { it.isNotBlank() }?.let { act("play_music", mapOf("query" to it)); "Playing it." }
            "navigate" -> a.optString("destination").takeIf { it.isNotBlank() }?.let { act("navigate", mapOf("destination" to it)); "Starting directions." }
            "compose_message" -> if (a.optString("body").isNotBlank()) {
                act("compose_message", mapOf("to" to a.optString("to"), "body" to a.optString("body"), "channel" to a.optString("channel", "text")))
                "The message is open for you to send."
            } else null
            else -> null
        }
    }

    private fun getPanDeviceId(): String =
        android.os.Build.MODEL.lowercase().replace(" ", "-")

    /**
     * Google Maps navigation to [dest] (the hub's navigate action, "take me to <place>", task 1106).
     * Android lets a service open another app only while ΠAN's own screen is on view or with
     * "Display over other apps"; otherwise the start is blocked without an error, so a heads-up
     * notification carries the same navigation for one tap. Any maps app is used when Google Maps
     * is missing (geo: link).
     */
    private fun startNavigation(dest: String) {
        val maps = "com.google.android.apps.maps"
        val hasMaps = try { packageManager.getPackageInfo(maps, 0); true } catch (_: Exception) { false }
        val nav = if (hasMaps) Intent(Intent.ACTION_VIEW, Uri.parse("google.navigation:q=${Uri.encode(dest)}")).setPackage(maps)
            else Intent(Intent.ACTION_VIEW, Uri.parse("geo:0,0?q=${Uri.encode(dest)}"))
        nav.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (nav.resolveActivity(packageManager) == null) { panLog("Navigation: no maps app for '$dest'"); return }
        val mayOpen = MainActivity.visible || android.provider.Settings.canDrawOverlays(this)
        try { startActivity(nav) } catch (e: Exception) { panLog("Navigation start failed: ${e.message}") }
        panLog("Navigation to '$dest' (${if (hasMaps) "Google Maps" else "maps app"}, ${if (mayOpen) "opened" else "notification"})")
        if (mayOpen) return
        try {
            ensureAlertChannel()
            val pending = PendingIntent.getActivity(this, NAV_NOTIF_ID, nav,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            val n = NotificationCompat.Builder(this, ALERT_CHANNEL_ID)
                .setContentTitle("Navigate to $dest")
                .setContentText("Tap to start the route")
                .setSmallIcon(android.R.drawable.ic_dialog_map)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_NAVIGATION)
                .setAutoCancel(true)
                .setContentIntent(pending)
                .build()
            notificationManager?.notify(NAV_NOTIF_ID, n)
        } catch (e: Exception) { panLog("Navigation notification failed: ${e.message}") }
    }

    /**
     * Show me how (ui/components/Pointer.kt): ΠAN's own screen at the spot, the spot ringed. With
     * ΠAN on view the ring shows at once; otherwise the app is opened when Android allows it, and a
     * notification carries it for one tap when it does not (as startNavigation does).
     */
    private fun showSpot(spot: String) {
        if (spot !in dev.pan.app.ui.components.Pointer.SPOTS) { panLog("show_screen: no spot \"$spot\" in this app"); return }
        if (MainActivity.visible) { mainHandler.post { dev.pan.app.ui.components.Pointer.show(spot) }; panLog("show_screen: $spot (on view)"); return }
        val open = Intent(this, MainActivity::class.java).putExtra(MainActivity.EXTRA_SHOW_SPOT, spot)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
        val mayOpen = android.provider.Settings.canDrawOverlays(this)
        panLog("show_screen: $spot (${if (mayOpen) "opened" else "notification"})")
        if (mayOpen) { runCatching { startActivity(open) }.onFailure { panLog("show_screen failed: ${it.message}") }; return }
        try {
            ensureAlertChannel()
            val pending = PendingIntent.getActivity(this, SHOW_NOTIF_ID, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            val n = NotificationCompat.Builder(this, ALERT_CHANNEL_ID)
                .setContentTitle("Here is where")
                .setContentText("Tap to see it in ΠAN")
                .setSmallIcon(android.R.drawable.ic_menu_info_details)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setContentIntent(pending)
                .build()
            notificationManager?.notify(SHOW_NOTIF_ID, n)
        } catch (e: Exception) { panLog("show_screen notification failed: ${e.message}") }
    }

    /** Dispatch actions from server response — handles new actions[] and backward-compat route field */
    private fun dispatchActions(actions: List<Action>?, route: String?, query: String?, text: String) {
        val deviceId = getPanDeviceId()
        // Handle new actions[] first — filter to phone-targeted actions
        actions?.filter { action ->
            action.device_type == "phone" ||
            (action.target == "device" && (action.device_id == null || action.device_id == deviceId))
        }?.forEach { action ->
            when (action.type) {
                "play_music" -> {
                    val q = action.args?.get("query") ?: query ?: text
                    val explicitService = when {
                        text.lowercase().contains("youtube") -> "youtube"
                        text.lowercase().contains("spotify") -> "spotify"
                        else -> null
                    }
                    resistanceClient.tryPlayMusic(applicationContext, q, explicitService)
                }
                "navigate" -> {
                    val dest = action.args?.get("destination") ?: query ?: text
                    startNavigation(dest)
                }
                // The music from the hub (media-ask.js, 0.5.79, board 1169): the media volume a few
                // steps down or up, or the media keys. "Turn the music down a bit" used to get
                // "Done. Muted." and a music search for the words "turn down".
                "media" -> {
                    val op = action.args?.get("op") ?: ""
                    val steps = (action.args?.get("steps")?.toIntOrNull() ?: 2).coerceIn(1, 8)
                    try {
                        val am = getSystemService(AUDIO_SERVICE) as AudioManager
                        fun key(code: Int) {
                            am.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, code))
                            am.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_UP, code))
                        }
                        when (op) {
                            "down" -> repeat(steps) { am.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_LOWER, 0) }
                            "up" -> repeat(steps) { am.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_RAISE, 0) }
                            "pause" -> key(KeyEvent.KEYCODE_MEDIA_PAUSE)
                            "play" -> key(KeyEvent.KEYCODE_MEDIA_PLAY)
                            "next" -> key(KeyEvent.KEYCODE_MEDIA_NEXT)
                            "previous" -> key(KeyEvent.KEYCODE_MEDIA_PREVIOUS)
                            else -> panLog("media: unknown op $op")
                        }
                        panLog("media: $op x$steps, music volume now ${am.getStreamVolume(AudioManager.STREAM_MUSIC)}")
                    } catch (e: Exception) {
                        panLog("media failed: ${e.message}")
                        mainHandler.post { panSpeak("The phone wouldn't let me change the music. Nothing changed.") }
                    }
                }
                // Timers and alarms from the hub (timer-ask.js, 0.5.72): set in the phone's own clock
                // app with no screen. "Set a timer for ten minutes" used to get "Ten minutes it is."
                // and nothing was set.
                "set_timer" -> {
                    val secs = action.args?.get("seconds")?.toIntOrNull()
                    if (secs == null || secs <= 0) { panLog("set_timer: no length"); mainHandler.post { panSpeak("I couldn't read the timer's length, so nothing is set.") } }
                    else try {
                        startActivity(Intent(AlarmClock.ACTION_SET_TIMER).apply {
                            putExtra(AlarmClock.EXTRA_LENGTH, secs)
                            putExtra(AlarmClock.EXTRA_MESSAGE, "ΠAN")
                            putExtra(AlarmClock.EXTRA_SKIP_UI, true)
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        })
                        panLog("Timer set: $secs s")
                    } catch (e: Exception) {
                        panLog("Timer failed: ${e.message}")
                        mainHandler.post { panSpeak("Sorry, the clock app wouldn't take the timer. Nothing is set.") }
                    }
                }
                "set_alarm" -> {
                    val hour = action.args?.get("hour")?.toIntOrNull()
                    val minute = action.args?.get("minute")?.toIntOrNull() ?: 0
                    if (hour == null) { panLog("set_alarm: no hour"); mainHandler.post { panSpeak("I couldn't read the time, so no alarm is set.") } }
                    else try {
                        startActivity(Intent(AlarmClock.ACTION_SET_ALARM).apply {
                            putExtra(AlarmClock.EXTRA_HOUR, hour)
                            putExtra(AlarmClock.EXTRA_MINUTES, minute)
                            putExtra(AlarmClock.EXTRA_MESSAGE, action.args?.get("label") ?: "ΠAN")
                            putExtra(AlarmClock.EXTRA_SKIP_UI, true)
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        })
                        panLog("Alarm set: $hour:$minute")
                    } catch (e: Exception) {
                        panLog("Alarm failed: ${e.message}")
                        mainHandler.post { panSpeak("Sorry, the clock app wouldn't take the alarm. Nothing is set.") }
                    }
                }
                // A message read back by the hub (safety-gate.js, level 2): opened for him to send with
                // his own tap. ΠAN never sends it.
                "compose_message" -> {
                    val to = action.args?.get("to").orEmpty()
                    val body = action.args?.get("body").orEmpty()
                    val email = action.args?.get("channel") == "email"
                    try {
                        val i = if (email) Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:")).apply {
                            putExtra(Intent.EXTRA_SUBJECT, ""); putExtra(Intent.EXTRA_TEXT, body)
                        } else Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:")).apply { putExtra("sms_body", body) }
                        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        startActivity(i)
                        panLog("Message to '$to' opened for him to send (${if (email) "email" else "text"})")
                    } catch (e: Exception) {
                        panLog("Compose failed: ${e.message}")
                        mainHandler.post { panSpeak("I couldn't open the message app.") }
                    }
                }
                "show_notification" -> {
                    // Future: show system notification with action.args["title"] / action.args["body"]
                    panLog("show_notification action received (not yet implemented)")
                }
                // The phone's own acts, no screen control or shell needed (hub smart-tools.js
                // phone_app / phone_flashlight / phone_settings, board 1332, app 0.5.133).
                "open_app" -> Thread {   // the money check may ask the Play Store: never on the main thread
                    val want = action.args?.get("app").orEmpty()
                    val pm = packageManager
                    val apps = pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
                        .map { AppPick.App(it.loadLabel(pm).toString(), it.activityInfo.packageName) }.distinctBy { it.pkg }
                    val app = AppPick.pick(want, apps)
                    // The money lock (MoneyLock.kt, board 1389): a money app is never opened by ΠAN.
                    val lock = app?.let { MoneyLock.app(this@PanForegroundService, it.pkg, justOpen = true) }
                    if (lock?.locked == true) { panLog("open_app: money lock on ${app.pkg}"); mainHandler.post { panSpeak(lock.why) }; return@Thread }
                    val launch = app?.let { pm.getLaunchIntentForPackage(it.pkg) }
                    if (launch == null) { panLog("open_app: no app called \"$want\""); mainHandler.post { panSpeak("There's no app called $want on this phone.") } }
                    else runCatching { startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                        .onFailure { panLog("open_app failed: ${it.message}"); mainHandler.post { panSpeak("${app.label} didn't open.") } }
                }.apply { isDaemon = true }.start()
                "flashlight" -> {
                    runCatching {
                        val cam = getSystemService(CAMERA_SERVICE) as CameraManager
                        val id = cam.cameraIdList.firstOrNull { cam.getCameraCharacteristics(it).get(android.hardware.camera2.CameraCharacteristics.FLASH_INFO_AVAILABLE) == true }
                            ?: error("no flash on this phone")
                        flashlightOn = when (action.args?.get("on")) { "on" -> true; "off" -> false; else -> !flashlightOn }
                        cam.setTorchMode(id, flashlightOn)
                    }.onFailure { panLog("flashlight failed: ${it.message}"); mainHandler.post { panSpeak("The flashlight didn't switch.") } }
                }
                // Show me how (board 1365, hub show-me-how.js): open ΠAN at a spot and ring it. Points only.
                "show_screen" -> showSpot(action.args?.get("spot").orEmpty())
                "open_settings" -> {
                    val page = when (action.args?.get("page")) {
                        "wifi" -> android.provider.Settings.ACTION_WIFI_SETTINGS
                        "bluetooth" -> android.provider.Settings.ACTION_BLUETOOTH_SETTINGS
                        "display" -> android.provider.Settings.ACTION_DISPLAY_SETTINGS
                        "sound" -> android.provider.Settings.ACTION_SOUND_SETTINGS
                        "battery" -> Intent.ACTION_POWER_USAGE_SUMMARY
                        "location" -> android.provider.Settings.ACTION_LOCATION_SOURCE_SETTINGS
                        "apps" -> android.provider.Settings.ACTION_APPLICATION_SETTINGS
                        "notifications" -> "android.settings.ALL_APPS_NOTIFICATION_SETTINGS"
                        "network" -> android.provider.Settings.ACTION_WIRELESS_SETTINGS
                        "storage" -> android.provider.Settings.ACTION_INTERNAL_STORAGE_SETTINGS
                        "date" -> android.provider.Settings.ACTION_DATE_SETTINGS
                        "language" -> android.provider.Settings.ACTION_LOCALE_SETTINGS
                        "accessibility" -> android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS
                        else -> android.provider.Settings.ACTION_SETTINGS
                    }
                    runCatching { startActivity(Intent(page).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                        .recoverCatching { startActivity(Intent(android.provider.Settings.ACTION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                        .onFailure { panLog("open_settings failed: ${it.message}") }
                }
                else -> panLog("Unknown action type: ${action.type}")
            }
        }
        // Backward compat: fall back to route field if no actions were provided
        if (actions.isNullOrEmpty() && (route == "music" || route == "play_music")) {
            val songQuery = query ?: text
            val explicitService = when {
                text.lowercase().contains("youtube") -> "youtube"
                text.lowercase().contains("spotify") -> "spotify"
                else -> null
            }
            resistanceClient.tryPlayMusic(applicationContext, songQuery, explicitService)
        }
    }

    /** Best-effort: ship one conversation turn to server for persistent history */
    // His conversation, set aside while a benchmark runs (TEST_AUDIO). Test lines
    // must never end up in it, and a run must not start from whatever he last said.
    private var benchSavedHistory: List<Pair<String, String>>? = null
    // A run unmutes PAN to play its clips and mutes it again at the end, which a run that
    // dies never reaches.
    private var benchStartedMuted = false

    // Ends a session nothing has played into for 2 minutes. A run's longest pause between
    // clips is a slow reply, well under that. Without it, a run that died (the USB cable came
    // out mid-run, 2026-11-03) left the microphone replaced by silence and PAN unmuted, deaf
    // to him until the app restarted.
    // A live session (TEST_LIVE) plays nothing, so it ends 30 minutes after it began instead:
    // left on, it would quietly keep his real conversation out of his history.
    private val benchWatchdog = object : Runnable {
        override fun run() {
            if (!TestAudio.active) return
            val limit = if (TestAudio.live) 30 * 60_000L else 120_000L
            if (TestAudio.idleMs() < limit) { mainHandler.postDelayed(this, 30_000L); return }
            panLog(if (TestAudio.live) "Live benchmark: 30 minutes up, ending it"
                   else "Benchmark abandoned: nothing played for 2 minutes, ending it")
            endBench()
            if (benchStartedMuted && !isMuted) muteNow()
        }
    }

    private fun beginBench() {
        benchSavedHistory = conversationHistory.toList()
        conversationHistory.clear()
        benchStartedMuted = isMuted
        mainHandler.removeCallbacks(benchWatchdog)
        mainHandler.postDelayed(benchWatchdog, 30_000L)
        VoiceEvents.emit("bench_start", "muted" to isMuted)
        panLog("Benchmark started: history set aside, nothing persisted")
    }

    private fun resetConversationForBench() {
        tts.stop()
        cancelInFlight()
        cancelHold("bench reset")
        pendingTurn = null
        conversationHistory.clear()
        // A scenario may repeat an earlier scenario's line on purpose.
        lastProcessedText = ""
        lastProcessedTime = 0L
        lastTtsDoneTime = 0L
        VoiceEvents.emit("bench_reset")
    }

    private fun endBench() {
        mainHandler.removeCallbacks(benchWatchdog)
        TestAudio.end()
        resetConversationForBench()
        benchSavedHistory?.let { conversationHistory.addAll(it) }
        benchSavedHistory = null
        VoiceEvents.emit("bench_end")
        panLog("Benchmark ended: history restored")
    }

    /**
     * Same as the mute button: silence in both directions. Saying "shut up" and then being
     * talked over for another sentence is the whole complaint.
     */
    private fun muteNow() {
        isMuted = true
        tts.stop()
        cancelInFlight()
        cancelHold("muted")
        sttEngine.enabled = false
        micEnabled.value = false
        notificationManager?.notify(Constants.NOTIFICATION_ID, buildNotification(listening = false, connected = serverClient.isConnected.value))
    }

    /** Until when the "Okay, just listening." of a mode change may still be said. */
    private var modeAckUntil = 0L

    /** Change the listening mode (voice, the hub, or the button's chooser through ACTION_SET_MODE). */
    private fun setListenMode(m: dev.pan.app.audio.ListenMode.Mode) {
        if (m == dev.pan.app.audio.ListenMode.Mode.LISTEN) modeAckUntil = System.currentTimeMillis() + 6_000L
        dev.pan.app.audio.ListenMode.set(this, m)
    }

    /** Speak part of turn [seq]'s reply, unless a newer turn or a barge-in moved on. */
    private fun speakReply(seq: Int, text: String) {
        mainHandler.post {
            if (replySeq.get() != seq) return@post
            if (replyWaiting.isEmpty() && !heIsTalking()) {
                // PAN is answering it now, so his next words are a new turn, not more of this one.
                pendingTurn = null
                panSpeak(text)
                return@post
            }
            // He is still talking: the reply waits for him, as a person's would. It used to start
            // on top of the rest of his sentence ("be our interpreter, [pause] she speaks
            // Japanese"), and nothing he says while PAN talks is transcribed, so the rest was lost
            // (voicebench interp, 2026-11-03). Waiting keeps pendingTurn too, so the rest joins
            // this turn (carry_on) and this reply is superseded. Capped, so a noisy room cannot
            // keep PAN quiet. The cap has to outlast a whole line: "hey pan" commits alone, and at
            // 2.5 s, or with a wait that ended on his first pause, the reply to it started just
            // before the line itself committed, and the line was dropped (conversation test,
            // 2026-11-05).
            if (replyWaiting.isEmpty()) {
                replyWaitStart = android.os.SystemClock.elapsedRealtime()
                VoiceEvents.emit("reply_wait", "text" to text)
                mainHandler.postDelayed(drainReplyWaiting, 50L)
            }
            replyWaiting.addLast(seq to text)
        }
    }

    // Sentences of a reply waiting for him to finish, in order (main thread only).
    private val replyWaiting = ArrayDeque<Pair<Int, String>>()
    private var replyWaitStart = 0L
    private val REPLY_WAIT_MAX_MS = 6000L

    private fun heIsTalking() = sttEngine.stillTalking() || sttEngine.turnOpen()

    private val drainReplyWaiting = object : Runnable {
        override fun run() {
            while (replyWaiting.isNotEmpty() && replyWaiting.first().first != replySeq.get()) replyWaiting.removeFirst()
            if (replyWaiting.isEmpty()) return
            val waited = android.os.SystemClock.elapsedRealtime() - replyWaitStart
            if (waited < REPLY_WAIT_MAX_MS && heIsTalking()) {
                mainHandler.postDelayed(this, 50L)
                return
            }
            VoiceEvents.emit("reply_go", "waited_ms" to waited)
            pendingTurn = null
            while (replyWaiting.isNotEmpty()) {
                val (s, t) = replyWaiting.removeFirst()
                if (s == replySeq.get()) panSpeak(t)
            }
        }
    }

    /**
     * Index of the first clause break (, ; :) with at least four words before it, or -1.
     * Only a break already followed by a space counts, so "1,000" is never split mid-number.
     * A one-word "Well," or "Sure," stays with what follows: a clip that short sounds clipped.
     */
    private val SENTENCE_ENDS = setOf('.', '!', '?', '。', '！', '？')

    private fun firstClauseEnd(buf: String): Int {
        for (i in 0 until buf.length - 1) {
            // Japanese and Chinese clause marks (、，；：) have no space after them and no spaces
            // between words (board 1175, Dec 2: a Japanese reply never cut early): 8 characters
            // before one stand in for the 4 words.
            if (buf[i] in WIDE_CLAUSE) { if (buf.substring(0, i).trim().length >= 8) return i else continue }
            if (buf[i] != ',' && buf[i] != ';' && buf[i] != ':') continue
            if (buf[i + 1] != ' ') continue
            if (buf.substring(0, i).trim().split(Regex("\\s+")).size >= 4) return i
        }
        return -1
    }
    private val WIDE_CLAUSE = charArrayOf('、', '，', '；', '：')

    private fun persistHistoryTurn(role: String, text: String) {
        // Benchmark lines are not his conversation (TestAudio.kt); nothing is kept in Don't remember.
        if (TestAudio.active || dev.pan.app.audio.ListenMode.forgetting()) return
        serviceScope.launch(Dispatchers.IO) {
            try {
                serverClient.api.appendHistory(
                    HistoryRequest(role = role, text = text, device_id = getPanDeviceId())
                )
            } catch (_: Exception) { /* best effort */ }
        }
    }

    /** Load recent history from server into in-memory conversationHistory on startup */
    private suspend fun loadHistory() {
        if (!serverClient.ownersDevice()) return   // the hub keeps no history of a person's talk yet
        try {
            val resp = serverClient.api.getHistory(getPanDeviceId(), limit = MAX_HISTORY)
            if (resp.isSuccessful) {
                resp.body()?.turns?.forEach { turn ->
                    conversationHistory.add(Pair(turn.role, turn.text))
                }
                if (conversationHistory.isNotEmpty()) {
                    // The hub sends only the last half hour (GET /api/v1/history), so this talk goes on.
                    lastHistoryAt = System.currentTimeMillis()
                    panLog("Loaded ${conversationHistory.size} history turns from server")
                }
            }
        } catch (_: Exception) { /* best effort */ }
    }

    /**
     * Claim the MICROPHONE foreground-service type, if we do not already hold it.
     *
     * Needed because a boot start cannot take that type (see onCreate): the
     * service comes up as CONNECTED_DEVICE and must upgrade before any recording.
     * Safe to call repeatedly; startForeground on an already-foreground service
     * just updates it. Still guarded by try/catch, because if we are somehow not
     * in an eligible state this must degrade rather than kill the service, which
     * is the exact failure that made PAN unable to survive a reboot at all.
     */
    private fun ensureMicForeground(): Boolean {
        if (micForegroundActive) return true
        val hasMic = ContextCompat.checkSelfPermission(
            this, Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
        if (!hasMic) return false
        return try {
            ServiceCompat.startForeground(
                this,
                Constants.NOTIFICATION_ID,
                buildNotification(listening = true, connected = serverClient.isConnected.value),
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            )
            micForegroundActive = true
            panLog("microphone foreground type acquired")
            true
        } catch (e: SecurityException) {
            panLog("cannot acquire mic foreground type yet: ${e.message}")
            false
        }
    }

    // Persistent log — ships to PAN server via batched telemetry endpoint
    private fun panLog(msg: String) {
        Log.i(TAG, msg)
        // Don't remember: the phone's log lines carry what was said, and they go to the hub.
        if (::logShipper.isInitialized && !dev.pan.app.audio.ListenMode.forgetting()) {
            logShipper.info("service", msg)
        }
    }

    // Screen off receiver — stops TTS when power button is pressed
    private val screenOffReceiver = object : android.content.BroadcastReceiver() {
        override fun onReceive(ctx: android.content.Context?, intent: Intent?) {
            if (intent?.action == Intent.ACTION_SCREEN_OFF) {
                if (tts.isSpeaking) {
                    tts.stop()
                    panLog("TTS stopped — screen off (power button)")
                }
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        panLog("PAN service created")
        // Surface installed build to server so the Phone Atlas / dashboard
        // Updater node can compare phone version vs server-published version.
        panLog("Build: versionCode=${dev.pan.app.BuildConfig.VERSION_CODE} versionName=${dev.pan.app.BuildConfig.VERSION_NAME} appId=${dev.pan.app.BuildConfig.APPLICATION_ID}")

        // Register screen off receiver for power button TTS stop
        registerReceiver(screenOffReceiver, android.content.IntentFilter(Intent.ACTION_SCREEN_OFF))
        // The load widget's 5 s refresh while the screen is on and a widget is placed (board 1231).
        LoadWidget.loop(this, serviceScope, serverClient)
        // This phone signs what it sends, once a minute, with a key in its security chip (board 1245).
        dev.pan.app.security.DeviceProof.loop(this, serviceScope, serverClient) { panLog(it) }
        // New screenshots go to the hub, for a look and for Intuition (board 1262).
        screenshotWatcher = ScreenshotWatcher(this, serviceScope, serverClient) { panLog(it) }.also { it.start() }
        // ΠAN's own shell (board 1233): asks the hub for shell actions only when switched on and its server runs.
        dev.pan.app.shell.ShellClient.loop(this, serviceScope, PanAccessibilityService.hubDeviceId, dev.pan.app.di.DeviceNameHolder.name) { panLog(it) }
        // USB tethering on by itself when plugged into a cable he shares with (board 1232, AutoTether).
        if (!isCarScreen) autoTether = dev.pan.app.shell.AutoTether.Watch(this, serviceScope, { setOfNotNull(accessoryHub.car.value) }) { panLog(it) }.also { it.start() }

        // Glasses, headphones, watch: route PAN's voice to the one chosen in Settings.
        runCatching { accessoryHub.start() }.onFailure { panLog("accessories: ${it.message}") }
        // In the car the phone does the work and the car is its speakers (Nov 15): PAN talks on the
        // media path through the car, music ducks under it, and the phone's own mic keeps listening.
        serviceScope.launch {
            accessoryHub.car.collect { car ->
                val on = car != null || carForced
                sensorContext.car = car?.toString() ?: if (carForced) "car" else null
                if (tts.carMode != on) {
                    tts.carMode = on
                    panLog(if (on) "Car mode on: $car" else "Car mode off")
                }
            }
        }

        // The listening mode (audio/ListenMode.kt): kept across restarts. The hub and the
        // notification hear of every change, mute included (the mic button).
        dev.pan.app.audio.ListenMode.load(this)
        // This device's own personality, sent with every turn (util/Personality.kt). A phone from
        // before 0.5.57 kept the hub's shared text in its settings table: it moves over once.
        dev.pan.app.util.Personality.load(this)
        dev.pan.app.util.PanName.load(this)
        serviceScope.launch {
            runCatching {
                if (!dev.pan.app.util.Personality.saved(applicationContext))
                    dataRepository.getSetting("personality")?.let { dev.pan.app.util.Personality.set(applicationContext, it) }
            }
        }
        serviceScope.launch {
            kotlinx.coroutines.flow.combine(dev.pan.app.audio.ListenMode.mode, micEnabled) { m, on -> if (on) m.wire else "mute" }
                .collect { wire ->
                    runCatching { serverClient.postListenMode(wire) }
                    notificationManager?.notify(Constants.NOTIFICATION_ID, buildNotification(listening = micEnabled.value, connected = serverClient.isConnected.value))
                }
        }

        // Initialize resistance client for path-of-least-resistance routing
        resistanceClient = ResistanceClient(this)
        resistanceClient.syncFromServer()

        // llama.cpp DISABLED — too slow on CPU, causes memory conflicts with MediaPipe
        // GeminiBrain (MediaPipe GPU) handles on-device AI instead

        notificationManager = getSystemService(NotificationManager::class.java)
        createNotificationChannel()

        // Request battery optimization exemption so Android doesn't kill our audio
        requestBatteryExemption()

        val hasMicPermission = ContextCompat.checkSelfPermission(
            this, Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED

        if (hasMicPermission) {
            // ANDROID 14 BACKGROUND-START RULE — this is why PAN never survived a
            // reboot.
            //
            // RECORD_AUDIO is a foreground-ONLY permission, so starting a
            // MICROPHONE foreground service additionally requires the app to be
            // in an eligible (foreground) state. Holding the permission is not
            // enough. A BootReceiver start is a BACKGROUND start, so this threw
            // SecurityException, took the whole service down with it, and the
            // system kept retrying: "PAN keeps stopping". Nothing ran after a
            // reboot, which is why no phone logs reached the hub for weeks and
            // why remote access looked broken.
            //
            // Falling back to CONNECTED_DEVICE keeps the service alive. That type
            // is declared in the manifest, is legal from a background start, and
            // is now literally accurate: this service owns the pendant BLE link.
            // The microphone type is claimed later, from the foreground, by
            // ensureMicForeground() when STT actually starts.
            try {
                ServiceCompat.startForeground(
                    this,
                    Constants.NOTIFICATION_ID,
                    buildNotification(listening = true, connected = false),
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                )
                micForegroundActive = true
            } catch (e: SecurityException) {
                micForegroundActive = false
                Log.w(TAG, "mic FGS refused (background start), falling back: ${e.message}")
                ServiceCompat.startForeground(
                    this,
                    Constants.NOTIFICATION_ID,
                    buildNotification(listening = false, connected = false),
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
                )
            }

            // Wire up logging
            sttEngine.onLog = { msg -> panLog(msg) }
            // All AI via server — no local model init needed

            // When TTS finishes speaking, restart STT listening
            sttEngine.isTtsSpeaking = { tts.isSpeaking }
            (sttEngine as? dev.pan.app.stt.SherpaStreamingStt)?.let { s ->
                s.onPauseTts = { tts.pause() }
                s.onResumeTts = { tts.resume() }
                // Board 1261: words over ΠAN (no stop word): was it meant for ΠAN? The hub answers by meaning.
                s.askOver = { words ->
                    val r = serverClient.hubJson("POST", "/api/v1/voice/over", org.json.JSONObject().put("text", words))
                    if (r != null && r.first == 200 && r.second.has("for_pan")) r.second.optBoolean("for_pan") else null
                }
            }
            (sttEngine as? dev.pan.app.stt.SherpaStreamingStt)?.onBackchannel = {
                if (tts.isSpeaking) 0L else tts.piper.hum()
            }
            serviceScope.launch {
                val on = dataRepository.getSetting("backchannel_enabled") == "true"
                dev.pan.app.stt.SherpaStreamingStt.backchannelOn = on
                if (on) tts.piper.prepareHum()
            }
            sttEngine.onSpeechStart { mainHandler.post { warmHub() } }
            // sttEngine.onInterrupt is the SECOND barge-in path — fires when
            // the SpeechRecognizer thinks the user spoke during TTS playback.
            // It races BargeInMonitor: STT can flip on its own internal
            // "speech detected" heuristic from TTS bleed it picks up,
            // calling tts.stop() before BargeInMonitor's AEC + threshold
            // logic has even decided. Removing the auto-stop here so only
            // BargeInMonitor controls TTS interruption — single source of
            // truth, no race. The log still fires so we can see if STT
            // was independently detecting speech (useful diagnostic) but
            // we no longer act on it. (TTS-cutoff fix 2026-06-05.)
            sttEngine.onInterrupt = {
                if (sttEngine.listensThroughTts) {
                    // Continuous engine: this only fires on a FINAL transcript
                    // that still had real words in it after echo stripping, so
                    // the race described above cannot happen - there is no
                    // energy heuristic to lose to, and PAN's own voice has
                    // already been subtracted. Act on it.
                    panLog("Barge-in (words heard during TTS) — stopping TTS")
                    // Stop the ANSWER, not just the sound: the rest of it is still
                    // streaming from the hub and would start PAN talking again.
                    replySeq.incrementAndGet()
                    cancelInFlight()
                    cancelHold("barge-in")
                    tts.stop()
                    // Clear the post-TTS cooldown, or the sentence that just
                    // interrupted PAN gets thrown away by it.
                    //
                    // tts.stop() lands as onSpeakingStateChanged(false), which
                    // sets lastTtsDoneTime = now. onSpeech then drops anything
                    // arriving inside TTS_COOLDOWN_MS. That cooldown exists to
                    // filter ECHO, and this text has already been filtered by a
                    // strictly better test: it was transcribed, PAN's own words
                    // were subtracted from it, and words survived. Letting the
                    // blunt timer veto the precise check is how you end up
                    // having to repeat yourself.
                    lastTtsDoneTime = 0L
                } else {
                    panLog("STT detected speech during TTS (deferring to BargeInMonitor)")
                }
            }
            val audioManager = getSystemService(AUDIO_SERVICE) as AudioManager
            // The card's number: from the moment he stopped to the moment the voice starts. It used
            // to run from sending the audio to the end of the reply stream, so it said 1.5 to 2.5 s
            // when he was really waiting 3 s (2026-11-05).
            tts.onPlayStart = {
                sttEngine.onTtsSound()
                val from = voiceFrom
                if (from > 0L) {
                    voiceFrom = 0L
                    lastResponseMs.value = System.currentTimeMillis() - from
                    if (phoneTurn) PhoneSpeed.record(this, System.currentTimeMillis() - from)
                }
                phoneTurn = false
            }
            interpreter.onLine = { line -> mainHandler.post { speakInterpreted(line) } }
            interpreter.onDraft = { say, voice, out -> if (!isMuted) tts.prepareLine(say, voice, out) }
            interpreter.onHandOver = { text -> mainHandler.post { onSpeech(text) } }
            interpreter.onNote = { note -> panLog(note) }
            // A line neither phone of a talk nearby can translate: the hub's translator (board 1202).
            interpreter.hubTranslate = { text, src, tgt -> serverClient.translateText(text, src, tgt) }
            dev.pan.app.interpret.NearbyPeers.onTalk = { theirs -> mainHandler.post { peerTalk(theirs) } }
            tts.onPiece = { piece -> speechPieces.add(piece) }
            tts.onSpeakingStateChanged = { speaking ->
                if (!speaking) shipSpeechTimes()
                if (speaking) {
                    // Switch to telephony communication mode so AEC gets the speaker
                    // reference signal and can cancel TTS bleed from the mic.
                    // speakerphoneOn=true keeps audio on the main speaker (not earpiece).
                    // This is the "speakerphone call" configuration — the proven AEC path.
                    if (!tts.plainPath) {
                        audioManager.mode = AudioManager.MODE_IN_COMMUNICATION
                        @Suppress("DEPRECATION")
                        audioManager.isSpeakerphoneOn = true
                    }
                    // In the car, the music ducks under PAN like under a navigation prompt.
                    if (tts.carMode && !carFocusHeld) {
                        carFocusHeld = runCatching { audioManager.requestAudioFocus(carFocus) }.getOrNull() ==
                            AudioManager.AUDIOFOCUS_REQUEST_GRANTED
                    }
                    // MODE_IN_COMMUNICATION above stays either way: it is what
                    // gives the hardware AEC its speaker reference, and both
                    // engines depend on that. Only the energy monitor is
                    // conditional - a continuous engine is already listening
                    // through the TTS, and a second AudioRecord on the same mic
                    // is how you get a device-specific init failure.
                    if (!sttEngine.listensThroughTts) bargeInMonitor.start(serviceScope)
                } else {
                    // TTS ended naturally — restore normal audio mode, stop monitor, restart STT
                    if (!sttEngine.listensThroughTts) bargeInMonitor.stop()
                    sttEngine.onTtsDone()
                    if (carFocusHeld) {
                        runCatching { audioManager.abandonAudioFocusRequest(carFocus) }
                        carFocusHeld = false
                    }
                    if (!dev.pan.app.audio.CallAudio.active) audioManager.mode = AudioManager.MODE_NORMAL
                    lastTtsDoneTime = System.currentTimeMillis()
                    panStoppedAt = lastTtsDoneTime
                    if (sttEngine.enabled && !sttEngine.isListening) {
                        sttEngine.startListening { text, isFinal ->
                            if (text.isNotBlank() && isFinal) onSpeech(text)
                        }
                    }
                }
            }

            bargeInMonitor.onBargeIn = {
                if (tts.isSpeaking) {
                    panLog("Barge-in — stopping TTS, resuming STT")
                    tts.stop()
                    bargeInMonitor.stop()
                    if (!dev.pan.app.audio.CallAudio.active) audioManager.mode = AudioManager.MODE_NORMAL
                    lastTtsDoneTime = System.currentTimeMillis()
                    if (sttEngine.enabled && !sttEngine.isListening) {
                        sttEngine.startListening { text, isFinal ->
                            if (text.isNotBlank() && isFinal) onSpeech(text)
                        }
                    }
                }
            }
            bargeInMonitor.onLog = { msg -> panLog(msg) }

            panLog("AI: all queries via server (Cerebras/Gemini through Tailscale)")

            // Auto-download Piper TTS voice in background (never blocks startup)
            // One voice everywhere, the phone's (the owner, Nov 15): Supertonic 3. The Piper voices (low,
            // medium, high) speak nothing on sherpa-onnx 2.x ("no frontend available", 0 samples),
            // and this used to download Piper medium on every fresh install and switch to it, so a
            // new install went mute (the car unit and the OnePlus Pad, Nov 15). Anyone still on one
            // is moved to Supertonic 3, with the Android voice until it has downloaded.
            CoroutineScope(Dispatchers.IO).launch {
                val piper = tts.piper
                piper.dropOldVoiceFiles()
                tts.onLog = { panLog(it) }
                // What to do is VoiceChoice's to say (tts/VoiceChoice.kt, with a test for every state
                // the setting can be in). Every case logs a line: the car unit spoke in the Android
                // voice from Nov 17 to Nov 19 because the one case it was in said nothing.
                val plan = dev.pan.app.tts.VoiceChoice.atStart(tts.voiceQuality, tts.voicePicked) { piper.isFullyReady(it) }
                panLog(plan.say)
                when (plan.action) {
                    dev.pan.app.tts.VoiceChoice.StartAction.USE -> mainHandler.post {
                        // Setting the voice loads it too.
                        if (plan.setting != null) tts.voiceQuality = plan.voice else tts.activateVoice(plan.voice)
                    }
                    dev.pan.app.tts.VoiceChoice.StartAction.KEEP_ANDROID -> {}
                    dev.pan.app.tts.VoiceChoice.StartAction.DOWNLOAD -> {
                        plan.setting?.let { s -> mainHandler.post { tts.voiceQuality = s } }
                        val ok = piper.downloadVoice(plan.voice)
                        if (ok) {
                            mainHandler.post {
                                // Unless the Android voice was chosen in Settings while this ran.
                                if (!(tts.voicePicked && tts.voiceQuality == dev.pan.app.tts.VoiceChoice.ANDROID)) {
                                    tts.voiceQuality = plan.voice
                                    panLog("Voice: ${plan.voice} ready")
                                }
                            }
                        } else {
                            panLog("Voice: ${plan.voice} download failed, the Android voice speaks until the next start tries again")
                        }
                    }
                }
            }

            // Voice collector — DISABLED on phone (Android can't run two AudioRecords)
            // Raw audio for voice training comes from PC mic or pendant
            // Phone only saves transcripts via STT callback
            voiceCollector.onLog = { msg -> panLog(msg) }

            // Start muted — STT only starts when user unmutes
            if (micEnabled.value) {
                sttEngine.startListening { text, isFinal ->
                    if (text.isNotBlank() && isFinal) {
                        voiceCollector.onTranscript(text)
                        onSpeech(text)
                    }
                }
                panLog("STT started (mic enabled)")
            } else {
                // micEnabled starts false, but the ENGINE's own enabled flag
                // defaults to true - so from boot the two disagreed, and since
                // TOGGLE_MIC computed !sttEngine.enabled the first press of the
                // mute button 'turned off' something that had never started.
                // Pressing unmute muted it. Say what is actually true instead.
                sttEngine.enabled = false
                isMuted = true
                panLog("STT NOT started (muted on startup)")
                // Load the speech model now, so the first unmute is listening at once.
                (sttEngine as? dev.pan.app.stt.SherpaStreamingStt)?.warmUp()
            }
        } else {
            // Not the manifest's default types: those include microphone, and on Android 14+ that
            // throws without the mic permission, so a fresh install crashed on its first start
            // before it could ask (OnePlus Pad, Android 15, Nov 15). CONNECTED_DEVICE is allowed by
            // CHANGE_NETWORK_STATE, a normal permission. If Android still refuses (a start from the
            // background), wait for the app to be opened instead of crashing.
            try {
                ServiceCompat.startForeground(this, Constants.NOTIFICATION_ID,
                    buildNotification(listening = false, connected = false),
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
                panLog("No mic permission — running without audio")
            } catch (e: Exception) {
                Log.w(TAG, "cannot start in the foreground yet: ${e.message}")
                stopSelf()
                return
            }
        }

        // Start sensor collection (GPS, compass, accelerometer, etc.)
        sensorContext.start()
        panLog("Sensors started")

        acquireWakeLock()
        logShipper.start()

        // Bring remote access back up by itself.
        //
        // WHY HERE AND NOT IN BootReceiver: a BroadcastReceiver gets roughly ten
        // seconds, while PanVpn.connect() polls for up to thirty, so doing it in
        // the receiver would be killed part way. This service is started BY that
        // receiver on boot and is long lived, so it is the right owner.
        //
        // WHAT WAS BROKEN: BootReceiver only ever started this service, nothing
        // ever started the VPN, and connectTailscale() runs solely from
        // MainScreen's LaunchedEffect. So after a reboot the phone came back
        // with voice working but silently OFF the tailnet until the app was
        // opened by hand.
        //
        // prepareVpn() asked for Android's VPN consent until 0.4.98, which only an
        // Activity can show; it is always null now (no Android VPN, see PanVpnService).
        // autoConnect() itself is a no-op unless the user previously had remote
        // access connected.
        // Logged on every branch on purpose. The bug this replaces was invisible
        // precisely because nothing said the VPN had not been started.
        serviceScope.launch {
            try {
                if (dev.pan.app.vpn.PanVpn.prepareVpn(this@PanForegroundService) == null) {
                    val wanted = getSharedPreferences("pan_vpn", MODE_PRIVATE)
                        .getBoolean("enabled", false)
                    panLog("VPN auto-connect: consent ok, previously enabled=$wanted")

                    // Fetch the tailnet auth key BEFORE connecting.
                    //
                    // WHAT WAS BROKEN: only SettingsViewModel.enableRemoteAccess()
                    // ever called /tailscale/auto-auth, so this path always handed
                    // tsnet an empty key. tsnet then fell back to interactive
                    // browser login, never finished registering, and so never wrote
                    // its node identity to files/tailscale/ - which meant there was
                    // nothing to reuse and the login was demanded again every time.
                    //
                    // Only needed once per install: after a successful registration
                    // tsnet reuses its own state and the key is irrelevant. The hub
                    // must be reachable for this, which on a fresh device means the
                    // home LAN. That is inherent, not a bug: you cannot reach a
                    // tailnet-only hub before you are on the tailnet.
                    val vpnPrefs = getSharedPreferences("pan_vpn", MODE_PRIVATE)
                    if (vpnPrefs.getString("auth_key", "").isNullOrBlank()) {
                        try {
                            val r = serverClient.api.getTailscaleAuthKey(mapOf("action" to "get_key"))
                            val k = r.body()?.get("auth_key") as? String
                            if (r.isSuccessful && !k.isNullOrBlank()) {
                                dev.pan.app.vpn.PanVpn.setAuthKey(this@PanForegroundService, k)
                                panLog("VPN auto-connect: got auth key from hub (len=${k.length})")
                            } else {
                                panLog("VPN auto-connect: no auth key from hub (HTTP ${r.code()})")
                            }
                        } catch (e: Exception) {
                            panLog("VPN auto-connect: auth key fetch failed: ${e.message}")
                        }
                    }

                    dev.pan.app.vpn.PanVpn.autoConnect(this@PanForegroundService)
                    panLog("VPN auto-connect: returned")
                } else {
                    panLog("VPN auto-connect skipped: consent not granted yet")
                }
            } catch (e: Exception) {
                panLog("VPN auto-connect failed: ${e.message}")
            }
        }

        // PAN Link: when this phone is paired with the hub, bring the link up. It needs no
        // VPN permission, and its packets for the hub's Tailscale address wait for the
        // app's Tailscale above to come up. Requests prefer it once it has a handshake
        // (RemoteAccessManager.getTailscaleBaseUrl).
        serviceScope.launch(Dispatchers.IO) {
            val port = linkManager.startIfPaired()
            panLog(if (port > 0) "PAN Link up on local port $port" else "PAN Link: this phone is not paired")
        }

        // Camera pendant over BLE. Frames are STORED, not analysed: analyse=false
        // keeps the hub at ~0.1s per frame instead of seconds, which is what makes
        // a five second cadence affordable at all. The expensive path is the
        // deliberate "look at this" request, not the ambient stream.
        pendantBle.onFrame = { jpeg, w, h ->
            serviceScope.launch {
                try {
                    val b64 = android.util.Base64.encodeToString(jpeg, android.util.Base64.NO_WRAP)
                    val resp = serverClient.api.uploadPhoto(
                        dev.pan.app.network.dto.PhotoUpload(
                            jpeg_base64 = b64,
                            timestamp = System.currentTimeMillis(),
                            source = "pendant",
                            analyze = false,
                        )
                    )
                    if (!resp.isSuccessful) panLog("Pendant frame upload HTTP ${resp.code()}")
                } catch (e: Exception) {
                    // Never let an upload failure kill the BLE link; the pendant
                    // keeps streaming and the next frame gets another go.
                    panLog("Pendant frame upload failed: ${e.message}")
                }
            }
        }
        serviceScope.launch {
            try {
                if (pendantBle.isSupported()) {
                    panLog("Pendant BLE: starting scan for PAN-CAM")
                    pendantBle.start()
                } else {
                    panLog("Pendant BLE: no bluetooth adapter, skipping")
                }
            } catch (e: Exception) {
                panLog("Pendant BLE start failed: ${e.message}")
            }
        }

        serviceScope.launch { syncManager.start() }
        serviceScope.launch { loadHistory() }
        serviceScope.launch {
            // At start the link can still be coming up, and one try then fails ("PAN hub not
            // reachable"), which left the phone unregistered for the whole run. Try until it works.
            var wait = 2_000L
            while (isActive && !serverClient.registerDevice(
                    deviceId = getPanDeviceId(),
                    deviceName = android.os.Build.MODEL
                )) {
                delay(wait)
                wait = (wait * 2).coerceAtMost(60_000L)
            }
        }

        // Notification updater
        serviceScope.launch {
            serverClient.isConnected.collect { connected ->
                lastConnected = connected
                notificationManager?.notify(
                    Constants.NOTIFICATION_ID,
                    buildNotification(listening = sttEngine.enabled, connected = connected)
                )
            }
        }

        // Permission prompt polling — check every 5 seconds, show Android notification
        startPermissionPolling()
        // Intuition glance — keep the ongoing notification showing PAN's live read (30s)
        startIntuitionPolling()
        // Slack bridge — poll for inbound Slack messages, raise native reply notifications (5s)
        startSlackPolling()
    }

    private var lastPermId: Long = 0
    // High-water mark of the last Slack notify id we've already surfaced — the
    // server drains its queue on GET, but this guards against re-delivery on retry.
    @Volatile private var lastSlackId: Long = 0
    // One talk across his devices (talk/TalkSync.kt, board 1269): what the others said comes with the notes.
    private val talkSync by lazy { dev.pan.app.talk.TalkSync(dataRepository) { panLog(it) } }

    // Live intuition shown in the ongoing notification (lock-screen glance).
    @Volatile private var lastConnected: Boolean = false
    @Volatile private var intuitionSummary: String? = null
    @Volatile private var intuitionFull: String? = null

    private fun startPermissionPolling() {
        serviceScope.launch {
            while (isActive) {
                delay(5000)
                try {
                    if (!serverClient.ownersDevice()) continue   // approvals are the owner's
                    val response = serverClient.api.getPermissions()
                    val perms = response.body()?.permissions ?: continue
                    if (perms.isEmpty()) continue
                    val latest = perms.last()
                    if (latest.id == lastPermId) continue
                    lastPermId = latest.id
                    showPermissionNotification(latest)
                } catch (_: Exception) {}
            }
        }
    }

    // Polls PAN's live situational read and folds it into the ongoing notification,
    // so you can glance at your lock screen (no unlock) and see what PAN senses.
    private fun startIntuitionPolling() {
        serviceScope.launch {
            while (isActive) {
                try {
                    // Intuition is the owner's: a person's device does not ask for it.
                    val now = if (serverClient.ownersDevice()) serverClient.api.getIntuitionCurrent().body()?.snapshot?.now else null
                    if (now != null) {
                        fun clean(s: String?) = s?.trim()?.takeIf { it.isNotEmpty() }
                        intuitionSummary = listOfNotNull(clean(now.activity), clean(now.focus))
                            .joinToString(", ").ifEmpty { null }
                        val lines = mutableListOf<String>()
                        clean(now.mood)?.let { m -> lines.add("Mood: $m") }
                        now.social?.filter { it.isNotBlank() }?.takeIf { it.isNotEmpty() }?.let { lines.add("With: " + it.joinToString(", ")) }
                        intuitionFull = lines.joinToString("\n").ifEmpty { null }
                        notificationManager?.notify(
                            Constants.NOTIFICATION_ID,
                            buildNotification(listening = sttEngine.enabled, connected = lastConnected)
                        )
                    }
                } catch (_: Exception) {}
                delay(30000)
            }
        }
    }

    private fun showPermissionNotification(perm: dev.pan.app.network.dto.PermissionPrompt) {
        // Claude Code's prompts are for building ΠAN: Developer options only (owner, Nov 26).
        if (!dev.pan.app.ui.settings.DevOptions.on(this)) return
        // Create a high-priority notification channel for permissions
        val permChannelId = "pan_permissions"
        val permChannel = NotificationChannel(
            permChannelId, "PAN Permissions",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Claude Code permission prompts"
            enableVibration(true)
        }
        notificationManager?.createNotificationChannel(permChannel)

        // Allow action (sends "1" via SendInput)
        val allowIntent = Intent(this, PanForegroundService::class.java).apply {
            action = "PERMISSION_RESPOND"
            putExtra("response", "1")
            putExtra("perm_id", perm.id)
        }
        val allowPending = PendingIntent.getService(
            this, 100, allowIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        // Deny action (sends "3" via SendInput)
        val denyIntent = Intent(this, PanForegroundService::class.java).apply {
            action = "PERMISSION_RESPOND"
            putExtra("response", "3")
            putExtra("perm_id", perm.id)
        }
        val denyPending = PendingIntent.getService(
            this, 101, denyIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notification = NotificationCompat.Builder(this, permChannelId)
            .setContentTitle("ΠAN: Claude is asking")
            .setContentText(perm.prompt)
            .setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .addAction(0, "Allow", allowPending)
            .addAction(0, "Deny", denyPending)
            .build()

        notificationManager?.notify(999, notification)
    }

    /**
     * A car's own screen hands its voice to the phone in the car (the owner, Dec 4: "make it come
     * from the phone"), when the hub says so (service/src/car-seat.js): it is too slow to build
     * ΠAN's voice and one of his phones is in the car with its mic on. The screen turns its mic off
     * and says why on screen; when the phone leaves or is muted it turns its mic back on. Only a mic
     * this turned off is turned back on: a mute by hand stays.
     */
    private fun carSeat(yieldNow: Boolean, why: String?, speaker: String?) {
        // 'split' (the default): this screen keeps its mic, the phone says the lines (panSpeak).
        if (speaker != carSpeakerPhone) {
            carSpeakerPhone = speaker
            if (speaker != null) {
                panLog("Car: this screen listens, the phone speaks (${why ?: "this screen is slow to speak"})")
                mainHandler.post { android.widget.Toast.makeText(this, "ΠAN speaks from your phone: this screen is too slow to speak", android.widget.Toast.LENGTH_LONG).show() }
            } else panLog("Car: no phone speaks for this screen, it speaks itself")
        }
        if (yieldNow && micEnabled.value && !micClosedByPhone) {
            micClosedByPhone = true
            panLog("Car: the phone talks instead (${why ?: "this screen is slow to speak"})")
            startService(Intent(this, PanForegroundService::class.java).setAction("TOGGLE_MIC").putExtra("on", false).putExtra("by_phone", true))
            mainHandler.post {
                android.widget.Toast.makeText(this, "ΠAN is on your phone: this screen is too slow to speak", android.widget.Toast.LENGTH_LONG).show()
            }
        } else if (!yieldNow && micClosedByPhone) {
            micClosedByPhone = false
            panLog("Car: the phone is gone or muted, this screen talks again")
            startService(Intent(this, PanForegroundService::class.java).setAction("TOGGLE_MIC").putExtra("on", true).putExtra("by_phone", true))
        }
    }

    /**
     * A car screen too slow to build its voice plays the lines the phone on its USB cable builds
     * (car-seat.js, TetherVoice, board 1225). [from] null: the screen builds its own lines again.
     */
    @Volatile private var carCableFrom: String? = null
    private fun carCable(from: String?, key: String?, why: String?) {
        val use = from?.takeIf { !key.isNullOrEmpty() }
        if (use == carCableFrom) return
        carCableFrom = use
        if (use != null && key != null) {
            tts.piper.remoteBuilder = { text, lang, sid -> dev.pan.app.tts.TetherVoice.fetch(use, key, text, lang, sid) { panLog(it) } }
            panLog("Car: the phone on the cable builds the lines, this screen plays them (${why ?: use})")
        } else {
            tts.piper.remoteBuilder = null
            panLog("Car: no phone on the cable, this screen builds its own lines")
        }
    }

    // ── Slack bridge ─────────────────────────────────────────────────────────
    // The phone has no open push channel (DevicePushClient is unused) — every
    // server->phone signal today is POLLED (permissions, intuition). Slack
    // follows the same model: drain a per-device queue on the hub and raise a
    // native RemoteInput reply notification for each new message. The reply box
    // supports voice dictation natively — reply by typing OR speaking.
    private fun startSlackPolling() {
        try { dev.pan.app.audio.Ringing.watch(getSystemService(AUDIO_SERVICE) as AudioManager) { panLog(it) } }
        catch (e: Exception) { panLog("Ringing: cannot watch: ${e.message}") }
        serviceScope.launch {
            // In a call with someone on this ΠAN the hub answers fast = true, and the next ask is a
            // second away, not five: the other person's words are waiting to be read out.
            var fast = false
            while (isActive) {
                // A timer or alarm that starts or stops ringing here is told to the hub at once.
                val ringSeen = dev.pan.app.audio.Ringing.changes
                // Right after a reply, every second for a while: its screen report may be on the way (board 1230).
                val pollNow = android.os.SystemClock.elapsedRealtime()
                val waitUntil = pollNow + (if (fast) 1000L else dev.pan.app.network.ReportWatch.pollMs(pollNow, SLACK_POLL_INTERVAL_MS))
                while (android.os.SystemClock.elapsedRealtime() < waitUntil && dev.pan.app.audio.Ringing.changes == ringSeen) delay(250)
                try {
                    val ringingNow = dev.pan.app.audio.Ringing.now
                    // A phone sharing its network with a car screen (USB cable or its hotspot) builds its lines there (TetherVoice, board 1225).
                    val cable = if (isCarScreen) null else withContext(Dispatchers.IO) { dev.pan.app.tts.TetherVoice.keepServing(tts.piper, this@PanForegroundService) { panLog(it) } }
                    val resp = serverClient.api.getSlackPending(getPanDeviceId(),
                        ringing = if (ringingNow) "1" else null, name = if (ringingNow) android.os.Build.MODEL else null,
                        car = if (isCarScreen) null else accessoryHub.car.value,
                        listening = if (micEnabled.value) "1" else "0",
                        unit = if (isCarScreen) "1" else null,
                        speechRatio = if (isCarScreen) dev.pan.app.tts.VoiceTiming.stats(this@PanForegroundService).ratio.takeIf { it > 0 } else null,
                        seatName = android.os.Build.MODEL,
                        tether = cable,
                        talkSince = talkSync.cursor)
                    // His other devices' turns, into Home and into the history sent with the next turn.
                    resp.body()?.talk?.let { t -> runCatching { talkSync.take(t) { role, text -> mainHandler.post { addToHistory(role, text) } } } }
                    if (isCarScreen) {
                        carSeat(resp.body()?.yieldToPhone == true, resp.body()?.yieldWhy, resp.body()?.carSpeaker)
                        carCable(resp.body()?.voiceFrom, resp.body()?.voiceKey, resp.body()?.yieldWhy)
                    } else resp.body()?.buildKey?.let { dev.pan.app.tts.TetherVoice.key = it }
                    if (!isCarScreen) (resp.body()?.speaksForCar == true).let { now ->
                        if (now != speaksForCar) { speaksForCar = now; panLog(if (now) "Car: this phone says the car's lines; the car's mic listens" else "Car: this phone listens for itself again") }
                    }
                    if (resp.body()?.stopRinging == true) dev.pan.app.audio.Ringing.stop(this@PanForegroundService) { panLog(it) }
                    callPollFailedAt = 0L
                    val nowFast = resp.body()?.fast == true
                    // A call opened or closed for this person, maybe from another of their devices:
                    // the app's call strip and People tab look again.
                    if (nowFast != fast) dev.pan.app.ui.people.PeopleSignal.bump()
                    fast = nowFast
                    // The hub says this device carries a call someone else has joined: the voice
                    // itself goes both ways from now, until the hub says it is over.
                    val nowVoice = resp.body()?.voice == true
                    if (nowVoice != dev.pan.app.audio.CallAudio.active) {
                        val am = getSystemService(AUDIO_SERVICE) as AudioManager
                        if (nowVoice) {
                            dev.pan.app.audio.CallAudio.start(serviceScope, serverClient, am) { panLog(it) }
                            // The call's sound comes from the mic, and the app starts muted.
                            if (dev.pan.app.audio.CallRules.opensMic(micEnabled.value)) {
                                micOpenedByCall = true
                                panLog("Call voice: the mic was off, turned on for the call")
                                startService(Intent(this@PanForegroundService, PanForegroundService::class.java).setAction("TOGGLE_MIC").putExtra("on", true).putExtra("by_call", true))
                            }
                        } else {
                            dev.pan.app.audio.CallAudio.stop(am, pan_is_speaking = tts.isSpeaking)
                            if (dev.pan.app.audio.CallRules.closesMic(micOpenedByCall, micEnabled.value)) {
                                panLog("Call voice: the mic goes back off, as it was before the call")
                                startService(Intent(this@PanForegroundService, PanForegroundService::class.java).setAction("TOGGLE_MIC").putExtra("on", false).putExtra("by_call", true))
                            }
                            micOpenedByCall = false
                        }
                    }
                    val notes = resp.body()?.notifications ?: continue
                    for (note in notes) {
                        if (note.id <= lastSlackId) continue
                        lastSlackId = note.id   // shared high-water across ALL types
                        // Branch on type: slack (or anything carrying a channelId)
                        // keeps the existing RemoteInput reply notification; every
                        // other type renders as a plain alert (no reply box).
                        if (note.type == "slack" || note.channelId != null) {
                            showSlackNotification(note)
                        } else if (note.type == "report") {
                            // A turn's full details for the screen (hub screen-report.js, board 1230):
                            // a card under ΠAN's line, never read out and never a notification.
                            val md = note.body?.trim().orEmpty()
                            val turn = note.data?.get("turn") as? String
                            dev.pan.app.network.ReportWatch.seen()
                            if (md.isNotEmpty()) serviceScope.launch { runCatching { dataRepository.addReport(md, turn) } }
                        } else if (note.type == "show") {
                            // A file from one of his computers (hub computer_show, board 1297): fetched
                            // from the hub now, then shown under ΠAN's line. Never a notification.
                            val path = note.data?.get("path") as? String
                            val name = (note.data?.get("name") as? String)?.ifBlank { null } ?: note.body ?: "file"
                            val mime = note.data?.get("mime") as? String ?: "application/octet-stream"
                            val turn = note.data?.get("turn") as? String
                            if (path != null && path.startsWith("/api/v1/shown/")) serviceScope.launch {
                                runCatching {
                                    val dir = java.io.File(cacheDir, dev.pan.app.ui.home.ShownFiles.DIR).apply { mkdirs() }
                                    val dest = java.io.File(dir, dev.pan.app.ui.home.ShownFiles.keptName(path, name))
                                    if (serverClient.hubDownload(path, dest)) dataRepository.addShown(name, dest.path, mime, turn)
                                    else panLog("Show: the file from the hub did not download")
                                }
                            }
                        } else if (note.type == "car_say") {
                            // A line of the car screen's, said here through the car's speakers (car-seat.js).
                            val say = note.body?.trim().orEmpty()
                            if (say.isNotEmpty()) mainHandler.post { panSpeak(say, forCar = true) }
                        } else if (note.type == "speak") {
                            // A Claude thread answered after the voice turn
                            // closed (thread relay). Say it, and leave it on
                            // screen in case it was missed or muted.
                            val say = note.body?.trim().orEmpty()
                            // ΠAN's own words, said here outside a turn (a thread's answer, a late answer,
                            // its own note): on Home as its line and in the talk, like any reply, said or
                            // not (muted). In the car on Dec 7 a thread's answer about the relay was said,
                            // was not in the chat, and the next turn's model denied it (board 1313).
                            // A person's message or a call (data.kind) is the People tab's.
                            if (say.isNotEmpty() && note.data?.get("kind") == null) {
                                serviceScope.launch { runCatching { dataRepository.addPanResponse(say) } }
                                mainHandler.post { addToHistory("PAN", say) }
                                persistHistoryTurn("assistant", say)
                            }
                            // Someone on this ΠAN is calling: it rings, and can be answered right there.
                            if (callNote(note) == "ring") {
                                if (say.isNotEmpty()) mainHandler.post { panSpeak(say) }
                                showCallNotification(note)
                            } else {
                                // Said in turn, once he is free (board 1329, SayWhenFree); its buzz
                                // after it is said (board 1253, BuzzHold). Muted, it only shows.
                                queueOwnLine(note, say)
                            }
                        } else {
                            // Everything else is shown and not read out: a meeting, or a message
                            // from someone here when this person chose "show only". A line of a
                            // call whose voice this person is hearing (live) is not even that: it
                            // only appears in the conversation.
                            if (note.data?.get("live") != true) showAlertNotification(note)
                        }
                        // The call was answered, ended, declined or given up: stop ringing.
                        callNote(note)?.let { if (it != "ring") notificationManager?.cancel(CALL_NOTIF_ID) }
                        // A message or a call from someone on this ΠAN: the People tab shows it at once.
                        val kind = note.data?.get("kind")
                        if (kind == "message" || kind == "talk") dev.pan.app.ui.people.PeopleSignal.bump()
                    }
                } catch (_: Exception) {
                    // The hub cannot be reached. In a call that used to go on for ever in silence:
                    // call sound mode, the mic open, and nobody told. After a quarter of a minute
                    // the call's sound stops here and the person hears why. If the hub comes back
                    // and the call is still open there, the next answer turns the sound on again.
                    if (dev.pan.app.audio.CallAudio.active) {
                        val now = android.os.SystemClock.elapsedRealtime()
                        if (callPollFailedAt == 0L) callPollFailedAt = now
                        if (dev.pan.app.audio.CallRules.dropsCall(now - callPollFailedAt)) {
                            callPollFailedAt = 0L
                            panLog("Call voice: the hub has not answered for ${dev.pan.app.audio.CallRules.DROP_AFTER_MS / 1000} s, the call's sound stops here")
                            dev.pan.app.audio.CallAudio.stop(getSystemService(AUDIO_SERVICE) as AudioManager, pan_is_speaking = tts.isSpeaking)
                            if (dev.pan.app.audio.CallRules.closesMic(micOpenedByCall, micEnabled.value)) {
                                startService(Intent(this@PanForegroundService, PanForegroundService::class.java).setAction("TOGGLE_MIC").putExtra("on", false).putExtra("by_call", true))
                            }
                            micOpenedByCall = false
                            dev.pan.app.ui.people.PeopleSignal.bump()
                            mainHandler.post { panSpeak("The call lost its connection.") }
                        }
                    }
                }
            }
        }
    }

    private fun ensureSlackChannel() {
        val channel = NotificationChannel(
            SLACK_CHANNEL_ID, "Slack",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Slack messages that come through ΠAN. Reply by voice or text"
            enableVibration(true)
        }
        notificationManager?.createNotificationChannel(channel)
    }

    // Stable per-message notification id so the reply handler can update the
    // exact same notification (Sending… -> Sent/Failed). Namespaced away from
    // the ongoing (1) / permission (999) ids.
    private fun slackNotifId(id: Long): Int = SLACK_NOTIF_BASE + (id % 100000).toInt()

    private fun showSlackNotification(note: dev.pan.app.network.dto.SlackNotify) {
        // The owner's own Slack bridge: Developer options only (owner, Nov 26).
        if (!dev.pan.app.ui.settings.DevOptions.on(this)) return
        ensureSlackChannel()
        val notifId = slackNotifId(note.id)

        // Title = "#channel · sender" when we know the channel, else just sender.
        val sender = note.sender?.takeIf { it.isNotBlank() } ?: "Slack"
        val title = note.channel?.takeIf { it.isNotBlank() }?.let { "$it · $sender" } ?: sender
        val bodyText = note.text ?: ""

        // RemoteInput reply box — voice dictation works out of the box.
        val remoteInput = RemoteInput.Builder(SLACK_REPLY_KEY)
            .setLabel("Reply to Slack")
            .build()

        // MUST be MUTABLE — the system fills in the typed/spoken text on the intent.
        val replyIntent = Intent(this, PanForegroundService::class.java).apply {
            action = "SLACK_REPLY"
            putExtra("channelId", note.channelId)
            putExtra("notif_id", notifId)
            putExtra("channel_title", title)
        }
        val replyPending = PendingIntent.getService(
            this, notifId, replyIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
        )

        val replyAction = NotificationCompat.Action.Builder(
            android.R.drawable.ic_menu_send, "Reply", replyPending
        ).addRemoteInput(remoteInput)
            .setAllowGeneratedReplies(true)
            .build()

        val notification = NotificationCompat.Builder(this, SLACK_CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(bodyText)
            .setStyle(NotificationCompat.BigTextStyle().bigText(bodyText))
            .setSmallIcon(android.R.drawable.ic_dialog_email)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setAutoCancel(true)
            .addAction(replyAction)
            .build()

        notificationManager?.notify(notifId, notification)
        panLog("Slack notify #${note.id} from $sender -> notification $notifId")
    }

    // Re-post the notification after a reply attempt to reflect Sending/Sent/Failed.
    private fun updateSlackStatus(notifId: Int, title: String, status: String, ongoing: Boolean) {
        val notification = NotificationCompat.Builder(this, SLACK_CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(status)
            .setSmallIcon(android.R.drawable.ic_dialog_email)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setOngoing(ongoing)
            .setAutoCancel(!ongoing)
            .build()
        notificationManager?.notify(notifId, notification)
    }

    // ── Generic alerts (meeting reminders, etc.) ─────────────────────────────
    // Same poll queue as Slack, but a PLAIN notification: title + body, no reply
    // box. Tapping opens the app (same launch pattern as the ongoing notif).
    // Retires ntfy — meeting/other pushes now ride the existing device queue.
    private fun ensureAlertChannel() {
        val channel = NotificationChannel(
            ALERT_CHANNEL_ID, "ΠAN alerts",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Reminders and other things ΠAN tells you"
            enableVibration(true)
        }
        notificationManager?.createNotificationChannel(channel)
    }

    // Distinct id namespace from Slack so the two never collide.
    private fun alertNotifId(id: Long): Int = ALERT_NOTIF_BASE + (id % 100000).toInt()

    /** What a note about a call is (the hub's data.call): ring, on, ended, declined, gone. null: not a call note. */
    private fun callNote(note: dev.pan.app.network.dto.SlackNotify): String? =
        if (note.data?.get("kind") == "talk") note.data["call"] as? String else null

    /**
     * Someone on this ΠAN is calling (the owner, 2026-11-18: answer without finding the People tab,
     * and ring or vibrate the way the phone is set). Two channels: when ΠAN is muted it cannot say
     * who is calling, so the phone rings; when ΠAN is listening it says it, and the phone only
     * vibrates. Either way the phone's own ringer setting (sound, vibrate, silent) decides the rest.
     */
    private fun showCallNotification(note: dev.pan.app.network.dto.SlackNotify) {
        val from = (note.data?.get("from_user") as? Number)?.toInt() ?: 0
        val name = note.title?.takeIf { it.isNotBlank() } ?: "Someone"
        // A call with a whole group (the hub's group-calls.js): which group, and its name.
        val room = (note.data?.get("room") as? String).orEmpty()
        val roomName = (note.data?.get("room_name") as? String).orEmpty()
        val ringing = isMuted
        val channelId = if (ringing) CALL_CHANNEL_ID else CALL_QUIET_CHANNEL_ID
        val channel = NotificationChannel(channelId, if (ringing) "Calls" else "Calls (ΠAN says who)", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Someone on your ΠAN wants to talk"
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 600, 400, 600, 400, 600)
            if (ringing) setSound(android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_RINGTONE),
                android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
            else setSound(null, null)
        }
        notificationManager?.createNotificationChannel(channel)
        fun act(action: String, code: Int) = PendingIntent.getService(this, code,
            Intent(this, PanForegroundService::class.java).setAction(action).putExtra("from", from).putExtra("room", room),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val open = PendingIntent.getActivity(this, CALL_NOTIF_ID,
            Intent(this, MainActivity::class.java).apply { flags = Intent.FLAG_ACTIVITY_SINGLE_TOP },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val notification = NotificationCompat.Builder(this, channelId)
            .setContentTitle(if (room.isNotEmpty()) "$name is calling ${roomName.ifBlank { "a group" }}" else "$name wants to talk")
            .setContentText("Answer, then just talk. Or say \"ΠAN, answer\".")
            .setSmallIcon(android.R.drawable.sym_call_incoming)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setAutoCancel(true)
            .setTimeoutAfter(60_000)
            .setContentIntent(open)
            .addAction(0, "Not now", act("CALL_DECLINE", CALL_NOTIF_ID + 1))
            .addAction(0, "Answer", act("CALL_ANSWER", CALL_NOTIF_ID + 2))
            .build()
        notificationManager?.notify(CALL_NOTIF_ID, notification)
        panLog("Call from user $from ('$name') -> notification, ${if (ringing) "ringing" else "vibrating, PAN says it"}")
    }

    /** A spoken note's notification, posted once ΠAN has finished speaking (BuzzHold, board 1253). */
    // ΠAN's own lines (a thread's answer, a late answer, a failure), said one at a time, in order,
    // only when he is free: he always has priority while he talks (the owner Dec 7, board 1329).
    private val ownLines = kotlinx.coroutines.channels.Channel<Pair<dev.pan.app.network.dto.SlackNotify, String>>(
        kotlinx.coroutines.channels.Channel.UNLIMITED)
    private var ownLinesJob: Job? = null

    private fun queueOwnLine(note: dev.pan.app.network.dto.SlackNotify, say: String) {
        if (ownLinesJob?.isActive != true) ownLinesJob = serviceScope.launch { for ((n, s) in ownLines) sayOwnLine(n, s) }
        ownLines.trySend(note to say)
    }

    private suspend fun sayOwnLine(note: dev.pan.app.network.dto.SlackNotify, say: String) {
        if (say.isEmpty() || isMuted) { mainHandler.post { showAlertNotification(note) }; return }
        val start = android.os.SystemClock.elapsedRealtime()
        var hisLast = 0L
        var panLast = 0L
        var waited = false
        while (true) {
            val now = android.os.SystemClock.elapsedRealtime()
            val talking = heIsTalking()
            if (talking) hisLast = now
            val speaking = tts.isSpeaking
            if (speaking) panLast = now
            if (!dev.pan.app.audio.SayWhenFree.waits(talking, now - hisLast, sttEngine.queryPending, speaking, now - panLast)) break
            if (dev.pan.app.audio.SayWhenFree.givesUp(now - start)) {
                panLog("Own line #${note.id}: no free moment in 10 min, shown and not said")
                mainHandler.post { showAlertNotification(note) }
                return
            }
            waited = true
            delay(dev.pan.app.audio.SayWhenFree.STEP_MS)
        }
        if (waited) panLog("Own line #${note.id}: waited ${android.os.SystemClock.elapsedRealtime() - start} ms for him to be free")
        withContext(Dispatchers.Main) { panSpeak(say) }
        // Its notification after its last word, and the next line only after that.
        val said = android.os.SystemClock.elapsedRealtime()
        while (!tts.isSpeaking && android.os.SystemClock.elapsedRealtime() - said < 3_000L) delay(100)
        while (tts.isSpeaking && android.os.SystemClock.elapsedRealtime() - said < dev.pan.app.audio.BuzzHold.MAX_HOLD_MS) delay(200)
        delay(dev.pan.app.audio.BuzzHold.SETTLE_MS)
        mainHandler.post { showAlertNotification(note) }
    }

    // The last few of ΠAN's own lines, newest first, for its one notification (board 1329).
    private val ownNoteLines = ArrayDeque<String>()

    private fun showAlertNotification(note: dev.pan.app.network.dto.SlackNotify) {
        ensureAlertChannel()
        // A thread's answer replaces that thread's last one: it was said out loud already, the
        // notification is only there in case it was missed.
        // All of ΠAN's own lines share one notification that updates, newest on top, not a stack
        // (the owner Dec 7, board 1329).
        val own = note.type == "speak"
        val notifId = if (own) THREAD_NOTIF_BASE else alertNotifId(note.id)

        val noteTitle = note.title?.takeIf { it.isNotBlank() }
        val title = if (own) "ΠAN" else noteTitle
            ?: note.type?.replaceFirstChar { it.uppercase() }
            ?: "ΠAN"
        val body = if (!own) note.body ?: "" else {
            val line = note.body?.trim().orEmpty()
            val tagged = if (noteTitle != null && noteTitle != "ΠAN") "$noteTitle: $line" else line
            ownNoteLines.remove(tagged)
            ownNoteLines.addFirst(tagged)
            while (ownNoteLines.size > 5) ownNoteLines.removeLast()
            ownNoteLines.joinToString("\n\n")
        }

        // Tap → open the app (reuse the ongoing-notification launch pattern).
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val openPending = PendingIntent.getActivity(
            this, notifId, openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notification = NotificationCompat.Builder(this, ALERT_CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(if (own) ownNoteLines.firstOrNull() ?: body else body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(openPending)
            .build()

        notificationManager?.notify(notifId, notification)
        panLog("Alert notify #${note.id} type=${note.type} '$title' -> notification $notifId")
    }

    // Stop STT before speaking, restart after TTS finishes (or barge-in)
    // Drop a reply that was waiting for the room to go quiet. Called whenever
    // the premise stops holding: he spoke again, or he muted PAN.
    private fun cancelHold(why: String) {
        val r = pendingHold ?: return
        pendingHold = null
        mainHandler.removeCallbacks(r)
        panLog("Held reply dropped ($why)")
    }

    /**
     * The hub says whether he has PAN interpreting, after every reply. The phone hears, translates
     * and speaks on its own if it has the models for the language; if not, turns keep going to the
     * hub. Either way turns end sooner (SttEngine.interpreting).
     */
    // The media volume from before interpreting, while it is raised. Media is wherever music left
    // it, maybe zero, and the other person has to hear this.
    private var mediaBefore = -1

    private fun interpreterVolume(on: Boolean) {
        val audioManager = getSystemService(AUDIO_SERVICE) as AudioManager
        val stream = AudioManager.STREAM_MUSIC
        if (on && mediaBefore < 0) {
            // Four fifths, not the top: from 20 to 25 of 25 on the Pixel the vowels gain under 1 dB
            // and the S sounds 7, and that is the crackle the owner heard (2026-11-06).
            val wanted = audioManager.getStreamMaxVolume(stream) * 4 / 5
            val now = audioManager.getStreamVolume(stream)
            if (now < wanted) {
                mediaBefore = now
                audioManager.setStreamVolume(stream, wanted, 0)
            }
        } else if (!on && mediaBefore >= 0) {
            audioManager.setStreamVolume(stream, mediaBefore, 0)
            mediaBefore = -1
        }
    }

    /**
     * A talk with a phone nearby began (their language) or ended (null), board 1202: the interpreter
     * loads this phone's owner's language with English (PeerPlan.loopLanguage) and the lines go to
     * the other phone instead of being said here.
     */
    private fun peerTalk(theirs: String?) {
        if (theirs == null) {
            interpreter.theirs = null
            interpreter.mine = dev.pan.app.interpret.PeerPlan.ENGLISH
            if (sttEngine.interpreting) setInterpreter(null)
            panLog("Talk with a phone nearby ended")
            return
        }
        val mine = dev.pan.app.interpret.PeerPrefs.language(this)
        serviceScope.launch(Dispatchers.Default) {
            val lang = dev.pan.app.interpret.PeerPlan.loopLanguage(mine, theirs, interpreter.installed())
            withContext(Dispatchers.Main) {
                if (lang == null) {
                    panLog("Talk with a phone nearby: no translator on this phone for $mine")
                    dev.pan.app.interpret.NearbyPeers.stop("This phone has no translator for your language yet.")
                    return@withContext
                }
                interpreter.mine = mine
                interpreter.theirs = theirs
                setInterpreter(lang)
                panLog("Talk with a phone nearby: $mine with $theirs, interpreter $lang")
            }
        }
    }

    private fun setInterpreter(lang: String?) {
        sttEngine.interpreting = lang != null
        dev.pan.app.stt.LiveWords.interpreting.value = lang
        interpreterVolume(lang != null)
        // Translating stopped some other way (the hub heard "stop translating"): the talk nearby ends too.
        if (lang == null && dev.pan.app.interpret.NearbyPeers.state.value is dev.pan.app.interpret.NearbyPeers.State.Talking)
            dev.pan.app.interpret.NearbyPeers.stop("Translating stopped.")
        if (lang == null) {
            sttEngine.ear = null
            interpreter.end()
            tts.interpreting = false
            return
        }
        if (lang != "?") mainHandler.post { tts.prepareLanguage(lang) }
        serviceScope.launch(Dispatchers.Default) {
            if (interpreter.begin(lang)) {
                sttEngine.ear = interpreter
                tts.warmVoice()
                panLog("Interpreting $lang on the phone")
            } else {
                sttEngine.ear = null
                panLog("Interpreting $lang through the hub: no models on the phone")
            }
        }
    }

    /** A line the phone translated by itself. What a hub reply does, without the hub. */
    private fun speakInterpreted(line: dev.pan.app.interpret.InterpreterLoop.Line) {
        if (isMuted) return
        // Anything still on its way from the hub is overtaken, like any new turn.
        val mySeq = replySeq.incrementAndGet()
        cancelInFlight()
        pendingTurn = null
        voiceFrom = line.stoppedAt
        phoneTurn = true
        tts.interpreting = true
        tts.lineVoice = line.voice
        tts.lineLang = line.out
        // With a PAN on the far side the mic hears them finishing, which is not him still talking:
        // waiting for that held every reply back 0.85 s (2026-11-06).
        if (dev.pan.app.interpret.PeerLink.on) panSpeak(line.say) else speakReply(mySeq, line.say)
        lastQueryText.value = line.heard
        lastResponseText.value = line.say
        addToHistory("User", line.heard)
        addToHistory("PAN", line.say)
        persistHistoryTurn("user", line.heard)
        persistHistoryTurn("assistant", line.say)
        // From the moment he stopped talking to the line being ready to say, like a hub reply's wait.
        val waited = (System.currentTimeMillis() - line.stoppedAt).takeIf { line.stoppedAt > 0 && it in 1..60_000 }
        val detail = runCatching {
            org.json.JSONObject().apply {
                waited?.let { put("first_ms", it) }
                put("interp", "phone")
                intuitionSummary?.let { put("read", it) }
            }.toString()
        }.getOrNull()
        serviceScope.launch {
            attachReading(dataRepository.addUserMessage(line.heard), line.heard, null)
            attachReading(dataRepository.addPanResponse(line.say, ms = waited, detail = detail), line.say, detail)
        }
    }

    /**
     * A stored line in Japanese gets its reading afterwards: the line in Latin letters and each
     * word with what it means, so he can sound it out and learn it. The hub works it out; the line
     * is already on screen and spoken, so nothing waits on this.
     */
    private fun attachReading(id: Long, text: String, detail: String?) {
        if (id <= 0 || text.none { it in '\u3041'..'\u30FF' }) return   // no kana: not Japanese
        serviceScope.launch(Dispatchers.IO) {
            // One try was not enough on the road: in a talk held while driving through poor coverage
            // most lines came back without their reading (2026-11-18). Three tries, further apart,
            // and a line in the shipped log when all three fail.
            var r: org.json.JSONObject? = null
            for (waitMs in longArrayOf(0L, 3_000L, 10_000L)) {
                if (waitMs > 0) kotlinx.coroutines.delay(waitMs)
                r = serverClient.reading(text, "ja")
                if (r != null) break
            }
            if (r == null) { panLog("Reading not added to line $id (${text.length} characters): the hub did not answer in three tries"); return@launch }
            // What the line holds now, not when it was stored: his line's turn id may have come meanwhile.
            val now = runCatching { dataRepository.lineDetail(id) }.getOrNull() ?: detail
            val d = runCatching { org.json.JSONObject(now ?: "{}") }.getOrElse { org.json.JSONObject() }
            d.put("romaji", r.optString("romaji"))
            val words = org.json.JSONArray()
            r.optJSONArray("words")?.let { all ->
                for (i in 0 until all.length()) {
                    val w = all.optJSONObject(i) ?: continue
                    if (w.optString("pos") == "punct") continue
                    words.put(org.json.JSONObject().apply {
                        put("s", w.optString("surface")); put("r", w.optString("romaji"))
                        w.optString("meaning").takeIf { it.isNotBlank() }?.let { put("m", it) }
                        w.optString("base").takeIf { it.isNotBlank() }?.let { put("b", it) }
                        w.optString("form").takeIf { it.isNotBlank() }?.let { put("f", it) }
                    })
                }
            }
            d.put("words", words)
            dataRepository.setLineDetail(id, d.toString())
        }
    }

    // When he stopped talking on the turn being answered, for the card's stop to voice time.
    @Volatile private var voiceFrom = 0L
    // The turn being answered was answered by the phone itself (an instant line, a line interpreted
    // here): its wait goes into the phone card's average (PhoneSpeed) when the voice starts.
    @Volatile private var phoneTurn = false

    private fun stoppedOr(fallback: Long): Long {
        val at = sttEngine.lastStopAt()
        return if (at > 0L && fallback - at < 30_000L) at else fallback
    }

    // The stored reply line of each recent turn, so the pauses while speaking can be added to what a
    // tap on it shows (phone, hub, model, speaking: the owner, Nov 28). Pauses that come before the
    // line is stored wait here by turn.
    private val lineForTurn = java.util.Collections.synchronizedMap(object : LinkedHashMap<String, Pair<Long, String>>() {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Pair<Long, String>>?) = size > 20
    })
    private val pauseForTurn = java.util.Collections.synchronizedMap(object : LinkedHashMap<String, Pair<Long, Long>>() {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Pair<Long, Long>>?) = size > 20
    })

    /** Adds the speaking pauses (total, longest) to a stored reply line's detail. */
    private fun putPause(turn: String, total: Long, longest: Long) {
        val line = lineForTurn[turn]
        if (line == null) { pauseForTurn[turn] = total to longest; return }
        val d = runCatching { org.json.JSONObject(line.second) }.getOrElse { org.json.JSONObject() }
        d.put("speak_pause_ms", total); d.put("speak_pause_max_ms", longest)
        lineForTurn[turn] = line.first to d.toString()
        serviceScope.launch(Dispatchers.IO) { runCatching { dataRepository.setLineDetail(line.first, d.toString()) } }
    }

    /** A reply line was stored: remember it for its pauses, and send the phone's part of the turn. */
    private fun replyStored(turn: String?, id: Long, detail: String?, phone: org.json.JSONObject) {
        if (turn.isNullOrBlank()) return
        if (id > 0 && detail != null) {
            lineForTurn[turn] = id to detail
            pauseForTurn.remove(turn)?.let { (total, longest) -> putPause(turn, total, longest) }
        }
        if (TestAudio.active) return
        val body = org.json.JSONObject().apply { put("turn", turn); put("phone", phone) }
        serviceScope.launch { runCatching { serverClient.hubJson("POST", "/api/v1/voice/speech-timing", body) } }
    }

    // The pieces ΠAN's own voice said since it last went quiet, and the turn they answer (task 1107).
    private val speechPieces = java.util.Collections.synchronizedList(mutableListOf<dev.pan.app.tts.PiperTtsEngine.Piece>())
    @Volatile private var speechTurn: String? = null

    /**
     * When the voice has gone quiet: send how the reply sounded to the hub, beside the turn
     * (POST /api/v1/voice/speech-timing). Until the turn's id has come (the hub's done event can
     * land after a first sentence was already said) the pieces wait; a new turn starting
     * ([newTurn]) drops pieces that never got one (an alert, a note read out). Nothing said is
     * sent: times, lengths and letter counts only.
     */
    private fun shipSpeechTimes(newTurn: Boolean = false) {
        val turn = speechTurn
        if (turn == null && !newTurn) {
            synchronized(speechPieces) { while (speechPieces.size > 40) speechPieces.removeAt(0) }
            return
        }
        val pieces = synchronized(speechPieces) { speechPieces.toList().also { speechPieces.clear() } }
        speechTurn = null
        if (turn == null) return
        val rows = dev.pan.app.tts.SpeechTimes.rows(pieces)
        if (rows.isEmpty() || TestAudio.active) return
        val gaps = dev.pan.app.tts.SpeechTimes.gaps(rows)
        if (gaps.isNotEmpty()) panLog("Spoke ${rows.size} pieces, gaps ${gaps.joinToString(",")} ms")
        putPause(turn, gaps.sumOf { it.toLong().coerceAtLeast(0L) }, gaps.maxOfOrNull { it.toLong() }?.coerceAtLeast(0L) ?: 0L)
        val body = org.json.JSONObject().apply {
            put("turn", turn)
            put("build_ratio", dev.pan.app.tts.VoiceTiming.stats(applicationContext).ratio)
            put("lines", org.json.JSONArray().apply {
                rows.forEach { r ->
                    put(org.json.JSONObject().apply {
                        put("queued", r.queued); put("built_from", r.builtFrom); put("built", r.built)
                        put("play", r.play); put("end", r.end); put("audio", r.audio); put("chars", r.chars)
                        if (r.cut) put("cut", true)
                    })
                }
            })
        }
        serviceScope.launch { runCatching { serverClient.hubJson("POST", "/api/v1/voice/speech-timing", body) } }
    }

    private fun panSpeak(text: String, forCar: Boolean = false) {
        // The last gate before anything is spoken, and the only one that can
        // work. Cancelling the query does not un-post the mainHandler.post{} calls
        // its chunk callbacks already queued, so muting mid-answer still let a
        // sentence through 5ms after 'query cancelled'. Everything that speaks
        // comes through here, so this is where muted has to mean silent.
        // A car screen's line (car-seat.js) is the car's voice played through this phone: it is said
        // even with this phone's mic muted, the way the car would have said it.
        if (isMuted && !forCar) {
            panLog("Suppressed while muted: ${text.take(40)}")
            return
        }
        // Listen only: nothing is said, except the few seconds after the mode changed (its "Okay").
        if (dev.pan.app.audio.ListenMode.mode.value == dev.pan.app.audio.ListenMode.Mode.LISTEN &&
            System.currentTimeMillis() > modeAckUntil) {
            panLog("Suppressed in Listen only: ${text.take(40)}")
            return
        }
        VoiceEvents.emit("speak", "text" to text)
        sttEngine.registerTtsOutput(text)
        // A car screen too slow to speak: the phone in the car says the line (car-seat.js 'split'),
        // and this screen keeps listening. When the hub does not take it, the screen says it itself.
        carSpeakerPhone?.let { _ ->
            if (isCarScreen) {
                serverClient.postCarSay(getPanDeviceId(), text) { ok ->
                    if (!ok) mainHandler.post { panLog("Car: the phone could not take a line, saying it here"); tts.speak(text) }
                }
                return
            }
        }
        // A turn-based recogniser has to be stopped here or it transcribes PAN
        // and fights it for audio focus. A continuous one is built to stay open
        // through TTS - that is what lets an interruption arrive as words rather
        // than as a noise spike - so stopping it would throw away the whole
        // reason for having it.
        if (!sttEngine.listensThroughTts) sttEngine.stopListening()
        tts.speak(text)
        // Barge-in monitor starts on speaking=true (audio actually playing), not here.
        // Piper has a synthesis delay so calibration must happen during live playback.
    }

    // Log every command to the server so it's always visible for debugging
    private fun logToServer(text: String, intent: String, result: String, handledBy: String) {
        if (TestAudio.active) return
        if (::logShipper.isInitialized) {
            logShipper.info("command", "[$handledBy|$intent] $text -> $result")
        }
    }

    // The query currently in flight to the hub, so a NEW utterance can cancel
    // it. Without this each fragment started its own request: a single
    // explanation produced eleven turns, nine spoken answers, and two streams
    // racing inside the same second. An answer to something he has already
    // moved past is worse than no answer. (Task #460.)
    @Volatile private var inFlightQuery: kotlinx.coroutines.Job? = null
    // Its HTTP call. Cancelling the coroutine alone did not close the connection: the hub
    // kept generating the dropped reply on its CPU while his next turn waited behind it.
    // Closing the call is what tells the hub (res 'close' aborts the model).
    @Volatile private var inFlightCall: okhttp3.Call? = null
    @Volatile private var lastNoReplySpokenAt = 0L
    private val NO_REPLY_REPEAT_MS = 60_000L

    // The turn sent last, until PAN starts answering it. Words that follow within
    // CARRY_ON_MS are the rest of it (onSpeech). Main thread only.
    // key: the turn_key it went to the hub under, so a line joined to it can name it (board 1309).
    private class PendingTurn(val text: String, val audio: ShortArray?, val at: Long, val seq: Int, val key: String = "")
    private var pendingTurn: PendingTurn? = null
    // The turn the hub read as the opening of a line (reason fragment_wait, board 1310): open for the rest.
    @Volatile private var fragmentWaitSeq = -1
    private val CARRY_ON_MS = 5000L
    // While the answer to the last turn is still on its way, or has arrived and is waiting for him to
    // stop talking, his next words belong to that turn for this long. Without it a remark made 8 s
    // after a question threw the question away: the answer was waiting for him to finish, the remark
    // went out as a new turn and PAN answered only the remark (owner, 2026-11-17).
    private val CARRY_ON_OPEN_MS = 20_000L
    // 60 s of 16 kHz audio (30 s until Dec 6, when long car lines lost their sound); past that
    // the hub hears the phone's words instead. About 1.3 MB sent with the turn at most.
    private val CARRY_AUDIO_MAX = 60 * 16000
    // The turn the hub just called "not for ΠAN" (ambient). A long one stays open for what he says
    // next (TurnRules.keepsOpenAfterRoomVerdict), so a problem laid out over pauses reaches the hub
    // whole, with its question.
    @Volatile private var roomVerdictSeq = -1

    private fun cancelInFlight() {
        inFlightQuery?.cancel()
        inFlightCall?.cancel()
        inFlightCall = null
        cancelTentative()
    }

    // The turn now waiting for its reply had words (the phone's ear wrote some). A clip with no
    // words that comes in meanwhile is sent tentatively (audio/TurnRules.kt) instead of cancelling it.
    @Volatile private var inFlightHasWords = false
    // A tentative turn: its job and HTTP call, kept apart from inFlightQuery/inFlightCall so the
    // waiting turn is not touched until the hub shows this one was real words for ΠAN.
    @Volatile private var tentativeJob: kotlinx.coroutines.Job? = null
    @Volatile private var tentativeCall: okhttp3.Call? = null
    // Seqs for tentative turns are negative, so speakReply drops their sentences until promoted.
    private val tentativeSeq = java.util.concurrent.atomic.AtomicInteger(0)

    private fun cancelTentative() {
        tentativeJob?.cancel()
        tentativeCall?.cancel()
        tentativeJob = null
        tentativeCall = null
    }

    // A reply the hub was not sure enough to speak straight away. It sits here
    // for hold_ms and is cancelled the moment he says anything else, which is
    // the whole point: if he was mid-sentence with somebody else, he carries on
    // and this never fires. If the room goes quiet, he was talking to us.
    private var pendingHold: Runnable? = null

    private fun onSpeech(heard: String) {
        // The car's own mic listens while this phone says its lines (car-seat.js 'split'): the same
        // words heard here too would be answered twice.
        // A line he typed or tapped is his own, never ΠAN's echo (board 1363: Dec 10 in the car his Allow
        // was dropped by the cooldown below, because the tts.stop() before it lands as "ΠAN stopped").
        val typed = heard == typedLine
        if (typed) typedLine = null
        if (speaksForCar && !isCarScreen && !typed) { VoiceEvents.emit("drop", "reason" to "car_listens", "text" to heard); return }
        // Both can grow below, when this turn carries on from the last one (CARRY_ON_MS).
        var text = heard
        var lower = text.lowercase().trim()

        // Dedup — ignore identical text within 3 seconds
        val now = System.currentTimeMillis()
        VoiceEvents.emit("on_speech", "text" to text)
        if (lower == lastProcessedText && now - lastProcessedTime < DEDUP_WINDOW_MS) {
            panLog("Dedup skipped: $lower")
            VoiceEvents.emit("drop", "reason" to "dedup", "text" to text)
            return
        }
        lastProcessedText = lower
        lastProcessedTime = now

        panLog("Heard: $text")
        lastAction.value = text
        // Taken here, keyed by this exact text, so it rides with THIS turn's query.
        var turnAudio = sttEngine.takeTurnAudio(text)
        // The same sound as it already went up while he talked (network/TurnStream.kt): the turn
        // names it and does not send it again. turnAudio stays the fallback.
        var turnStream = sttEngine.takeTurnStream(text)
        // He stopped mid-sentence and the wait for the rest ran out. Read before a carry_on
        // merge: what matters is how the LAST piece ended.
        val unfinished = sttEngine.turnUnfinished(text)

        // Cooldown after TTS: ignore echo/residual audio for TTS_COOLDOWN_MS after PAN stops
        // talking. Not a turn heard entirely before PAN started (turnHeardBeforePan): that one
        // was only decided once PAN stopped, so it always landed in here and was lost.
        if (EchoGate.dropsAfterSpeech(typed, { sttEngine.turnHeardBeforePan(text) }, System.currentTimeMillis() - lastTtsDoneTime, TTS_COOLDOWN_MS)) {
            panLog("Cooldown (ignoring post-TTS echo): ${lower.take(30)}")
            VoiceEvents.emit("drop", "reason" to "cooldown", "text" to text)
            return
        }

        // Stop talking — only exact short phrases while TTS is active
        if (EchoGate.checksWhileSpeaking(typed, tts.isSpeaking)) {
            if (STOP_WORDS.containsMatchIn(lower)) {
                replySeq.incrementAndGet()
                cancelInFlight()
                tts.stop()
                panLog("TTS stopped by user: $lower")
                VoiceEvents.emit("user_stop", "text" to text)
                return
            }
            // TTS is still talking and user said something else — ignore it (probably echo)
            VoiceEvents.emit("drop", "reason" to "tts_speaking", "text" to text)
            return
        }

        // Mute / unmute check — before any other processing
        if (MUTE_CMD.matches(lower)) {
            panLog("PAN muted by voice command")
            VoiceEvents.emit("drop", "reason" to "mute_command", "text" to text)
            muteNow()
            feedbackSounds.onMuted()
            serviceScope.launch { dataRepository.addUserMessage(text) }
            serviceScope.launch { dataRepository.addPanResponse("[PAN muted]") }
            return
        }
        if (UNMUTE_CMD.matches(lower)) {
            panLog("PAN unmuted by voice command")
            VoiceEvents.emit("drop", "reason" to "unmute_command", "text" to text)
            // If the service came up from boot it holds CONNECTED_DEVICE, not
            // MICROPHONE. Claim the mic type before recording, or Android kills
            // the recording (or the service) for using the mic without it.
            ensureMicForeground()
            isMuted = false
            sttEngine.enabled = true
            micEnabled.value = true
            notificationManager?.notify(Constants.NOTIFICATION_ID, buildNotification(listening = true, connected = serverClient.isConnected.value))
            sttEngine.startListening { t, f -> if (t.isNotBlank() && f) onSpeech(t) }
            feedbackSounds.onWakeWord()
            serviceScope.launch { dataRepository.addUserMessage(text) }
            serviceScope.launch { dataRepository.addPanResponse("[PAN unmuted]") }
            return
        }

        // The listening modes (audio/ListenMode.kt): a whole line that is a mode command, or in
        // Listen only one of the person's own release words, is done here. Anything else goes to
        // the hub with the mode, and the hub decides (a release word with a question after it too).
        run {
            // Don't remember ends by itself after an hour (ListenMode.FORGET_LIMIT_MS).
            if (dev.pan.app.audio.ListenMode.forgetRanOut()) {
                panLog("Don't remember ran its hour: back to Normal")
                setListenMode(dev.pan.app.audio.ListenMode.Mode.NORMAL)
                mainHandler.post { panSpeak("An hour is up, so I'm remembering again.") }
            }
            val asked = dev.pan.app.audio.ListenMode.commandIn(lower)
                ?: if (dev.pan.app.audio.ListenMode.isOwnRelease(lower)) dev.pan.app.audio.ListenMode.Mode.NORMAL else null
            if (asked != null && asked != dev.pan.app.audio.ListenMode.mode.value) {
                val from = dev.pan.app.audio.ListenMode.mode.value
                panLog("Listening mode by voice: ${from.wire} -> ${asked.wire}")
                VoiceEvents.emit("drop", "reason" to "mode_command", "mode" to asked.wire)
                val ack = dev.pan.app.audio.ListenMode.ack(asked, from)
                setListenMode(asked)
                // The command line itself is kept unless it is said inside Don't remember.
                if (from != dev.pan.app.audio.ListenMode.Mode.FORGET) {
                    serviceScope.launch { dataRepository.addUserMessage(text) }
                    serviceScope.launch { dataRepository.addPanResponse(ack) }
                }
                mainHandler.post { panSpeak(ack) }
                return
            }
        }

        // He carried on. The pause before these words was long enough to commit the last
        // ones, but PAN had not started answering them, so it is one turn said with a breath
        // in it: "can you explain ... in simple words ... how a fridge keeps things cold" went
        // to the hub as three turns (voicebench, 2026-11-02). The words and the audio go
        // together, and the reply to the first part is cancelled below as superseded.
        val prev = pendingTurn
        // This turn's name at the hub, and the earlier turn it carries when it joins one (board 1309).
        val turnKey = java.util.UUID.randomUUID().toString()
        var joinsTurn: String? = null
        // His own words of this piece, before any join: what goes to the /audio record (board 1309:
        // a joined line was recorded there with the earlier piece in it a second time).
        val ownPiece = text
        val setupOpen = prev != null && ((prev.seq == roomVerdictSeq &&
            dev.pan.app.audio.TurnRules.keepsOpenAfterRoomVerdict(prev.text, now - prev.at)) ||
            dev.pan.app.audio.TurnRules.keepsOpenForMore(prev.seq == fragmentWaitSeq, now - prev.at))
        val unanswered = prev != null && now - prev.at < CARRY_ON_OPEN_MS &&
            (inFlightQuery?.isActive == true || replyWaiting.isNotEmpty() || setupOpen)
        if (setupOpen) panLog("Joining to the line before, which ΠAN stayed out of: it was a setup")
        val wouldJoin = prev != null && prev.seq == replySeq.get() && (now - prev.at < CARRY_ON_MS || unanswered)
        // A clip the ear wrote no words for, while a question with words waits for its reply: not
        // joined, nothing cancelled, sent tentatively (audio/TurnRules.kt). In the car road noise
        // cancelled a question the hub had heard (Nov 24), and a 2 s no-words clip cancelled "send
        // the logs to the ΠAN thread" (Nov 25).
        val questionWaiting = inFlightHasWords && (inFlightQuery?.isActive == true || replyWaiting.isNotEmpty())
        val turnAction = dev.pan.app.audio.TurnRules.decide(
            unheard = text == dev.pan.app.stt.UNHEARD,
            questionWaiting = questionWaiting,
            wouldJoin = prev != null && dev.pan.app.audio.CallRules.joinsLineBefore(wouldJoin, dev.pan.app.audio.CallAudio.active),
            scrap = dev.pan.app.audio.TurnRules.isScrap(text),
        )
        val tentative = turnAction == dev.pan.app.audio.TurnRules.Action.TENTATIVE
        if (tentative) {
            panLog(if (text == dev.pan.app.stt.UNHEARD) "Tentative: no words while a question waits, it is not cancelled" else "Tentative: a scrap while a question waits, it is not cancelled")
            VoiceEvents.emit("tentative", "text" to text)
        }
        if (prev != null && turnAction == dev.pan.app.audio.TurnRules.Action.JOIN) {
            text = dev.pan.app.audio.TurnRules.joinedText(prev.text, text, dev.pan.app.stt.UNHEARD)
            lower = text.lowercase().trim()
            // The hub answered (or is answering) the first piece on its own; that answer was never
            // spoken. Named here, the hub drops it instead of hearing the same words twice.
            joinsTurn = prev.key.ifBlank { null }
            val a = turnAudio
            turnAudio = if (prev.audio != null && a != null && prev.audio.size + a.size <= CARRY_AUDIO_MAX) prev.audio + a else null
            // Two lines joined: their sound goes up together with the turn, as before.
            turnStream?.let { dev.pan.app.network.TurnStream.drop(it) }
            turnStream = null
            // Its line is the last one: nothing was said back to it.
            if (conversationHistory.lastOrNull()?.first == "User") conversationHistory.removeAt(conversationHistory.size - 1)
            VoiceEvents.emit("carry_on", "text" to text, "audio" to (turnAudio != null))
            // On Home the first piece is not a line of its own any more: the joined line replaces it.
            val firstPiece = prev.text
            serviceScope.launch { runCatching { dataRepository.dropUserLine(firstPiece) } }
        }
        // A tentative clip leaves the waiting question as it is, so more of it can still join.
        if (!tentative) pendingTurn = null

        // The card shows the last exchange PAN answered: question, reply and timings are
        // written together when the reply lands (streaming branch), so they always match.
        // They used to be cleared here, on every line heard: with a TV or other people in
        // the room the reply he had just been told vanished seconds later, and "You asked"
        // showed the phone's rough transcript, not what the hub heard (owner, 2026-11-03).

        // Always save transcript and user message for conversation screen
        // A turn the ear wrote no words for (UNHEARD) is kept once the hub has heard it (onHeard).
        val unheard = text == dev.pan.app.stt.UNHEARD
        if (!unheard) persistHistoryTurn("user", text)
        serviceScope.launch {
            attachReading(dataRepository.addUserMessage(text), text, null)
            // Only this piece's own words: a joined line's first piece is on record already.
            if (!unheard && ownPiece != dev.pan.app.stt.UNHEARD) dataRepository.queueAudioUpload(
                AudioUpload(
                    transcript = ownPiece,
                    timestamp = System.currentTimeMillis(),
                    duration_ms = 0,
                    source = "phone_mic"
                )
            )
        }

        // "That didn't work" — report failure to resistance system
        if (DIDNT_WORK.matches(lower)) {
            val feedback = resistanceClient.reportLastFailed("play_music")
            mainHandler.post { panSpeak(feedback) }
            addToHistory("User", text)
            addToHistory("PAN", feedback)
            return
        }

        // Strip "hey pan/pam/ben" prefix so local command matching works
        val stripped = lower
            .replace(Regex("^(?:hey |hi |ok |okay )?" + (if (dev.pan.app.util.PanName.name.isEmpty()) "(?:pan|pam|ben|pen)" else dev.pan.app.util.PanName.namePattern()) + "[,.]?\\s*"), "")
            .replace(Regex("^(?:can you |could you |please )?"), "")
            .trim()

        val lowerStripped = stripped.lowercase()

        // Google/Microsoft app queries → try local Android APIs first, fall back to terminal MCP
        // But NOT "open gmail" / "open calendar" — those are just app launches, handled by LLM classifier
        val isOpenCommand = lowerStripped.startsWith("open ") || lowerStripped.startsWith("launch ") || lowerStripped.startsWith("go to ")
        val isCalendarAsk = !isOpenCommand && CALENDAR_ASK.containsMatchIn(lowerStripped)
        val isGoogleQuery = isCalendarAsk || (!isOpenCommand && EMAIL_ASK.containsMatchIn(lowerStripped))
        if (isGoogleQuery) {
            // Try reading calendar directly from Android CalendarProvider (instant, no network)
            if (isCalendarAsk) {
                try {
                    val calResult = readPhoneCalendar()
                    if (calResult != null) {
                        panLog("Calendar → local Android provider")
                        mainHandler.post { panSpeak(calResult) }
                        addToHistory("User", text)
                        addToHistory("PAN", calResult)
                        logToServer(text, "calendar", calResult, "phone_calendar")
                        return
                    }
                } catch (e: Exception) {
                    panLog("Local calendar read failed: ${e.message}")
                }
            }
            panLog("Google/Calendar query → terminal (MCP)")
            serviceScope.launch {
                try {
                    val sent = serverClient.sendTerminalCommand(stripped)
                    if (sent) {
                        mainHandler.post { panSpeak("Let me check.") }
                        // Wait for Claude's response — poll manually since Retrofit timeout may be too short
                        var answer: String? = null
                        val startWait = System.currentTimeMillis()
                        while (System.currentTimeMillis() - startWait < 45000) { // 45 second max
                            delay(2000) // check every 2 seconds
                            try {
                                // Get the most recent Stop event from the server
                                val sinceTime = java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", java.util.Locale.US).apply {
                                    timeZone = java.util.TimeZone.getDefault()
                                }.format(java.util.Date(startWait - 5000)) // 5 seconds before we started
                                val resp = serverClient.api.waitTerminalResponse(sinceTime, 2000)
                                val body = resp.body()
                                if (body?.ok == true && !body.response.isNullOrBlank()) {
                                    answer = body.response
                                    break
                                }
                            } catch (_: Exception) {}
                        }
                        if (!answer.isNullOrBlank()) {
                            panLog("Terminal MCP response: ${answer!!.take(100)}")
                            mainHandler.post { panSpeak(answer!!) }
                            addToHistory("User", text)
                            addToHistory("PAN", answer!!)
                        } else {
                            panLog("Terminal MCP response timeout")
                            mainHandler.post { panSpeak("I checked but didn't get a response in time. Check the terminal.") }
                        }
                    } else {
                        // Fallback to server if terminal isn't available
                        val response = serverClient.askPanWithContext(stripped, "calendar", getHistoryContext())
                        if (response != null) {
                            mainHandler.post { panSpeak(response.response_text) }
                        } else {
                            mainHandler.post { panSpeak("I couldn't access your calendar right now.") }
                        }
                        addToHistory("User", text)
                    }
                } catch (e: Exception) {
                    mainHandler.post { panSpeak("Calendar lookup failed.") }
                }
            }
            return
        }

        // "Where am I" used to be caught here by its words and sent down the old one-shot route with
        // the GPS pasted into the text. That route could not read the hub model's plain answer, so in
        // the car it said "PAN is having trouble thinking" three times (2026-11-17). It goes the
        // normal way now: every turn already carries the sensors, and the hub knows where he is.

        // Hardware-only instant commands (no LLM needed, zero latency)
        val instantResponse = handleInstantHardware(stripped)
        if (instantResponse != null) {
            if (instantResponse == "CAMERA_ASYNC") {
                logToServer(text, "camera", "taking photo", "phone_camera")
                return
            }
            panLog("Instant: $instantResponse")
            logToServer(text, "instant", instantResponse, "phone_instant")
            feedbackSounds.onCommandSent()
            voiceFrom = stoppedOr(System.currentTimeMillis())
            phoneTurn = true
            mainHandler.post { panSpeak(instantResponse) }
            addToHistory("User", text)
            addToHistory("PAN", instantResponse)
            serviceScope.launch { dataRepository.addPanResponse(instantResponse) }
            return
        }

        // The lines BEFORE this one. The hub adds the heard line to the prompt itself,
        // so taking history after adding it showed him saying it twice, unlike the
        // training data.
        val historyContext = getHistoryContext()
        // A tentative clip goes into the history only if it is promoted (it was real words).
        if (!tentative) addToHistory("User", text)

        // He said something new, so whatever the hub is still composing is about
        // the previous thing. Drop it rather than speaking it over him.
        // Not for a tentative clip: the waiting turn is dropped only if the hub answers the clip.
        var mySeq: Int
        if (tentative) {
            cancelTentative()   // an older tentative clip is overtaken by this one
            mySeq = -tentativeSeq.incrementAndGet()
        } else {
            inFlightQuery?.let {
                if (it.isActive) {
                    panLog("Superseded — cancelling in-flight query")
                    cancelInFlight()
                }
            }
            cancelTentative()
            mySeq = replySeq.incrementAndGet()
            pendingTurn = PendingTurn(text, turnAudio, now, mySeq, turnKey)
            inFlightHasWords = text != dev.pan.app.stt.UNHEARD
        }
        // Promoted: the hub streamed a real reply to the tentative clip. The waiting turn is
        // dropped now and this one takes its place (TurnRules.promotes).
        var promoted = !tentative
        val promote: (String, kotlinx.coroutines.Job?) -> Unit = { heard, self ->
            if (!promoted) {
                promoted = true
                panLog("Tentative clip was real: superseding the waiting question")
                VoiceEvents.emit("tentative_promoted", "text" to text)
                inFlightQuery?.cancel()
                inFlightCall?.cancel()
                inFlightCall = tentativeCall
                inFlightQuery = self
                tentativeCall = null
                tentativeJob = null
                inFlightHasWords = true
                mySeq = replySeq.incrementAndGet()
                mainHandler.post {
                    pendingTurn = null
                    addToHistory("User", heard)
                    cancelHold("tentative clip promoted")
                }
            }
        }

        val turnJob = serviceScope.launch {
            val selfJob = coroutineContext[kotlinx.coroutines.Job]
            try {

            // Skip llama.cpp classifier — was adding 9s overhead
            // Return dummy "unknown" so everything falls through to GeminiBrain/server
            val localIntent = dev.pan.app.ai.LocalLlm.IntentResult(intent = "unknown", query = stripped, service = null, local = false, elapsedMs = 0)

            // Override: force recall if user mentions conversations/history/remember
            // Every phrase here must be unambiguously ABOUT A PAST CONVERSATION.
            //
            // The list used to include "look up what", "search for what", "find in
            // the", "talk about", "say about" and "said about". Those are search
            // and conversation phrasings, not memory ones, so "look up what the
            // weather is tomorrow" was force-routed into a search of his own chat
            // history. Anything that merely expresses wanting information belongs
            // to the classifier, not to this override.
            //
            // Dropping a keyword is safe: without a match the local intent stays
            // as classified (often "unknown") and the turn goes to the server,
            // which routes it properly. A wrong match here cannot be recovered.
            val recallKeywords = listOf("what did we talk", "what did i say",
                "do you remember", "remember when", "find what i said",
                "what we said about", "were we talking about",
                "were we saying about", "what were we saying", "what were we talking",
                "we talked about", "we discussed", "we were discussing", "did i mention",
                "did we mention", "did we discuss", "what did we say",
                "our conversation", "previous conversation", "earlier conversation")
            // Match on WORD BOUNDARIES, not raw substrings.
            //
            // WHAT WAS BROKEN: plain contains() meant "conversation" matched
            // "conversational", so "let's see how conversational you are, tell me
            // about the future" was force-routed to recall and PAN searched the
            // user's own history for "the future". Any keyword that is a prefix of
            // a longer everyday word had the same failure mode.
            // About the conversation he is in right now ("what did I say the dog is
            // called")? Then the history this turn carries has the answer, and the
            // normal path reads it. Recall searches long-term memory WITHOUT that
            // history and answered "nothing saved" two turns after he said it.
            val longTermKeywords = listOf("do you remember", "remember when",
                "previous conversation", "earlier conversation")
            fun said(kws: List<String>) = kws.any { kw ->
                Regex("\\b" + Regex.escape(kw) + "\\b").containsMatchIn(stripped)
            }
            val forceRecall = said(recallKeywords) && (historyContext.isBlank() || said(longTermKeywords))
            val effectiveIntent = if (forceRecall && localIntent.intent != "recall") {
                panLog("Override: ${localIntent.intent} → recall (keyword match)")
                localIntent.copy(intent = "recall", local = true)
            } else localIntent

            if (effectiveIntent.local && effectiveIntent.intent != "unknown") {
                val elapsed = effectiveIntent.elapsedMs
                panLog("Local LLM (${elapsed}ms): ${effectiveIntent.intent} | ${effectiveIntent.query}")
                logToServer(text, "local_llm_${effectiveIntent.intent}", effectiveIntent.query, "local_llm")

                when (effectiveIntent.intent) {
                    "play_music" -> {
                        val result = resistanceClient.tryPlayMusic(
                            this@PanForegroundService,
                            effectiveIntent.query,
                            effectiveIntent.service
                        )
                        val msg = result.message ?: result.error ?: "Could not play."
                        addToHistory("PAN", "$msg (${elapsed}ms local)")
                        dataRepository.addPanResponse(msg)
                        feedbackSounds.onCommandSent()
                        mainHandler.post { panSpeak(msg) }
                        return@launch
                    }
                    "ambient" -> {
                        panLog("Local LLM: ambient (ignored)")
                        return@launch
                    }
                    "query" -> {
                        val answerSource = kotlinx.coroutines.runBlocking {
                            dataRepository.getSetting("query_answer_source") ?: "cloud"
                        }
                        if (answerSource.equals("local", ignoreCase = true)) {
                            // Answer with local LLM (swaps to conversation model)
                            val answer = localLlm.chat(stripped, historyContext)
                            if (answer.isNotBlank()) {
                                addToHistory("PAN", "$answer (${elapsed}ms local)")
                                dataRepository.addPanResponse(answer)
                                mainHandler.post { panSpeak(answer) }
                                return@launch
                            }
                        }
                        // "cloud" or "auto" or blank local answer → fall through to server
                        panLog("Query → cloud (${elapsed}ms classify)")
                    }
                    "open_app" -> {
                        val appName = effectiveIntent.query
                        val launched = launchPhoneApp(appName)
                        val msg = if (launched) "Opening $appName." else "Couldn't find $appName."
                        addToHistory("PAN", "$msg (${elapsed}ms local)")
                        feedbackSounds.onCommandSent()
                        mainHandler.post { panSpeak(msg) }
                        return@launch
                    }
                    "navigate" -> {
                        val destination = effectiveIntent.query
                        try {
                            val navIntent = Intent(Intent.ACTION_VIEW).apply {
                                data = Uri.parse("google.navigation:q=${Uri.encode(destination)}")
                                setPackage("com.google.android.apps.maps")
                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            }
                            startActivity(navIntent)
                            val msg = "Navigating to $destination."
                            addToHistory("PAN", "$msg (${elapsed}ms local)")
                            feedbackSounds.onCommandSent()
                            mainHandler.post { panSpeak(msg) }
                        } catch (e: Exception) {
                            mainHandler.post { panSpeak("Couldn't open navigation.") }
                        }
                        return@launch
                    }
                    "search" -> {
                        val query = effectiveIntent.query
                        try {
                            val searchIntent = Intent(Intent.ACTION_VIEW).apply {
                                data = Uri.parse("https://www.google.com/search?q=${Uri.encode(query)}")
                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            }
                            startActivity(searchIntent)
                            val msg = "Searching for $query."
                            addToHistory("PAN", "$msg (${elapsed}ms local)")
                            feedbackSounds.onCommandSent()
                            mainHandler.post { panSpeak(msg) }
                        } catch (e: Exception) {
                            mainHandler.post { panSpeak("Couldn't open the search.") }
                        }
                        return@launch
                    }
                    "send_message" -> {
                        // Extract recipient from query if possible
                        val target = effectiveIntent.query
                        try {
                            val smsIntent = Intent(Intent.ACTION_SENDTO).apply {
                                data = Uri.parse("smsto:${Uri.encode(target)}")
                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            }
                            startActivity(smsIntent)
                            val msg = "Opening a message to $target."
                            addToHistory("PAN", "$msg (${elapsed}ms local)")
                            feedbackSounds.onCommandSent()
                            mainHandler.post { panSpeak(msg) }
                        } catch (e: Exception) {
                            mainHandler.post { panSpeak("Couldn't open messaging.") }
                        }
                        return@launch
                    }
                    "recall" -> {
                        // Server does FTS5 DB search + Cerebras, streamed so first sentence plays immediately
                        panLog("Recall → server (stream): '$stripped'")
                        sttEngine.queryPending = true
                        try {
                            val sentenceBuf = StringBuilder()
                            val fullBuf = StringBuilder()
                            val result = serverClient.recallStream(stripped) { chunk ->
                                sttEngine.queryPending = false // first chunk = TTS about to start
                                sentenceBuf.append(chunk)
                                fullBuf.append(chunk)
                                val lastPunct = sentenceBuf.indexOfLast { it in SENTENCE_ENDS }
                                if (lastPunct > 0) {
                                    val sentence = sentenceBuf.substring(0, lastPunct + 1).trim()
                                    sentenceBuf.delete(0, lastPunct + 1)
                                    speakReply(mySeq, sentence)
                                }
                            }
                            sttEngine.queryPending = false // clear on completion (no chunks case)
                            // Speak any trailing text that didn't end with punctuation
                            val tail = sentenceBuf.toString().trim()
                            if (tail.isNotEmpty()) speakReply(mySeq, tail)
                            val fullMsg = fullBuf.toString().ifEmpty { "Couldn't search conversations." }
                            addToHistory("PAN", fullMsg)
                            dataRepository.addPanResponse(fullMsg)
                        } catch (e: Exception) {
                            sttEngine.queryPending = false
                            panLog("Recall stream failed: ${e.message}")
                            mainHandler.post { panSpeak("Couldn't search conversations.") }
                        }
                        return@launch
                    }
                    "terminal" -> {
                        // Send to the active desktop terminal session
                        try {
                            val res = serverClient.sendTerminalCommand(stripped)
                            val msg = if (res) "Sent to terminal." else "No active terminal session."
                            addToHistory("PAN", "$msg (${elapsed}ms)")
                            feedbackSounds.onCommandSent()
                            mainHandler.post { panSpeak(msg) }
                        } catch (e: Exception) {
                            mainHandler.post { panSpeak("Couldn't reach the terminal.") }
                        }
                        return@launch
                    }
                    "system", "calendar", "camera" -> {
                        // These are already handled by handleLocally regex above
                        // If we got here, regex didn't catch it — fall through to server
                    }
                }
            }

            // All AI goes through server (Cerebras/Gemini) via Tailscale — streaming mode
            val startTime = System.currentTimeMillis()
            voiceFrom = stoppedOr(startTime)
            phoneTurn = false
            // He spoke again, so a held reply has been overtaken. This is the
            // cancel signal the hold is waiting on - no new mechanism needed,
            // a fresh utterance IS the evidence that the last one was not for us.
            if (!tentative) cancelHold("new utterance")
            sttEngine.queryPending = true
            if (!tentative) sttEngine.waitsForAnswer = false

            // PanThinkingCard surfaces — flip ON for the duration of this query.
            // Picked filler is shown in the UI. Not spoken.
            val filler = pickFiller()
            // A tentative clip shows nothing unless promoted: the card is the waiting question's.
            if (!tentative) {
                isThinking.value = true
                currentFiller.value = filler
            }
            var heardText = text    // the card's "You asked": the hub's words replace these in onHeard
            // The SPOKEN filler is gone. It was scheduled at 1500ms, which used to
            // be comfortably inside the wait - the prompt cut and local streaming
            // brought first-token down to 0.7-1.9s, so it started firing just as
            // the real answer landed. Worse, cancelling the coroutine does not stop
            // audio already handed to AudioTrack, so it played IN FULL: measured
            // `Playback done (1890ms, played 83359/83359 frames)` followed by
            // "Rome." - a 1.9s answer reaching the ear at nearly 4s. It also said
            // "let me look that up", which the prompt explicitly forbids PAN from
            // saying. currentFiller still drives the on-screen thinking card; only
            // the speech is removed.

            try {
                val sensorData = sensorContext.getContextEnvelope()
                val sensorJson = if (sensorData != null && sensorData.isNotEmpty()) {
                    org.json.JSONObject(sensorData).toString()
                } else null

                // Sentence buffer for streaming TTS — speak each sentence as it arrives
                val sentenceBuf = StringBuilder()
                // Every word of the reply that came in, so a reply cut short by his next line still
                // shows on Home and stays in the talk (board 1183: in the car on Dec 1 replies showed
                // and then vanished at his next question).
                val streamedAll = StringBuilder()
                var firstChunkTime = 0L
                var sentBytes = 0L
                var sentMs = 0L
                var spokeFirst = false

                VoiceEvents.emit("query", "text" to text, "history_lines" to conversationHistory.size,
                    "audio" to (turnAudio != null), "unfinished" to unfinished)
                // Upload, the hub's reply stream and the first sentence's synthesis all run
                // on this phone's cores; with the screen off they start unboosted.
                CpuBoost.burst(applicationContext)
                // The quick English voice is for an interpreting reply only; the hub says so
                // at the start of each one (onInterpreting).
                tts.interpreting = false
                val addressedNow = System.currentTimeMillis() < addressedUntil
                if (addressedNow) addressedUntil = 0L
                // How the last reply sounded goes now, before this turn's pieces start (task 1107).
                // Not for a tentative clip: the reply it may join is still being said, and its
                // pieces would be thrown away (board 1375).
                if (!tentative) shipSpeechTimes(newTurn = true)
                val response = serverClient.askPanStream(
                    text = text,
                    addressed = addressedNow,
                    musicPlaying = musicPlaying(),
                    otherAssistant = dev.pan.app.util.AssistantOpen.inFront(this@PanForegroundService),
                    listenMode = dev.pan.app.audio.ListenMode.mode.value.wire,
                    modeWords = dev.pan.app.audio.ListenMode.wordsJson(),
                    personality = dev.pan.app.util.Personality.forTurn(),
                    turnKey = turnKey,
                    joinsTurn = joinsTurn,
                    onListenMode = { wire ->
                        // A mode command the hub heard. Mute comes as the done's mute flag below.
                        dev.pan.app.audio.ListenMode.Mode.of(wire)?.let { m -> mainHandler.post { setListenMode(m) } }
                    },
                    conversationHistory = historyContext,
                    sensorJson = sensorJson,
                    canCamera = sensorContext.cameraEnabled,
                    audio = turnAudio,
                    audioStream = turnStream,
                    bench = TestAudio.active,
                    unfinished = unfinished,
                    tentative = tentative,
                    sincePanMs = if (tts.isSpeaking) 0L else if (panStoppedAt > 0L) System.currentTimeMillis() - panStoppedAt else null,
                    // A tentative turn's call is kept apart until promoted: the waiting turn's call stays closable.
                    onCall = { if (promoted) inFlightCall = it else tentativeCall = it },
                    onHeard = { heard ->
                        panLog("Hub heard: $heard")
                        VoiceEvents.emit("heard", "text" to heard)
                        lastAction.value = heard
                        heardText = heard
                        // History keeps what the hub heard, not the phone's rougher guess.
                        mainHandler.post { replaceUserLine(text, heard) }
                        if (text == dev.pan.app.stt.UNHEARD) persistHistoryTurn("user", heard)
                        // The talk on Home too (0.5.2): it showed the phone's rough words while the
                        // hub had heard the line right.
                        serviceScope.launch { runCatching { dataRepository.correctUserLine(text, heard) } }
                    },
                    onInterpreting = { tts.interpreting = true },
                    onLineLang = { lang -> tts.lineLang = lang },
                    onInterpreter = { lang -> setInterpreter(lang) },
                    onSent = { bytes, ms -> sentBytes = bytes; sentMs = ms },
                    onChunk = { chunk ->
                        // A tentative clip the hub answers was real words for ΠAN: it takes over now.
                        if (!promoted && dev.pan.app.audio.TurnRules.promotes(chunk)) promote(heardText, selfJob)
                        if (!promoted) return@askPanStream
                        if (firstChunkTime == 0L) {
                            firstChunkTime = System.currentTimeMillis()
                            VoiceEvents.emit("first_chunk", "ms" to (firstChunkTime - startTime))
                            sttEngine.queryPending = false // first chunk = TTS about to start
                            // Stream started — cancel the audible filler and clear it
                            // from the UI.
                            currentFiller.value = ""
                        }
                        sentenceBuf.append(chunk)
                        streamedAll.append(chunk)
                        // Speak each complete sentence as it arrives. 。！？ too: a reply in
                        // Japanese has no ASCII stop, so it waited for the whole reply.
                        val buf = sentenceBuf.toString()
                        var lastPunct = buf.indexOfLast { it in SENTENCE_ENDS }
                        // The reply's FIRST piece goes at its first clause, not its first full
                        // stop: "Well, if the moon were twice as big," is ready well before the
                        // sentence ends, and the rest is synthesised while it plays.
                        if (lastPunct <= 0 && !spokeFirst) lastPunct = firstClauseEnd(buf)
                        if (lastPunct > 0) {
                            val sentence = buf.substring(0, lastPunct + 1).trim()
                            val remainder = buf.substring(lastPunct + 1)
                            sentenceBuf.clear()
                            sentenceBuf.append(remainder)
                            if (sentence.isNotBlank()) {
                                spokeFirst = true
                                speakReply(mySeq, sentence)
                            }
                        }
                    }
                )

                // His line keeps the hub's id for this turn too (0.5.73), so Home can show the topic the
                // hub marks it with (talk-topics.js) on his words as well as on ΠAN's reply.
                runCatching { response?.timing?.let { org.json.JSONObject(it).optString("turn") } }.getOrNull()
                    ?.takeIf { it.isNotBlank() }?.let { turn ->
                        val heard = heardText
                        serviceScope.launch(Dispatchers.IO) { runCatching { dataRepository.setUserLineTurn(text, heard, turn) } }
                    }
                // The hub's id for this turn (hub Craft 120+), so how the reply sounded here can be
                // sent beside the turn's own steps (task 1107).
                if (promoted && response != null) {
                    runCatching { response.timing?.let { org.json.JSONObject(it).optString("turn") } }.getOrNull()
                        ?.takeIf { it.isNotBlank() }?.let {
                            speechTurn = it
                            // Sent now only if the reply was already said. The done can come before its
                            // sentences reach the speaker (they are posted to the main thread): sending then
                            // sent nothing and cleared the turn, and the whole reply went unrecorded
                            // (board 1375, test Pixel Dec 10). Quiet sends it once the reply is said.
                            mainHandler.post { if (!tts.isSpeaking && synchronized(speechPieces) { speechPieces.isNotEmpty() }) shipSpeechTimes() }
                        }
                }
                // A tentative clip the hub answered without streaming (the reply came only in done):
                // real words for ΠAN all the same, so it takes over.
                if (!promoted && response != null) {
                    val said = response.response_text.trim()
                    val real = response.intent != "ambient" && response.intent != "cancelled" &&
                        response.mute != true && (response.hold_ms ?: 0L) == 0L &&
                        (response.camera == true || (said.isNotBlank() && said != "[AMBIENT]"))
                    if (real) promote(heardText, selfJob)
                }
                // A turn nobody wants any more says nothing. Cancelled, askPanStream returns null rather
                // than throwing, and this went on to "Your computer isn't answering." (car, Nov 25
                // 05:20:49). The hub's drop of a turn that arrived late comes back as intent "cancelled".
                val stillWanted = selfJob?.isActive != false && (!promoted || replySeq.get() == mySeq)
                if (dev.pan.app.audio.TurnRules.silentNoAnswer(stillWanted, response?.intent)) {
                    panLog("Turn no longer wanted (${response?.intent ?: "cancelled"}), silent: ${text.take(40)}")
                    if (response?.intent == "cancelled") VoiceEvents.emit("drop", "reason" to "cancelled", "text" to text)
                    // Words of it already came in (and were spoken): they were said, so they stay.
                    val cut = streamedAll.toString().trim()
                    if (promoted && cut.isNotBlank() && cut != "[AMBIENT]") {
                        withContext(Dispatchers.Main) { addToHistory("PAN", cut) }
                        persistHistoryTurn("assistant", cut)
                        runCatching { dataRepository.addPanResponse(cut, ms = if (firstChunkTime > 0L) firstChunkTime - startTime else null) }
                    }
                    return@launch
                }
                if (!promoted) panLog("Tentative clip not for ΠAN (${response?.intent}/${response?.reason}): the waiting question stands")

                val elapsed = System.currentTimeMillis() - startTime
                sttEngine.queryPending = false // clear after response received
                // An interpreter.begin() still loading is not undone by this: only the hub's
                // "interpreter" event starts or ends it.
                VoiceEvents.emit("reply_done", "intent" to response?.intent, "ms" to elapsed,
                    "hold_ms" to (response?.hold_ms ?: 0L), "camera" to (response?.camera == true),
                    "text" to response?.response_text)

                // The hub heard "mute yourself" where this device's own ear did not (the car, Nov 18:
                // asked five times, the voice model said "Got it" each time and nothing was muted).
                // The note goes in first: muting cancels this very turn.
                if (response?.mute == true) {
                    panLog("PAN muted, the hub heard the command: $text")
                    VoiceEvents.emit("drop", "reason" to "mute_command_hub", "text" to text)
                    runCatching { dataRepository.addPanResponse("[PAN muted]") }
                    feedbackSounds.onMuted()
                    withContext(Dispatchers.Main) { muteNow() }
                    return@launch
                }
                // The mode the hub left this device in, in case its listen_mode event was missed.
                response?.listen_mode?.let { wire ->
                    dev.pan.app.audio.ListenMode.Mode.of(wire)?.let { m ->
                        if (m != dev.pan.app.audio.ListenMode.mode.value) withContext(Dispatchers.Main) { setListenMode(m) }
                    }
                }

                // #462: ambient verdict — no TTS, no fallback.
                if (response?.intent == "ambient") {
                    panLog("Ambient (${elapsed}ms): no-op")
                    // Board 1335: ΠAN held this line back while he dictates to Claude; a short note says so.
                    if (response.held_back) { feedbackSounds.onHeldBack(); panLog("Held back a line while he dictates to Claude (note played, hold ended)") }
                    // The line STAYS in the history. A person in the room remembers what was
                    // said near them, and "what did I say the dog is called" needs it. Dropping
                    // it also dropped every statement the hub misjudged as room talk, which is
                    // how recall went to 0% (voicebench, 2026-11-02).
                    // On Home it gets one small line under his words saying why PAN stayed out of
                    // it, so silence does not look like a fault (owner, 2026-11-17).
                    // The hub heard no words, dropped the line as a short noise, or heard ΠAN's own
                    // voice: nothing was said, so the line goes from Home and from the talk and is
                    // kept only in the log (TurnRules.nothingSaid; car road noise, Dec 6).
                    // The opening of a line (hub whole-line.js, board 1310): nothing answered, the
                    // line stays open so his next words join it (onSpeech setupOpen), and it leaves
                    // the talk until then: joined, it comes back whole.
                    if (dev.pan.app.audio.TurnRules.waitsForMore(response?.reason)) {
                        panLog("The opening of a line, waiting for the rest: ${text.take(60)}")
                        VoiceEvents.emit("fragment_wait", "text" to text)
                        withContext(Dispatchers.Main) {
                            if (conversationHistory.lastOrNull()?.second == text) conversationHistory.removeAt(conversationHistory.size - 1)
                            fragmentWaitSeq = mySeq
                        }
                        runCatching { dataRepository.dropUserLine(text, heardText) }
                        return@launch
                    }
                    if (dev.pan.app.audio.TurnRules.nothingSaid(response?.reason)) {
                        panLog("Not a line (${response?.reason}), kept out of the chat: ${text.take(60)}")
                        // By the hub's words too: its "heard" event already put them in place of the
                        // phone's (onHeard), so the phone's words alone found nothing and the scrap stayed
                        // on Home as his line (short_noise and own_echo come after the hub's hearing; board 1312).
                        val heard = heardText
                        withContext(Dispatchers.Main) {
                            val last = conversationHistory.lastOrNull()?.second
                            if (last == text || last == heard) conversationHistory.removeAt(conversationHistory.size - 1)
                        }
                        runCatching { dataRepository.dropUserLine(text, heard) }
                        return@launch
                    }
                    // Kept, but folded on Home as "n ignored" with why, never as his line (board 1312).
                    notForPanNote(response?.reason)?.let { note -> runCatching { dataRepository.markUserLineIgnored(text, heardText, note) } }
                    roomVerdictSeq = mySeq
                    return@launch
                }

                // The hub judged this needs a look ("does this look ripe") without one of the
                // fixed camera phrases: same photo path as "what is this".
                if (response?.camera == true) {
                    panLog("Camera from hub (${elapsed}ms): $text")
                    handleCameraCommand(text)
                    return@launch
                }

                // The reply ends with a question for his yes: his words over it are his answer. Set
                // when the stream ends, while the question (its last piece) is still being said.
                if (response?.asks_yes == true && replySeq.get() == mySeq) {
                    sttEngine.waitsForAnswer = true
                    panLog("Reply asks his yes: words over it answer it")
                }

                // Held reply: the hub was unsure this was aimed at us, so nothing
                // streamed. Wait the beat out. If he says anything in the meantime
                // the next query cancels this, and he never hears it.
                val hold = response?.hold_ms ?: 0L
                if (hold > 0L) {
                    val text = response?.response_text?.trim().orEmpty()
                    if (text.isNotBlank() && text != "[AMBIENT]") {
                        panLog("Held ${hold}ms (addressed=${response?.addressed}): ${text.take(50)}")
                        val r = Runnable {
                            pendingHold = null
                            // Still talking when the wait ran out: he carried on, so it stays unsaid.
                            if (!isMuted && replySeq.get() == mySeq && !heIsTalking()) panSpeak(text)
                        }
                        pendingHold = r
                        mainHandler.postDelayed(r, hold)
                    }
                    return@launch
                }

                // Speak any remaining text in the buffer (incomplete sentence or no punct)
                val remaining = sentenceBuf.toString().trim()
                if (remaining.isNotBlank() && remaining != "[AMBIENT]") {
                    speakReply(mySeq, remaining)
                } else if (firstChunkTime == 0L && response?.intent != "ambient") {
                    // NOTHING streamed. The hub still puts an answer in the done
                    // event's `response` field - the unparseable-output fallback
                    // lives there - and we were reading only `intent` off it, so
                    // the reply was received and thrown away. Silence on the
                    // phone is the worst possible outcome; say what it sent.
                    val fromDone = response?.response_text?.trim().orEmpty()
                    if (fromDone.isNotBlank() && fromDone != "[AMBIENT]") {
                        panLog("No chunks streamed — speaking the done-event reply")
                        speakReply(mySeq, fromDone)
                    }
                }

                val firstWordMs = if (firstChunkTime > 0L) firstChunkTime - startTime else elapsed
                // up: the turn's size and how long until the hub began answering (the network's share of "first").
                panLog("Stream (first=${firstWordMs}ms total=${elapsed}ms) up=${sentBytes / 1024}KB/${sentMs}ms: ${remaining.take(60)}")

                if (response != null) {
                    val responseText = response.response_text.ifBlank { remaining }

                    // Dispatch phone-targeted actions (music, navigate, etc.)
                    val hasPhoneAction = !response.actions.isNullOrEmpty() ||
                        response.route == "music" || response.route == "play_music" ||
                        responseText.startsWith("Playing ")
                    if (hasPhoneAction) {
                        val legacyQuery = if (response.actions.isNullOrEmpty() && responseText.startsWith("Playing "))
                            responseText.removePrefix("Playing ").removeSuffix(".")
                        else response.query
                        dispatchActions(response.actions, response.route, legacyQuery, text)
                        feedbackSounds.onCommandSent()
                    }

                    // Nothing said is nothing to keep: an empty reply used to go in as an empty PAN line,
                    // which showed on Home as a blank bubble and gave the model a blank turn of its own
                    // to read back (owner, 2026-11-17).
                    if (responseText != "[AMBIENT]" && responseText.isNotBlank()) {
                        // No "(1234ms)" suffix: the model reads this history, and its
                        // training data has none.
                        addToHistory("PAN", responseText)
                        lastWarmAt = 0L
                        mainHandler.post { warmHub() }
                        syncPhoneModel()
                        persistHistoryTurn("assistant", responseText)
                        // With the reply: how long he waited for the first word, where the hub says
                        // the time went, and what PAN thought was going on. Home shows it on a tap.
                        // The phone's own part (app 0.5.70): from deciding he stopped to sending, the
                        // sound's upload, and the way back (first words here, less the upload and the
                        // hub's own time to its first words out).
                        val timingJson = runCatching { response.timing?.let { org.json.JSONObject(it) } }.getOrNull() ?: org.json.JSONObject()
                        val stopMs = if (voiceFrom in 1..startTime) startTime - voiceFrom else -1L
                        val hubFirstOut = timingJson.optJSONObject("parts")?.optLong("first_out_ms", -1L) ?: -1L
                        val backMs = if (firstChunkTime > 0L && hubFirstOut >= 0L && sentMs > 0L)
                            (firstWordMs - sentMs - hubFirstOut).coerceAtLeast(0L) else -1L
                        val phone = org.json.JSONObject().apply {
                            put("stop_ms", stopMs); put("up_ms", if (sentMs > 0L) sentMs else -1L); put("back_ms", backMs)
                            put("first_ms", firstWordMs); put("done_ms", elapsed)
                        }
                        val detail = runCatching {
                            timingJson.apply {
                                put("first_ms", firstWordMs)
                                put("done_ms", elapsed)
                                put("phone", phone)
                                intuitionSummary?.let { put("read", it) }
                            }.toString()
                        }.getOrNull()
                        val lineId = dataRepository.addPanResponse(responseText, ms = firstWordMs, detail = detail)
                        replyStored(timingJson.optString("turn").takeIf { it.isNotBlank() }, lineId, detail, phone)
                        attachReading(lineId, responseText, detail)
                        // Surface to native PanThinkingCard — shows the reply text +
                        // ↳ X.Xs response-time badge, beside what the hub heard.
                        lastQueryText.value = heardText
                        lastResponseText.value = responseText
                        lastFirstChunkMs.value = firstWordMs
                    }
                } else if (remaining.isBlank()) {
                    panLog("Stream returned null/empty")
                    // Once a minute, then a short tone. With the tunnel down every turn fails in
                    // milliseconds, and during an internet outage he heard "Server didn't
                    // respond." twelve times in a row (2026-11-02).
                    val now = System.currentTimeMillis()
                    if (now - lastNoReplySpokenAt > NO_REPLY_REPEAT_MS) {
                        lastNoReplySpokenAt = now
                        // Which of the three it is: the same sentence for all of them told nobody
                        // what to do (not paired, no internet, the computer is off).
                        val cm = getSystemService(android.net.ConnectivityManager::class.java)
                        val online = runCatching { cm?.getNetworkCapabilities(cm.activeNetwork)?.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true }.getOrDefault(true)
                        val paired = runCatching { linkManager.isPaired() }.getOrDefault(true)
                        val words = dev.pan.app.network.NoAnswer.words(paired = paired, online = online)
                        val local = if (promoted) phoneActionWithoutHub(text) else null
                        panLog("No answer: ${local ?: words}")
                        mainHandler.post { panSpeak(local ?: words) }
                    } else {
                        feedbackSounds.onCommandFailed()
                    }
                }
            } catch (e: kotlinx.coroutines.CancellationException) {
                // We cancelled this ourselves because he said something new, or
                // because he muted. Saying "I can't reach the server" here is a
                // lie, and it is the message he heard PAN announce repeatedly
                // while it was supposedly muted. Cancellation must stay silent,
                // and must be rethrown so the coroutine actually unwinds.
                sttEngine.queryPending = false
                throw e
            } catch (e: Exception) {
                sttEngine.queryPending = false
                panLog("Server unreachable: ${e.message}")
                // A tentative clip that failed is dropped quietly; the waiting question has its own say.
                if (promoted) {
                    val local = runCatching { phoneActionWithoutHub(text) }.getOrNull()
                    mainHandler.post { panSpeak(local ?: "I can't reach the server right now. I'm in limited mode without internet.") }
                }
            } finally {
                // Always clear thinking state — even on exception/timeout — so
                // the PanThinkingCard doesn't get stuck spinning. Not for a tentative clip that
                // was never promoted: the card belongs to the question still waiting.
                if (promoted) {
                    currentFiller.value = ""
                    isThinking.value = false
                }
            }
            } catch (e: kotlinx.coroutines.CancellationException) {
                // Cancellation is us: he said something new, or he muted. The
                // inner handler rethrows so the coroutine unwinds properly, and
                // THIS is where it landed - which is why muting produced
                // "Something broke. StandaloneCoroutine was cancelled" spoken
                // out loud. Normal control flow, not a fault. Stay quiet.
                panLog("Query cancelled for '$text'")
            } catch (e: Exception) {
                panLog("FATAL onSpeech error for '$text': ${e::class.simpleName} ${e.message}")
                logToServer(text, "error", "${e::class.simpleName}: ${e.message}", "phone_error_fatal")
                mainHandler.post { panSpeak("Something broke. ${e.message ?: ""}") }
            }
        }
        // Until promoted, a tentative turn is kept apart: inFlightQuery stays the waiting question.
        if (tentative) tentativeJob = turnJob else inFlightQuery = turnJob
    }

    // Determine where a command should run based on settings + context
    // Explicit mentions ("on my computer", "on my phone") always override
    private fun resolveTarget(lower: String): String {
        // Explicit target in the command always wins
        if (lower.contains("on my computer") || lower.contains("on my pc")
            || lower.contains("on the computer") || lower.contains("on the pc")
            || lower.contains("on my desktop") || lower.contains("on the desktop")) {
            return "pc"
        }
        if (lower.contains("on my phone") || lower.contains("on the phone")
            || lower.contains("on my mobile") || lower.contains("on this phone")) {
            return "phone"
        }

        // Project/terminal/dev commands always go to PC
        if (lower.contains("project") || lower.contains("terminal") || lower.contains("dev")) {
            return "pc"
        }

        // Read device_target setting
        val setting = kotlinx.coroutines.runBlocking {
            dataRepository.getSetting("device_target") ?: "auto"
        }

        return when (setting) {
            "phone" -> "phone"
            "pc" -> "pc"
            else -> {
                // Auto: use PC if server is connected, phone otherwise
                if (serverClient.isConnected.value) "pc" else "phone"
            }
        }
    }

    // Handle commands that can be answered locally on the phone — instant response
    // Convert spoken numbers to digits: "five" → "5"
    private fun wordsToNumbers(text: String): String {
        val map = mapOf(
            "one" to "1", "two" to "2", "three" to "3", "four" to "4", "five" to "5",
            "six" to "6", "seven" to "7", "eight" to "8", "nine" to "9", "ten" to "10",
            "eleven" to "11", "twelve" to "12", "fifteen" to "15", "twenty" to "20",
            "thirty" to "30", "forty" to "40", "forty-five" to "45", "fifty" to "50",
            "sixty" to "60", "ninety" to "90",
        )
        var result = text
        for ((word, num) in map) {
            result = result.replace(Regex("\\b$word\\b"), num)
        }
        return result
    }

    // Which lines ask for a look: camera/CameraAsk.kt.

    private fun handleCameraCommand(userText: String) {
        val question = userText.ifBlank { "What is this?" }
        val camAt = System.currentTimeMillis()   // board 1221: the tapped answer says how long the look took
        panLog("Camera command detected: $question")

        // Check if camera is enabled in PAN sensor settings
        if (!sensorContext.cameraEnabled) {
            panLog("Camera is disabled in PAN sensor settings")
            mainHandler.post { panSpeak("The camera is turned off in sensor settings.") }
            return
        }

        feedbackSounds.onCommandSent()
        // Just chirp — don't speak, avoids TTS/STT feedback loop while photo processes

        serviceScope.launch {
            try {
                // Check camera permission
                val hasCameraPermission = ContextCompat.checkSelfPermission(
                    this@PanForegroundService, Manifest.permission.CAMERA
                ) == PackageManager.PERMISSION_GRANTED

                if (!hasCameraPermission) {
                    panLog("No camera permission")
                    mainHandler.post { panSpeak("I don't have camera permission. Please grant it in settings.") }
                    return@launch
                }

                // Immediate acknowledgment — vision can take 10-15s, so without
                // this the user thinks the camera command was ignored. Picks one
                // of a small set so repeated camera questions don't feel canned.
                // Also surfaces to the PanThinkingCard via lastQueryText/isThinking.
                isThinking.value = true
                lastQueryText.value = "[camera] $question"
                val camAck = listOf(
                    "Let me have a look.",
                    "One sec, looking at that.",
                    "Taking a look now.",
                    "Hold on, checking the camera."
                ).random()
                currentFiller.value = camAck
                mainHandler.post { panSpeak(camAck) }

                // Take photo
                panLog("Taking photo...")
                val photoBytes = cameraCapture.takePhoto()
                panLog("Photo captured: ${photoBytes.size} bytes")

                // The hub's own model answers the question. The phone's built-in Google model used
                // to be the fallback; it only captioned, often refused, and its terms shut out
                // anyone under 18, so it was taken out (0.5.5). No hub answer = say so, below.
                val base64 = android.util.Base64.encodeToString(photoBytes, android.util.Base64.NO_WRAP)
                panLog("Base64 encoded: ${base64.length} chars")
                val vision = serverClient.analyzeImageFrom(base64, question)
                val description: String? = vision?.description?.takeIf { it.isNotBlank() }
                val analyzedOnDevice = false
                // The hub answered from the screenshot he just took (board 1262): that picture goes
                // beside the answer on Home, and the camera's photo is not sent anywhere.
                val shot = if (vision?.source == "screenshot") ScreenshotWatcher.last else null

                // Snapshot into a val so it smart-casts and can be captured by the
                // panSpeak closure (description is a reassigned var above).
                val finalDescription = description

                // Capture pipe — push the actual photo to the server so the IMAGE
                // (not just the spoken description) reaches the desktop: saved as a
                // file the desktop Claude can open + attached to the Π thread.
                // Best-effort, launched non-blocking so it never delays the reply.
                serviceScope.launch {
                    if (vision?.source == "screenshot") {
                        if (finalDescription != null) serverClient.recordScreenshotTurn(finalDescription, question)
                    } else serverClient.uploadCapture(photoBytes, finalDescription, question, analyzedOnDevice)
                }

                if (finalDescription != null && finalDescription.isNotBlank()) {
                    panLog("Vision result: ${finalDescription.take(100)}")
                    addToHistory("User", "[photo] $question")
                    addToHistory("PAN", finalDescription)
                    // Kept on the hub too: after a restart the history is reloaded from there,
                    // and without it "what kind of dog was that?" had nothing (2026-11-03).
                    persistHistoryTurn("assistant", finalDescription)
                    // The picture is kept on the phone beside the answer, so the talk on Home shows it.
                    val photoPath = runCatching {
                        val dir = java.io.File(filesDir, "talk-photos").apply { mkdirs() }
                        dir.listFiles()?.sortedBy { it.lastModified() }?.dropLast(60)?.forEach { it.delete() }
                        java.io.File(dir, "${System.currentTimeMillis()}.jpg").apply { writeBytes(shot ?: photoBytes) }.absolutePath
                    }.getOrNull()
                    // Tapping the answer opens where the look ran and how long, like any other reply (board 1221).
                    val lookMs = (System.currentTimeMillis() - camAt).takeIf { it in 1..120_000 }
                    val lookDetail = runCatching {
                        org.json.JSONObject().apply {
                            lookMs?.let { put("first_ms", it) }
                            put("path", "look")
                            vision?.parts?.let { put("parts", org.json.JSONObject(it.toString())) }
                            intuitionSummary?.let { put("read", it) }
                        }.toString()
                    }.getOrNull()
                    dataRepository.addPanResponse(finalDescription, photoPath, ms = lookMs, detail = lookDetail)
                    // Surface to PanThinkingCard before speaking.
                    lastResponseText.value = finalDescription
                    currentFiller.value = ""
                    mainHandler.post { panSpeak(finalDescription) }
                } else {
                    panLog("Vision analysis failed — no response")
                    mainHandler.post { panSpeak("I took a photo but couldn't analyze it. The server might be offline.") }
                }
            } catch (e: Exception) {
                panLog("Camera command failed: ${e.message}")
                mainHandler.post { panSpeak("I had trouble with the camera. ${e.message ?: ""}") }
            } finally {
                // Always clear thinking state — camera path used the same UI
                // surface as the askPan flow.
                isThinking.value = false
                currentFiller.value = ""
            }
        }
    }

    // Only truly instant hardware commands — everything else goes to LLM
    private fun handleInstantHardware(text: String): String? {
        var lower = wordsToNumbers(text.lowercase())

        // Context resolution — "turn it off"
        if (lastActionContext.isNotBlank() &&
            (lower.contains("turn it") || lower.contains("turn that") ||
             lower == "turn it off" || lower == "turn it on" ||
             lower == "off" || lower == "on" ||
             lower.matches(Regex(".*\\b(it|that|this)\\b.*(on|off).*")))) {
            lower = lower.replace("it", lastActionContext).replace("that", lastActionContext).replace("this", lastActionContext)
            if (lower == "off") lower = "turn $lastActionContext off"
            if (lower == "on") lower = "turn $lastActionContext on"
        }

        // Camera / vision
        // Not right after the assistant button with the screen in hand: "what is this" is about the screen then.
        if (CameraAsk.matches(lower) && dev.pan.app.assist.AssistScreen.fresh() == null) {
            handleCameraCommand(text)
            return "CAMERA_ASYNC"
        }

        // Flashlight
        // Only a short line that is the command itself ("flashlight on", "turn the torch off").
        // Any sentence with the word in it used to toggle the light ("where did I leave the torch").
        if (dev.pan.app.service.InstantWords.flashlight(lower)) {
            try {
                val cameraManager = getSystemService(CAMERA_SERVICE) as CameraManager
                val cameraId = cameraManager.cameraIdList.firstOrNull() ?: return "No camera found."
                flashlightOn = if (lower.contains("off")) {
                    cameraManager.setTorchMode(cameraId, false); false
                } else if (lower.contains("on") || lower.contains("turn on")) {
                    cameraManager.setTorchMode(cameraId, true); true
                } else {
                    flashlightOn = !flashlightOn; cameraManager.setTorchMode(cameraId, flashlightOn); flashlightOn
                }
                lastActionContext = "flashlight"
                return if (flashlightOn) "Flashlight on." else "Flashlight off."
            } catch (e: Exception) { return "Couldn't control the flashlight." }
        }

        // Media controls (instant, no LLM needed)
        if (lower == "play" || lower == "play music" || lower == "resume" || lower == "resume music") {
            dispatchMediaKey(KeyEvent.KEYCODE_MEDIA_PLAY); return "Playing."
        }
        if (lower == "pause" || lower == "pause music" || lower == "stop music") {
            dispatchMediaKey(KeyEvent.KEYCODE_MEDIA_PAUSE); return "Paused."
        }
        if (lower == "next" || lower == "next song" || lower == "skip") {
            dispatchMediaKey(KeyEvent.KEYCODE_MEDIA_NEXT); return "Skipping to next."
        }
        if (lower == "previous" || lower == "previous song") {
            dispatchMediaKey(KeyEvent.KEYCODE_MEDIA_PREVIOUS); return "Going to previous."
        }

        // No time or date shortcuts: the hub puts the date and time in every prompt, so the
        // model answers "what time is it in Tokyo" too. The shortcut answered that with the
        // local time and never asked the hub.

        // Battery: only when the whole line asks it, and only a real level (a car unit has no battery;
        // then the hub answers).
        if (dev.pan.app.service.InstantWords.battery(lower)) {
            val bm = getSystemService(BATTERY_SERVICE) as android.os.BatteryManager
            val level = dev.pan.app.service.InstantWords.batteryLevel(bm.getIntProperty(android.os.BatteryManager.BATTERY_PROPERTY_CAPACITY))
            if (level != null) return "Battery is at $level percent."
        }

        return null // Everything else → LLM classification
    }

    @Deprecated("Replaced by handleInstantHardware + LLM classification")
    private fun handleLocally(text: String, intent: String): String? {
        var lower = wordsToNumbers(text.lowercase())

        // Context resolution — "turn it off", "do that again", etc.
        if (lastActionContext.isNotBlank() &&
            (lower.contains("turn it") || lower.contains("turn that") ||
             lower == "turn it off" || lower == "turn it on" ||
             lower == "off" || lower == "on" ||
             lower.matches(Regex(".*\\b(it|that|this)\\b.*(on|off).*")))) {
            lower = lower.replace("it", lastActionContext).replace("that", lastActionContext).replace("this", lastActionContext)
            if (lower == "off") lower = "turn $lastActionContext off"
            if (lower == "on") lower = "turn $lastActionContext on"
        }

        // Camera / vision commands — handle async, return a placeholder
        // Not right after the assistant button with the screen in hand: "what is this" is about the screen then.
        if (CameraAsk.matches(lower) && dev.pan.app.assist.AssistScreen.fresh() == null) {
            handleCameraCommand(text)
            return "CAMERA_ASYNC" // signal that this was handled
        }

        // Battery level
        if (lower.contains("battery") && (lower.contains("how much") || lower.contains("what") || lower.contains("level"))) {
            val bm = getSystemService(BATTERY_SERVICE) as android.os.BatteryManager
            val level = bm.getIntProperty(android.os.BatteryManager.BATTERY_PROPERTY_CAPACITY)
            return "Battery is at $level percent."
        }

        // "on my computer/pc/desktop" or project/terminal → always server
        if ((lower.contains("computer") || lower.contains("my pc") || lower.contains("on the pc"))
            && !lower.contains("on my phone") && !lower.contains("on the phone")) {
            return null
        }
        if (lower.contains("project") || lower.contains("terminal")) {
            return null
        }

        // Phone app launches — try if it says "open <something>"
        // Works for both "open YouTube" and "open YouTube on my phone"
        if (lower.contains("open") || lower.contains("launch")) {
            val appName = extractAppName(lower)
            if (appName != null) {
                val launched = launchPhoneApp(appName)
                if (launched) return "Opening $appName."
                // App not found on phone — let server try (might be a PC app)
            }
        }

        // --- Music commands --- routed through resistance system in onSpeech
        // handleLocally returns null for music so it's handled by the resistance router above

        // --- Phone automation commands ---

        // Call
        Regex("call\\s+(.+)$").find(lower)?.let { match ->
            val target = match.groupValues[1].trim()
            try {
                val callIntent = Intent(Intent.ACTION_DIAL).apply {
                    data = Uri.parse("tel:${Uri.encode(target)}")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(callIntent)
                return "Calling $target."
            } catch (e: Exception) {
                panLog("Call failed: ${e.message}")
                return "Couldn't start the call."
            }
        }

        // Text / Message
        Regex("(?:text|message)\\s+(.+)$").find(lower)?.let { match ->
            val target = match.groupValues[1].trim()
            try {
                val smsIntent = Intent(Intent.ACTION_SENDTO).apply {
                    data = Uri.parse("smsto:${Uri.encode(target)}")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(smsIntent)
                return "Opening a message to $target."
            } catch (e: Exception) {
                panLog("Text failed: ${e.message}")
                return "Couldn't open messaging."
            }
        }

        // Timer
        Regex("set\\s+a?\\s*timer\\s+(?:for\\s+)?(\\d+)\\s*(second|minute|hour)s?").find(lower)?.let { match ->
            val amount = match.groupValues[1].toIntOrNull() ?: return@let
            val unit = match.groupValues[2]
            val seconds = when (unit) {
                "hour" -> amount * 3600
                "minute" -> amount * 60
                else -> amount
            }
            try {
                val timerIntent = Intent(AlarmClock.ACTION_SET_TIMER).apply {
                    putExtra(AlarmClock.EXTRA_LENGTH, seconds)
                    putExtra(AlarmClock.EXTRA_SKIP_UI, true)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(timerIntent)
                return "Setting a timer for $amount $unit${if (amount != 1) "s" else ""}."
            } catch (e: Exception) {
                panLog("Timer failed: ${e.message}")
                return "Couldn't set the timer."
            }
        }

        // Alarm
        Regex("set\\s+an?\\s*alarm\\s+(?:for\\s+)?(\\d{1,2})(?::(\\d{2}))?\\s*(a\\.?m\\.?|p\\.?m\\.?)?").find(lower)?.let { match ->
            var hour = match.groupValues[1].toIntOrNull() ?: return@let
            val minute = match.groupValues[2].toIntOrNull() ?: 0
            val ampm = match.groupValues[3].replace(".", "").lowercase()
            if (ampm == "pm" && hour < 12) hour += 12
            if (ampm == "am" && hour == 12) hour = 0
            try {
                val alarmIntent = Intent(AlarmClock.ACTION_SET_ALARM).apply {
                    putExtra(AlarmClock.EXTRA_HOUR, hour)
                    putExtra(AlarmClock.EXTRA_MINUTES, minute)
                    putExtra(AlarmClock.EXTRA_SKIP_UI, true)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(alarmIntent)
                val timeStr = String.format("%d:%02d", if (hour % 12 == 0) 12 else hour % 12, minute)
                val suffix = if (hour < 12) "AM" else "PM"
                return "Setting an alarm for $timeStr $suffix."
            } catch (e: Exception) {
                panLog("Alarm failed: ${e.message}")
                return "Couldn't set the alarm."
            }
        }

        // Navigation / Directions
        Regex("(?:navigate|directions?|take me|go)\\s+to\\s+(.+)$").find(lower)?.let { match ->
            val destination = match.groupValues[1].trim()
            try {
                val navIntent = Intent(Intent.ACTION_VIEW).apply {
                    data = Uri.parse("google.navigation:q=${Uri.encode(destination)}")
                    setPackage("com.google.android.apps.maps")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(navIntent)
                return "Navigating to $destination."
            } catch (e: Exception) {
                panLog("Navigation failed: ${e.message}")
                return "Couldn't open navigation."
            }
        }

        // Flashlight
        if (lower.contains("flashlight") || (lower.contains("flash") && lower.contains("light")) ||
            (lower.contains("torch"))) {
            try {
                val cameraManager = getSystemService(CAMERA_SERVICE) as CameraManager
                val cameraId = cameraManager.cameraIdList.firstOrNull() ?: return "No camera found."
                flashlightOn = if (lower.contains("off")) {
                    cameraManager.setTorchMode(cameraId, false)
                    false
                } else if (lower.contains("on") || lower.contains("turn on")) {
                    cameraManager.setTorchMode(cameraId, true)
                    true
                } else {
                    // Toggle
                    flashlightOn = !flashlightOn
                    cameraManager.setTorchMode(cameraId, flashlightOn)
                    flashlightOn
                }
                lastActionContext = "flashlight"
                return if (flashlightOn) "Flashlight on." else "Flashlight off."
            } catch (e: Exception) {
                panLog("Flashlight failed: ${e.message}")
                return "Couldn't control the flashlight."
            }
        }

        // Web search
        Regex("search\\s+(?:for\\s+)?(.+)$").find(lower)?.let { match ->
            val query = match.groupValues[1].trim()
            try {
                val searchIntent = Intent(Intent.ACTION_VIEW).apply {
                    data = Uri.parse("https://www.google.com/search?q=${Uri.encode(query)}")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(searchIntent)
                return "Searching for $query."
            } catch (e: Exception) {
                panLog("Search failed: ${e.message}")
                return "Couldn't open the search."
            }
        }

        // --- Media controls ---
        if (lower == "play" || lower == "play music" || lower == "resume" || lower == "resume music") {
            dispatchMediaKey(KeyEvent.KEYCODE_MEDIA_PLAY)
            return "Playing."
        }
        if (lower == "pause" || lower == "pause music" || lower == "stop music") {
            dispatchMediaKey(KeyEvent.KEYCODE_MEDIA_PAUSE)
            return "Paused."
        }
        if (lower == "next" || lower == "next song" || lower == "skip") {
            dispatchMediaKey(KeyEvent.KEYCODE_MEDIA_NEXT)
            return "Skipping to next."
        }
        if (lower == "previous" || lower == "previous song") {
            dispatchMediaKey(KeyEvent.KEYCODE_MEDIA_PREVIOUS)
            return "Going to previous."
        }

        return null // not a local query
    }

    private fun extractAppName(text: String): String? {
        // Find everything after "open" or "launch", strip filler words
        val match = Regex("(?:open|launch)\\s+(.+)", RegexOption.IGNORE_CASE).find(text)
        if (match == null) {
            Log.w(TAG, "extractAppName: no open/launch found in '$text'")
            return null
        }

        var name = match.groupValues[1].trim()
        // Strip trailing context like "on my phone", "on my computer", "at 10:30", etc
        name = name.replace(Regex("\\s+on\\s+(my|the|this)\\s+.*$", RegexOption.IGNORE_CASE), "")
        name = name.replace(Regex("\\s+at\\s+\\d.*$", RegexOption.IGNORE_CASE), "")
        // Strip leading filler: "up", "the", "my", "a"
        name = name.replace(Regex("^(up|the|my|a)\\s+", RegexOption.IGNORE_CASE), "")
        name = name.replace(Regex("\\s+app$", RegexOption.IGNORE_CASE), "")
        name = name.trim()

        if (name.isNotBlank() && name.length < 30) {
            Log.i(TAG, "Extracted app name: '$name' from '$text'")
            return name
        }
        Log.w(TAG, "extractAppName: result too short or long: '$name' from '$text'")
        return null
    }

    private fun readPhoneCalendar(): String? {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.READ_CALENDAR)
            != PackageManager.PERMISSION_GRANTED) {
            return null
        }
        try {
            val now = System.currentTimeMillis()
            val weekEnd = now + 7 * 24 * 60 * 60 * 1000L
            val projection = arrayOf(
                android.provider.CalendarContract.Events.TITLE,
                android.provider.CalendarContract.Events.DTSTART,
                android.provider.CalendarContract.Events.DTEND,
                android.provider.CalendarContract.Events.ALL_DAY,
                android.provider.CalendarContract.Events.EVENT_LOCATION
            )
            val selection = "${android.provider.CalendarContract.Events.DTSTART} >= ? AND ${android.provider.CalendarContract.Events.DTSTART} <= ?"
            val selectionArgs = arrayOf(now.toString(), weekEnd.toString())
            val cursor = contentResolver.query(
                android.provider.CalendarContract.Events.CONTENT_URI,
                projection, selection, selectionArgs,
                "${android.provider.CalendarContract.Events.DTSTART} ASC"
            ) ?: return null

            val events = mutableListOf<String>()
            val dateFormat = java.text.SimpleDateFormat("EEEE, MMM d 'at' h:mm a", java.util.Locale.US)
            cursor.use { c ->
                while (c.moveToNext()) {
                    val title = c.getString(0) ?: "Untitled"
                    val start = c.getLong(1)
                    val location = c.getString(4)
                    val dateStr = dateFormat.format(java.util.Date(start))
                    val locStr = if (!location.isNullOrBlank()) " at $location" else ""
                    events.add("$title on $dateStr$locStr")
                }
            }

            return if (events.isEmpty()) {
                "Your calendar is clear for the rest of the week. Nothing scheduled."
            } else {
                "You have ${events.size} event${if (events.size > 1) "s" else ""} this week: ${events.joinToString(". ")}"
            }
        } catch (e: Exception) {
            Log.e(TAG, "Calendar read failed: ${e.message}")
            return null
        }
    }

    private fun launchPhoneApp(name: String): Boolean {
        Log.i(TAG, "Trying to launch phone app: '$name'")
        val pm = packageManager
        val lower = name.lowercase()

        // Map common names to package names
        val knownApps = mapOf(
            "chrome" to "com.android.chrome",
            "google chrome" to "com.android.chrome",
            "youtube" to "com.google.android.youtube",
            "camera" to "com.android.camera",
            "settings" to "com.android.settings",
            "maps" to "com.google.android.apps.maps",
            "google maps" to "com.google.android.apps.maps",
            "gmail" to "com.google.android.gm",
            "messages" to "com.google.android.apps.messaging",
            "phone" to "com.android.dialer",
            "calculator" to "com.google.android.calculator",
            "clock" to "com.google.android.deskclock",
            "spotify" to "com.spotify.music",
            "discord" to "com.discord",
            "whatsapp" to "com.whatsapp",
            "telegram" to "org.telegram.messenger",
            "instagram" to "com.instagram.android",
            "twitter" to "com.twitter.android",
            "x" to "com.twitter.android",
            "files" to "com.google.android.documentsui",
            "drive" to "com.google.android.apps.docs",
            "google drive" to "com.google.android.apps.docs",
            "photos" to "com.google.android.apps.photos",
            "calendar" to "com.google.android.calendar",
        )

        val packageName = knownApps[lower]
        Log.i(TAG, "launchPhoneApp: lookup '$lower' -> package=${packageName ?: "not in known list"}")

        val launchIntent = if (packageName != null) {
            pm.getLaunchIntentForPackage(packageName)
        } else {
            // Try to find by searching installed apps
            val installed = pm.getInstalledApplications(0)
            val match = installed.firstOrNull {
                pm.getApplicationLabel(it).toString().lowercase().contains(lower)
            }
            Log.i(TAG, "launchPhoneApp: searched installed apps, found=${match?.packageName ?: "none"}")
            match?.let { pm.getLaunchIntentForPackage(it.packageName) }
        }

        // The money lock (MoneyLock.kt, board 1389): a money app is never opened by ΠAN.
        val lockPkg = launchIntent?.component?.packageName ?: launchIntent?.`package`
        if (lockPkg != null && MoneyLock.app(this, lockPkg, justOpen = true).locked) {
            Log.i(TAG, "launchPhoneApp: money lock on $lockPkg")
            return false
        }
        return if (launchIntent != null) {
            launchIntent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
            startActivity(launchIntent)
            Log.i(TAG, "launchPhoneApp: launched successfully")
            true
        } else {
            Log.w(TAG, "launchPhoneApp: no launch intent found for '$lower'")
            false
        }
    }

    private fun dispatchMediaKey(keyCode: Int) {
        val audioManager = getSystemService(AUDIO_SERVICE) as AudioManager
        val downEvent = KeyEvent(KeyEvent.ACTION_DOWN, keyCode)
        val upEvent = KeyEvent(KeyEvent.ACTION_UP, keyCode)
        audioManager.dispatchMediaKeyEvent(downEvent)
        audioManager.dispatchMediaKeyEvent(upEvent)
    }

    // Fast local classification — no API needed
    // Returns "passive" for normal conversation that shouldn't be acted on
    // Must be strict to avoid false positives — only trigger on clear commands
    private fun classifyLocally(text: String): String {
        val lower = text.lowercase()

        // Explicit PAN address — always route
        if (lower.contains("hey pan") || lower.contains("hey pam")) {
            // Check if it's a local-answerable question with "hey pan" prefix
            if (lower.contains("battery")) {
                return "local"
            }
            return "query"
        }

        // System commands — require action verb + target object together
        // "create a folder" yes, "did not create that" no
        val systemPatterns = listOf(
            Regex("(create|make)\\s+(a\\s+)?(folder|file|directory|dir)"),
            Regex("(delete|remove)\\s+(the\\s+|a\\s+)?(folder|file|directory)"),
            Regex("(rename|move|copy)\\s+(the\\s+|a\\s+)?(folder|file)")
        )
        if (systemPatterns.any { it.containsMatchIn(lower) }) return "system"

        // Terminal — open/launch + a project name
        val terminalPatterns = listOf(
            Regex("(open|launch)\\s+(the\\s+)?(\\w+\\s+)*(project|terminal|dev|code)"),
            Regex("(open|launch)\\s+(the\\s+)?\\w+\\s+(dev|game|project)")
        )
        if (terminalPatterns.any { it.containsMatchIn(lower) }) return "terminal"

        // Memory — explicit save/add commands
        val memoryPatterns = listOf(
            Regex("(add|put)\\s+.+\\s+(to|on|in)\\s+(my\\s+)?(list|grocery|shopping)"),
            Regex("(save|remember|note)\\s+(this|that|the)"),
            Regex("(remind me|don't forget|remember to)")
        )
        if (memoryPatterns.any { it.containsMatchIn(lower) }) return "memory"

        // Calendar
        val calendarPatterns = listOf(
            Regex("(add|create|schedule|set)\\s+.*(event|meeting|appointment|reminder)"),
            Regex("(put|add)\\s+.*(calendar|schedule)")
        )
        if (calendarPatterns.any { it.containsMatchIn(lower) }) return "calendar"

        // Everything else — passive capture only
        return "passive"
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // The call notification's buttons.
        if (intent?.action == "CALL_ANSWER" || intent?.action == "CALL_DECLINE") {
            val from = intent.getIntExtra("from", 0)
            val room = intent.getStringExtra("room").orEmpty()
            val answer = intent.action == "CALL_ANSWER"
            notificationManager?.cancel(CALL_NOTIF_ID)
            if (room.isNotEmpty()) serviceScope.launch {
                val r = serverClient.hubJson("POST", if (answer) "/api/v1/people/room" else "/api/v1/people/room/decline", org.json.JSONObject().put("room", room))
                panLog("Group call ${if (answer) "answered" else "declined"} from the notification -> ${r?.first}")
                dev.pan.app.ui.people.PeopleSignal.bump()
            }
            else if (from != 0) serviceScope.launch {
                val r = if (answer) serverClient.hubJson("POST", "/api/v1/people/talk", org.json.JSONObject().put("with", from))
                    else serverClient.hubJson("POST", "/api/v1/people/talk/decline", org.json.JSONObject().put("from", from))
                panLog("Call ${if (answer) "answered" else "declined"} from the notification -> ${r?.first}")
                dev.pan.app.ui.people.PeopleSignal.bump()
            }
        }
        // The cable question's Share button (AutoTether): his yes for this cable.
        if (intent?.action == dev.pan.app.shell.AutoTether.ACTION_YES) { autoTether?.yes(); return START_STICKY }
        // Screenshots were just allowed (MainActivity): watched again, now that they can be read.
        if (intent?.action == ScreenshotWatcher.ACTION_ALLOWED) {
            screenshotWatcher?.let { it.stop(); it.start() }
            return START_STICKY
        }
        if (intent?.action == "STOP_TTS") {
            tts.stop()
            panLog("TTS stopped from notification")
        }
        // A car head unit's updater (android/car/pan-update.sh) telling the app how far it is, for
        // the line at the top of Home: --ei pct N, --ez installing true, --ez done true.
        if (intent?.action == ACTION_UPDATE_STATUS) {
            when {
                intent.getBooleanExtra("done", false) -> dev.pan.app.update.UpdateStatus.done()
                intent.getBooleanExtra("installing", false) -> dev.pan.app.update.UpdateStatus.installing()
                intent.hasExtra("pct") -> dev.pan.app.update.UpdateStatus.updating(intent.getIntExtra("pct", 0))
            }
            return START_STICKY
        }
        // -- Test harness (debug builds only) ---------------------------------
        //
        // Nothing outside the app could make PAN speak or feed it an utterance,
        // so every change to the voice loop needed a human talking to the phone
        // to verify. These two actions close that gap and make the loop testable
        // end to end from a script:
        //
        //   TEST_SPEAK -> the TTS/audio path only (synthesis, routing, playback)
        //   TEST_SAY   -> the FULL loop, exactly as if STT had heard it:
        //                 intent routing, hub round trip, reply, then speech
        //
        //   adb shell am startservice -n dev.pan.app/.service.PanForegroundService \
        //     -a TEST_SAY --es text "what is the capital of peru"
        //
        // DEBUG-gated: a release build cannot be driven this way.
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_BACKCHANNEL") {
            dev.pan.app.stt.SherpaStreamingStt.backchannelOn = intent.getBooleanExtra("on", false)
            if (dev.pan.app.stt.SherpaStreamingStt.backchannelOn) tts.piper.prepareHum()
            panLog("TEST_BACKCHANNEL: ${dev.pan.app.stt.SherpaStreamingStt.backchannelOn}")
        }
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_AEC_DUMP") {
            if (intent.getBooleanExtra("on", false)) {
                dev.pan.app.stt.MusicDetector.get(this).startRaw()
                dev.pan.app.debug.AecDump.start()
                panLog("TEST_AEC_DUMP: recording")
            } else {
                val dir = java.io.File(getExternalFilesDir(null), "aecdump")
                serviceScope.launch(Dispatchers.IO) { panLog("TEST_AEC_DUMP: " + dev.pan.app.debug.AecDump.stop(dir)) }
            }
        }
        // The phone card's Test (TierCards.kt): how long ΠAN's voice on this phone takes to build a
        // short answer. Nothing plays. The card reads the result from PhoneSpeed.
        if (intent?.action == PHONE_SPEED_TEST) {
            serviceScope.launch {
                val runs = (1..3).mapNotNull { tts.piper.timeBuild("It's half past three.") }
                if (runs.isNotEmpty()) PhoneSpeed.saveTest(this@PanForegroundService, runs.sorted()[runs.size / 2])
                panLog("Phone speed test: ${runs.joinToString()} ms")
            }
        }
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_HUM") {
            // The "mm-hm" on its own, for hearing it and for measuring what the mic makes of it.
            val ms = tts.piper.hum()
            panLog("TEST_HUM: $ms ms")
            VoiceEvents.emit("test_hum", "ms" to ms)
        }
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_READ_BELOW") {
            dev.pan.app.stt.SherpaStreamingStt.readBelowGate = intent.getBooleanExtra("on", false)
            panLog("TEST_READ_BELOW: ${dev.pan.app.stt.SherpaStreamingStt.readBelowGate}")
        }
        // TEST_NET_CHANGE [--ez dead true]: what a real network change does to the link (vpn/LinkRecovery.kt).
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_NET_CHANGE") {
            linkManager.testNetworkChange(intent.getBooleanExtra("dead", false))
        }
        // TEST_LINK_MODE --es mode https|wireguard: the Settings > This phone switch from the cable,
        // so the HTTPS link (board 1247) can be tried without touching the screen. Same setMode.
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_LINK_MODE") {
            val want = intent.getStringExtra("mode") ?: dev.pan.app.vpn.LinkManager.MODE_HTTPS
            serviceScope.launch(kotlinx.coroutines.Dispatchers.IO) {
                val err = runCatching { linkManager.setMode(want) }.getOrElse { it.message ?: "failed" }
                panLog("TEST_LINK_MODE $want: ${err ?: "now ${linkManager.mode}"}")
            }
        }
        // TEST_HTTPS --es do key|stale|info: the HTTPS link's upkeep from the cable (board 1247), no screen:
        // key = the Settings "New HTTPS key" button; stale = forget the hub's addresses (as after a new
        // home IPv6 prefix) so the link must find it through the address record; info = ask the hub now.
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_HTTPS") {
            val what = intent.getStringExtra("do") ?: "info"
            serviceScope.launch(kotlinx.coroutines.Dispatchers.IO) {
                val r = runCatching { linkManager.testHttps(what) }.getOrElse { it.message ?: "failed" }
                panLog("TEST_HTTPS $what: $r")
            }
        }
        // TEST_STOP_RINGING: what the hub's stop_ringing does, 3 s later so no start from adb is still
        // in effect: proves the app can stop a ringing timer from the background (audio/Ringing.kt).
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_STOP_RINGING") {
            panLog("TEST_STOP_RINGING: ringing=${dev.pan.app.audio.Ringing.now}")
            mainHandler.postDelayed({ dev.pan.app.audio.Ringing.stop(this) { panLog(it) } }, 3000)
        }
        // TEST_CABLE --es text <line> [--es key <key>]: the car cable loop on one phone (TetherVoice,
        // board 1225): the builder on 127.0.0.1, this phone's voice fetching its lines from it and
        // playing them. A wrong key must fall back to building here. Undone after 30 s.
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_CABLE") {
            val t = intent.getStringExtra("text") ?: "This line was built for the car and sent back over the cable."
            val sendKey = intent.getStringExtra("key") ?: "test-key"
            dev.pan.app.tts.TetherVoice.key = "test-key"
            dev.pan.app.tts.TetherVoice.forgetDown()
            val up = dev.pan.app.tts.TetherVoice.serveLoopbackForTest(tts.piper)
            panLog("TEST_CABLE: builder on 127.0.0.1 $up, key ${if (sendKey == "test-key") "right" else "wrong"}")
            tts.piper.remoteBuilder = { text, lang, sid -> dev.pan.app.tts.TetherVoice.fetch("http://127.0.0.1:${dev.pan.app.tts.TetherVoice.PORT}", sendKey, text, lang, sid) { panLog(it) } }
            // Straight to the voice: a muted test phone holds panSpeak back.
            mainHandler.post { tts.speak(t) }
            mainHandler.postDelayed({ tts.piper.remoteBuilder = null; dev.pan.app.tts.TetherVoice.testing = false; panLog("TEST_CABLE: done") }, 30_000)
        }
        // TEST_MONEY_LOCK --es pkgs a,b --es act read_screen: the money lock's verdicts and one screen
        // command through it, logged (board 1389). Debug builds only; a test phone paired for a person
        // gets no screen commands from the hub.
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_MONEY_LOCK") {
            val pkgs = intent.getStringExtra("pkgs").orEmpty().split(',').map { it.trim() }.filter { it.isNotEmpty() }
            val act = intent.getStringExtra("act").orEmpty()
            val args = intent.getStringExtra("args").orEmpty()
            Thread {
                for (p in pkgs) {
                    val t0 = System.currentTimeMillis()
                    val k = MoneyLock.kindOf(this, p)
                    val v = MoneyLock.app(this, p, justOpen = true)
                    Log.i("MoneyLockTest", "app $p kind=$k open=${if (v.locked) "LOCKED" else "ok"} ${System.currentTimeMillis() - t0}ms")
                }
                if (act.isNotEmpty()) {
                    val svc = PanAccessibilityService.instance
                    val cmd = runCatching { org.json.JSONObject(args.ifEmpty { "{}" }) }.getOrDefault(org.json.JSONObject()).put("action", act)
                    val r = svc?.testCommand(cmd)
                    Log.i("MoneyLockTest", "act $act -> ${r?.toString()?.take(300) ?: "no screen service"}")
                }
            }.apply { isDaemon = true }.start()
        }
        // TEST_OWNER_VIEW [--ez on false]: the owner's Models page on a test phone paired for a person.
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_OWNER_VIEW") {
            dev.pan.app.network.PanServerClient.ownerViewForTest = intent.getBooleanExtra("on", true)
            panLog("TEST_OWNER_VIEW: ${dev.pan.app.network.PanServerClient.ownerViewForTest}")
        }
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_SPEAK") {
            val t = intent.getStringExtra("text") ?: "This is a test of the PAN voice system."
            panLog("TEST_SPEAK: $t")
            mainHandler.post { panSpeak(t) }
        }

        // TEST_PLAY --es path <file>: play a song as a music app would (USAGE_MEDIA), so music tests
        // run with the screen locked. No path stops it. Files go in getExternalFilesDir (adb push).
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_PLAY") {
            runCatching { testPlayer?.release() }
            testPlayer = null
            val path = intent.getStringExtra("path")
            if (path != null) {
                runCatching {
                    testPlayer = android.media.MediaPlayer().apply {
                        setAudioAttributes(android.media.AudioAttributes.Builder()
                            .setUsage(android.media.AudioAttributes.USAGE_MEDIA)
                            .setContentType(android.media.AudioAttributes.CONTENT_TYPE_MUSIC).build())
                        setDataSource(path)
                        prepare()
                        start()
                    }
                    panLog("TEST_PLAY: $path")
                }.onFailure { panLog("TEST_PLAY failed: ${it.message}") }
            } else panLog("TEST_PLAY: stopped")
        }

        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_CAR") {
            carForced = intent.getBooleanExtra("on", true)
            tts.carMode = carForced || accessoryHub.car.value != null
            panLog("TEST_CAR: car mode ${if (tts.carMode) "on" else "off"}")
        }

        // TEST_MEET_CARD -> logs this device's own meeting code (ui/people/MeetCard).
        // TEST_MEET --es uri "pan://meet?..." -> takes a code as if the camera had read it and the
        // wearer had tapped Add: checks it and tells the hub. For testing with the screen locked.
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_MEET_CARD") {
            serviceScope.launch {
                val name = serverClient.hubJson("GET", "/api/v1/people")?.second?.optJSONObject("me")?.optString("name").orEmpty()
                panLog("TEST_MEET_CARD: " + (dev.pan.app.ui.people.MeetCard.mine(name.ifBlank { "Someone" }) ?: "none"))
            }
        }
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_MEET") {
            val card = dev.pan.app.ui.people.MeetCard.read(intent.getStringExtra("uri").orEmpty())
            if (card == null) panLog("TEST_MEET: not a good code") else serviceScope.launch {
                val r = serverClient.hubJson("POST", "/api/v1/people/met",
                    org.json.JSONObject().put("name", card.name).put("key", card.key))
                panLog("TEST_MEET: ${card.name} -> ${r?.first} ${r?.second?.optJSONObject("met")?.optInt("times")}")
            }
        }

        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_SAY") {
            val t = intent.getStringExtra("text") ?: "hello"
            // Clear the dedup window and the post-TTS echo cooldown first. Both
            // silently DROP the utterance, so without this a scripted back-and-forth
            // just looks like a hang and you debug the wrong thing.
            lastProcessedText = ""
            lastProcessedTime = 0L
            lastTtsDoneTime = 0L
            panLog("TEST_SAY: $t")
            mainHandler.post { onSpeech(t) }
        }

        // TEST_PHONE_MODEL -> the phone's own small model on one line (board 1153): logs the action it
        // picks and how long it took; does nothing with it.
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_PHONE_MODEL") {
            val t = intent.getStringExtra("text") ?: "set a timer for ten minutes"
            serviceScope.launch {
                val t0 = System.currentTimeMillis()
                val a = phoneActions.decide(t, timeoutMs = 30_000)
                panLog("TEST_PHONE_MODEL ${System.currentTimeMillis() - t0} ms: $t -> ${a ?: "none"}")
            }
        }

        // TEST_AUDIO -> recorded SPEECH in place of the microphone (TestAudio.kt).
        //               TEST_SAY skips the VAD, recogniser, Smart Turn, echo filter
        //               and barge-in, which is where most of the complaints live;
        //               this runs all of them. The conversation benchmark
        //               (service/src/evals/voicebench) drives it and reads the
        //               PANEVT log lines (VoiceEvents.kt).
        //
        //   adb push q1.wav /sdcard/Android/data/dev.pan.app/files/voicebench/
        //   adb shell am startservice -n dev.pan.app/.service.PanForegroundService \
        //     -a TEST_AUDIO --es file q1.wav
        //
        // TEST_RESET starts a fresh conversation between scenarios. TEST_AUDIO_END
        // gives back the microphone and his real conversation history.
        // TEST_CALL_QUIET -> a call's sound is received and counted but not played (--ez on true|false),
        //                    so the path can be tested with no device making a sound.
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_CALL_QUIET") {
            dev.pan.app.audio.CallAudio.quiet = intent.getBooleanExtra("on", true)
            val (sent, got) = dev.pan.app.audio.CallAudio.counts()
            panLog("Call voice: quiet=${dev.pan.app.audio.CallAudio.quiet} active=${dev.pan.app.audio.CallAudio.active} sent=$sent got=$got; ${dev.pan.app.audio.CallAudio.detail()}")
        }
        // TEST_OPUS -> one second of a made-up tone through this device's Opus encoder and decoder, no sound made.
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_OPUS") {
            Thread { panLog(dev.pan.app.audio.CallAudio.selfTest()) }.start()
        }
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_AUDIO") {
            val name = intent.getStringExtra("file") ?: ""
            try {
                val dir = getExternalFilesDir("voicebench") ?: error("no external files dir")
                val pcm = TestAudio.readWav(java.io.File(dir, name))
                if (!TestAudio.active) beginBench()
                TestAudio.enqueue(name, pcm)
                VoiceEvents.emit("inject_queued", "clip" to name, "samples" to pcm.size,
                    "muted" to isMuted)
            } catch (e: Exception) {
                VoiceEvents.emit("inject_error", "clip" to name, "error" to (e.message ?: "?"))
                panLog("TEST_AUDIO failed: ${e.message}")
            }
        }
        // TEST_LIVE -> a session on his own microphone: whoever talks to the phone is heard as
        //              usual and nothing is kept (history, uploads, bench:true on the hub). For
        //              a live test with a second speaker, e.g. interpreting (voicebench/live.py).
        //              Ends with TEST_AUDIO_END, or after 30 minutes.
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_LIVE") {
            if (!TestAudio.active) beginBench()
            TestAudio.beginLive()
            VoiceEvents.emit("live_start", "muted" to isMuted)
            panLog("Live benchmark: his microphone, nothing persisted")
        }
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_RESET") {
            mainHandler.post { resetConversationForBench() }
        }
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_AUDIO_END") {
            mainHandler.post { endBench() }
        }
        // TEST_TTS: tune the Supertonic voice live, by ear, then TEST_SPEAK a sentence.
        //   adb shell am startservice -n dev.pan.app/.service.PanForegroundService \
        //     -a TEST_TTS --es steps 10 --es speed 1.2 --es silence 0.2
        //   --es voice supertonic3 switches the voice (saved, as from Settings) for an A/B.
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_TTS") {
            intent.getStringExtra("voice")?.let { tts.voiceQuality = it }
            intent.getStringExtra("steps")?.toIntOrNull()?.let { tts.piper.supertonicSteps = it }
            intent.getStringExtra("speed")?.toFloatOrNull()?.let { tts.piper.speedOverride = it }
            intent.getStringExtra("silence")?.toFloatOrNull()?.let { tts.piper.silenceScale = it }
            panLog("TTS tuned: steps=${tts.piper.supertonicSteps} speed=${tts.piper.speedOverride} silence=${tts.piper.silenceScale}")
        }
        // TEST_LOUD: one line at a chosen media volume, to compare levels. Plays aloud. Record it
        // with scrcpy --audio-source=mic. "call" is a line outside interpreting.
        //   adb shell am startservice -n dev.pan.app/.service.PanForegroundService \
        //     -a TEST_LOUD --es path media --es vol 25 --es lang zh
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_LOUD") {
            val lang = intent.getStringExtra("lang") ?: "zh"
            val text = if (lang == "ja") "すみません、駅までの行き方を教えてください。ありがとうございます、とても助かりました。"
                       else "请问从这里怎么去火车站？好的，非常感谢，祝您有个美好的一天。"
            // --es b64 <base64 line>: say this instead, so a test can vary the words.
            val line = intent.getStringExtra("b64")?.let { String(android.util.Base64.decode(it, android.util.Base64.DEFAULT)) } ?: text
            tts.prepareLanguage(lang)
            val path = intent.getStringExtra("path")
            tts.interpreting = path != "call"
            intent.getStringExtra("vol")?.toIntOrNull()?.let {
                (getSystemService(AUDIO_SERVICE) as AudioManager).setStreamVolume(AudioManager.STREAM_MUSIC, it, 0)
            }
            // --es sid 6: in this voice, as a person in an interpreted talk would get.
            val sid = intent.getStringExtra("sid")?.toIntOrNull()
            mainHandler.postDelayed({ tts.lineVoice = sid; tts.speak(line) }, 900)
        }
        // TEST_PENDANT_MIC: record from the pendant's mic into a WAV and log what the link did. No
        // sound, and PAN stays muted or not as it was. PendantMic logs MIC received= lost=.
        //   adb shell am startservice -n dev.pan.app/.service.PanForegroundService \
        //     -a TEST_PENDANT_MIC --es sec 10 --es gain 4
        // --es live 1: PAN hears the pendant instead of the phone until --es live 0.
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_PENDANT_MIC") {
            val mic = dev.pan.app.ble.PendantMic
            // --es cmd x: any firmware command on its own, x stops the camera.
            intent.getStringExtra("cmd")?.let { pendantBle.sendCommand(it); return@let }
            intent.getStringExtra("live")?.let { on ->
                mic.live = on == "1"
                mic.reset()
                pendantBle.sendCommand(if (on == "1") "a" else "z")
            } ?: run {
                val sec = intent.getStringExtra("sec")?.toLongOrNull() ?: 10L
                val gain = intent.getStringExtra("gain")?.toIntOrNull() ?: 4
                mic.startRecording()
                val ok = pendantBle.sendCommand("g${gain}a")
                android.util.Log.i("PendantMic", "START ok=$ok status=${pendantBle.status.value}")
                mainHandler.postDelayed({
                    pendantBle.sendCommand("z")
                    mic.stopRecording(java.io.File(getExternalFilesDir("voicebench"), "pendant_mic.wav"))
                }, sec * 1000L)
            }
        }
        // TEST_PEER: the other person's PAN, over a tunnel to peer_person.py. --es url off stops it.
        //   adb reverse tcp:7795 tcp:7795, then --es url http://127.0.0.1:7795
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_PEER") {
            val url = intent.getStringExtra("url")
            if (url == null || url == "off") dev.pan.app.interpret.PeerLink.stop() else dev.pan.app.interpret.PeerLink.start(url)
            // --es lang ja: load the interpreter now. Left to the hub, the phone only learns it is
            // interpreting from the reply to the first line, so that line never reached the other side.
            intent.getStringExtra("lang")?.let { setInterpreter(it) }
        }
        // TEST_PEER_NEARBY: drive a talk with a phone nearby from adb (board 1202), log tag NearbyPeers.
        //   --es do start [--es name X --es lang el] | ask [--ei i 0] | yes | no | end
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_PEER_NEARBY") {
            val peers = dev.pan.app.interpret.NearbyPeers
            when (intent.getStringExtra("do")) {
                "start" -> peers.start(this, intent.getStringExtra("name") ?: dev.pan.app.interpret.PeerPrefs.name(this),
                    intent.getStringExtra("lang") ?: dev.pan.app.interpret.PeerPrefs.language(this))
                "ask" -> (peers.state.value as? dev.pan.app.interpret.NearbyPeers.State.Looking)?.nearby
                    ?.getOrNull(intent.getIntExtra("i", 0))?.let { peers.ask(it) }
                "yes" -> peers.answer(true)
                "no" -> peers.answer(false)
                "end" -> peers.stop("Ended from adb.")
            }
            android.util.Log.i("NearbyPeers", "state: ${peers.state.value}")
        }
        // TEST_TTS_BENCH: clause build times, logged as "BENCH ..." under PiperTTS. No sound.
        //   adb shell am startservice -n dev.pan.app/.service.PanForegroundService \
        //     -a TEST_TTS_BENCH --es threads 2,4 --es steps 3,5 --es provider cpu --es reps 5
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_TTS_BENCH") {
            val threads = (intent.getStringExtra("threads") ?: "4").split(",").mapNotNull { it.toIntOrNull() }
            val steps = (intent.getStringExtra("steps") ?: "3").split(",").mapNotNull { it.toIntOrNull() }
            val provider = intent.getStringExtra("provider") ?: "cpu"
            val reps = intent.getStringExtra("reps")?.toIntOrNull() ?: 5
            serviceScope.launch(Dispatchers.Default) { tts.piper.benchSupertonic(threads, steps, provider, reps) }
        }
        // TEST_LEVEL_BENCH (board 1384): how loud lines come out per path, by peak and by loudness. No sound.
        //   adb shell am startservice -n dev.pan.app/.service.PanForegroundService -a TEST_LEVEL_BENCH
        //   adb logcat -d | grep LevelBench
        // --es loud 1|0: turn leveling by loudness on or off for this run of the app.
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_LEVEL_BENCH") {
            intent.getStringExtra("loud")?.let { tts.piper.levelByLoudness = it == "1"; panLog("level by loudness: ${tts.piper.levelByLoudness}") }
            // --es line "<text>" --ei times N: that one line built N times, bursts counted (report 207).
            val one = intent.getStringExtra("line")
            if (one != null) serviceScope.launch(Dispatchers.Default) { tts.piper.burstBench(intent.getStringExtra("lang") ?: "en", one, intent.getIntExtra("times", 20)) }
            else if (intent.getStringExtra("loud") == null) serviceScope.launch(Dispatchers.Default) {
                tts.piper.levelBench(listOf(
                    "en" to "Right.",
                    "en" to "Sure, it's twenty past four.",
                    "en" to "The panel is 0.8 mm, so the cover glass decides how thick it gets.",
                    "en" to "Okay. So tomorrow looks cold and windy, about six degrees in the morning, with rain after lunch.",
                    "en" to "Sixty six percent.",
                    "en" to "She sells sea shells, so it says, and the shop is shut on Sundays.",
                    "el" to "Ναι, βέβαια.",
                    "el" to "Αύριο θα κάνει κρύο, γύρω στους έξι βαθμούς το πρωί.",
                    "ja" to "はい、わかりました。",
                    "ja" to "明日は寒くて、朝は六度くらいです。午後から雨が降ります。"))
            }
        }
        // TEST_INTERP_BENCH: what the interpreter could run on this phone (debug/InterpretBench.kt).
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_INTERP_BENCH") {
            val what = (intent.getStringExtra("what") ?: "asr").split(",")
            val threads = (intent.getStringExtra("threads") ?: "4").split(",").mapNotNull { it.toIntOrNull() }
            val reps = intent.getStringExtra("reps")?.toIntOrNull() ?: 5
            val clips = (intent.getStringExtra("clips") ?: "").split(",").filter { it.isNotBlank() }
            serviceScope.launch(Dispatchers.Default) {
                dev.pan.app.debug.InterpretBench.run(applicationContext, what, threads, reps, clips)
            }
        }
        // TEST_PING: the hub round trip on the path a voice turn uses (in-app tailnet), N
        // health requests spaced gap_ms apart. A gap longer than the Wi-Fi's idle timeout
        // shows what a reply pays when the radio has gone to sleep between turns.
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "TEST_PING") {
            // String extras: run.py passes everything with --es.
            val n = intent.getStringExtra("n")?.toIntOrNull() ?: 5
            val gap = intent.getStringExtra("gap_ms")?.toLongOrNull() ?: 1000L
            serviceScope.launch(Dispatchers.IO) {
                repeat(n) { i ->
                    val t0 = android.os.SystemClock.elapsedRealtime()
                    val ok = runCatching { serverClient.api.health().isSuccessful }.getOrDefault(false)
                    VoiceEvents.emit("ping", "i" to i, "gap_ms" to gap, "ok" to ok,
                        "ms" to (android.os.SystemClock.elapsedRealtime() - t0))
                    delay(gap)
                }
            }
        }

        // Swap recogniser without a rebuild, so the two can be compared on the
        // same voice on the same day:
        //
        //   adb shell am startservice -n dev.pan.app/.service.PanForegroundService         //     -a STT_ENGINE --es which sherpa
        //
        // Takes effect on the next service start (the choice is resolved once,
        // deliberately, so it cannot change under a running listen loop).
        if (dev.pan.app.BuildConfig.DEBUG && intent?.action == "STT_ENGINE") {
            val which = intent.getStringExtra("which") ?: "google"
            getSharedPreferences("pan_stt_prefs", MODE_PRIVATE)
                .edit().putString("engine", which).apply()
            panLog("STT engine pref set to '$which' — restart the service to apply")
        }

        if (intent?.action == "PERMISSION_RESPOND") {
            val response = intent.getStringExtra("response") ?: "3"
            val permId = intent.getLongExtra("perm_id", 0)
            serviceScope.launch {
                try {
                    serverClient.api.respondPermission(
                        dev.pan.app.network.dto.PermissionRespondRequest(response, permId)
                    )
                    panLog("Permission ${if (response == "1") "allowed" else "denied"} via notification")
                } catch (e: Exception) {
                    panLog("Permission respond failed: ${e.message}")
                }
            }
            // Dismiss the notification
            notificationManager?.cancel(999)
        }

        if (intent?.action == "SLACK_REPLY") {
            val replyText = RemoteInput.getResultsFromIntent(intent)
                ?.getCharSequence(SLACK_REPLY_KEY)?.toString()?.trim()
            val channelId = intent.getStringExtra("channelId")
            val notifId = intent.getIntExtra("notif_id", 0)
            val title = intent.getStringExtra("channel_title") ?: "Slack"
            if (replyText.isNullOrBlank() || channelId.isNullOrBlank()) {
                panLog("Slack reply ignored — empty text or missing channelId")
                notificationManager?.cancel(notifId)
            } else {
                // Immediately reflect the reply in the shade (Android collapses the
                // input box once the PendingIntent fires) and mark it Sending.
                updateSlackStatus(notifId, title, "Sending: $replyText", ongoing = true)
                serviceScope.launch {
                    val ok = try {
                        serverClient.sendSlackReply(channelId, replyText)
                    } catch (e: Exception) {
                        panLog("Slack reply exception: ${e.message}"); false
                    }
                    if (ok) {
                        panLog("Slack reply sent to $channelId: ${replyText.take(60)}")
                        updateSlackStatus(notifId, title, "Sent: $replyText", ongoing = false)
                    } else {
                        panLog("Slack reply FAILED to $channelId")
                        updateSlackStatus(notifId, title, "Failed to send — tap to retry: $replyText", ongoing = false)
                    }
                }
            }
        }

        if (intent?.action == ACTION_STOP_INTERPRETING) {
            // Here first, so it ends even when the hub cannot be reached; the line then tells the
            // hub, which would otherwise switch the phone back on with its next reply.
            panLog("Interpreting stopped from the badge")
            setInterpreter(null)
            tts.stop()
            lastProcessedText = ""
            lastProcessedTime = 0L
            lastTtsDoneTime = 0L
            addressedUntil = System.currentTimeMillis() + 20_000L
            mainHandler.post { onSpeech("Stop translating.") }
        }

        if (intent?.action == ACTION_TYPED_LINE) {
            // Same path as a spoken line, and it is for PAN by definition. The dedup window and the
            // after-speech cooldown would drop it without a word, so both are cleared first.
            val typed = intent.getStringExtra("text")?.trim().orEmpty()
            if (typed.isNotEmpty()) {
                tts.stop()
                lastProcessedText = ""
                lastProcessedTime = 0L
                lastTtsDoneTime = 0L
                addressedUntil = System.currentTimeMillis() + 20_000L
                panLog("Typed line (${typed.length} chars)")
                typedLine = typed
                mainHandler.post { onSpeech(typed) }
            }
            return START_STICKY
        }

        if (intent?.action == ACTION_ADDRESS_PAN) {
            // The steering wheel's voice button, or any assistant button with ΠAN picked as the
            // assistant (the owner's head unit, Nov 14): PAN stops talking, the mic opens if it was
            // muted, a beep, and the next line is for ΠAN even if it sounds like room talk.
            tts.stop()
            if (!micEnabled.value) {
                sttEngine.enabled = true
                micEnabled.value = true
                isMuted = false
                sttEngine.startListening { t, f -> if (t.isNotBlank() && f) { voiceCollector.onTranscript(t); onSpeech(t) } }
                notificationManager?.notify(
                    Constants.NOTIFICATION_ID,
                    buildNotification(listening = true, connected = serverClient.isConnected.value)
                )
            }
            addressedUntil = System.currentTimeMillis() + 20_000L
            feedbackSounds.onWakeWord()
            panLog("Assistant button: the next line is for PAN")
            return START_STICKY
        }
        if (intent?.action == ACTION_SET_MODE) {
            val m = dev.pan.app.audio.ListenMode.Mode.of(intent.getStringExtra("mode"))
            if (m != null) {
                setListenMode(m)
                panLog("Listening mode by the button: ${m.wire}")
                // Picking a listening mode while muted turns the mic on: the mode is about hearing.
                if (!micEnabled.value) startService(Intent(this, PanForegroundService::class.java).setAction("TOGGLE_MIC").putExtra("on", true))
            }
            return START_STICKY
        }
        if (intent?.action == "TOGGLE_MIC") {
            // micEnabled is what the notification and the UI show, so it is the
            // state the user is actually toggling. Deriving this from the
            // engine's private flag is how the two drifted apart.
            // --ez on true/false sets it outright (tests, scripts); without it, it flips.
            val newState = if (intent.hasExtra("on")) intent.getBooleanExtra("on", true) else !micEnabled.value
            // A mic press by hand during a call: the call no longer puts the mic back at its end.
            if (!intent.getBooleanExtra("by_call", false)) micOpenedByCall = false
            // A mic press by hand: the phone in the car no longer decides this screen's mic.
            if (!intent.getBooleanExtra("by_phone", false)) micClosedByPhone = false
            if (newState) {
                // Without the permission the button showed "listening" and heard nothing.
                if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                    panLog("Mic not turned on: ΠAN has no microphone permission")
                    android.os.Handler(android.os.Looper.getMainLooper()).post {
                        android.widget.Toast.makeText(this, "Allow the microphone for ΠAN in the phone's settings first", android.widget.Toast.LENGTH_LONG).show()
                    }
                    return START_STICKY
                }
                // The service claims the microphone as it turns the mic on. After a reboot it starts
                // without that claim, and only the spoken "unmute" made it: the notification's button
                // and the app's own turned the mic on in a service Android gives no sound to.
                if (!ensureMicForeground()) panLog("Mic on, but Android has not let the service hold the microphone yet: open ΠAN once if nothing is heard")
            }
            if (!newState && micEnabled.value) {
                // Muting stopped the microphone but left PAN talking: it finished
                // its sentence and then announced a server error for a query that
                // was still in flight, eleven seconds after the mic was released.
                // Mute has to mean silence in both directions.
                tts.stop()
                cancelInFlight()
                panLog("Muted — mic released, TTS stopped, query cancelled")
            }
            sttEngine.enabled = newState
            micEnabled.value = newState
            isMuted = !newState
            if (newState) {
                sttEngine.startListening { t, f -> if (t.isNotBlank() && f) { voiceCollector.onTranscript(t); onSpeech(t) } }
            } else {
                voiceCollector.stop()
            }
            notificationManager?.notify(
                Constants.NOTIFICATION_ID,
                buildNotification(listening = newState, connected = serverClient.isConnected.value)
            )
            panLog("All sensors toggled: ${if (newState) "ON" else "OFF"}")
        }
        return START_STICKY
    }
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        dev.pan.app.audio.CallAudio.stop(getSystemService(AUDIO_SERVICE) as? AudioManager)
        serviceScope.cancel()
        voiceCollector.stop()
        sttEngine.destroy()
        mainHandler.post { tts.destroy() }
        syncManager.stop()
        logShipper.stop()
        sensorContext.stop()
        screenshotWatcher?.stop()
        try { unregisterReceiver(screenOffReceiver) } catch (_: Exception) {}
        autoTether?.stop()
        releaseWakeLock()
        super.onDestroy()
    }

    private fun createNotificationChannel() {
        val channel = NotificationChannel(
            Constants.NOTIFICATION_CHANNEL_ID,
            "ΠAN",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Shows whether ΠAN is listening and connected"
            setShowBadge(false)
        }
        notificationManager?.createNotificationChannel(channel)
    }

    private fun buildNotification(listening: Boolean, connected: Boolean): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val pendingIntent = PendingIntent.getActivity(this, 0, openIntent, PendingIntent.FLAG_IMMUTABLE)

        // Mic toggle action — mute/unmute from notification tray
        val toggleIntent = Intent(this, PanForegroundService::class.java).apply {
            action = "TOGGLE_MIC"
        }
        val togglePendingIntent = PendingIntent.getService(
            this, 1, toggleIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        // The same words Home uses (0.5.2): is it listening, is it connected (and if not, whether it
        // is the phone's internet or the computer), and what PAN thinks is going on.
        val title = if (!listening) "ΠAN is muted" else when (dev.pan.app.audio.ListenMode.mode.value) {
            dev.pan.app.audio.ListenMode.Mode.LISTEN -> "ΠAN is listening only"
            dev.pan.app.audio.ListenMode.Mode.NAME -> "ΠAN answers to its name only"
            dev.pan.app.audio.ListenMode.Mode.FORGET -> "ΠAN is listening, not remembering"
            else -> "ΠAN is listening"
        }
        val online = runCatching {
            val cm = getSystemService(android.net.ConnectivityManager::class.java)
            cm?.getNetworkCapabilities(cm.activeNetwork)
                ?.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true
        }.getOrDefault(true)
        val connection = when {
            connected -> "Connected"
            !online -> "No internet on this device"
            else -> "Your computer is not answering"
        }
        val toggleLabel = if (listening) "Mute" else "Unmute"

        val statusLine = listOfNotNull(connection, intuitionSummary).joinToString(" · ")
        val builder = NotificationCompat.Builder(this, Constants.NOTIFICATION_CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(statusLine)
            .setSmallIcon(if (listening) android.R.drawable.ic_btn_speak_now else android.R.drawable.ic_media_pause)
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(pendingIntent)
            .addAction(0, toggleLabel, togglePendingIntent)
            .addAction(0, "Stop talking", PendingIntent.getService(
                this, 2,
                Intent(this, PanForegroundService::class.java).apply { action = "STOP_TTS" },
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            ))
        // Pulled down: the last thing said each way, then the fuller read of what is going on.
        val last = listOfNotNull(
            lastQueryText.value.takeIf { it.isNotBlank() }?.let { "You: ${it.take(140)}" },
            lastResponseText.value.takeIf { it.isNotBlank() }?.let { "ΠAN: ${it.take(200)}" },
        )
        val big = (listOf(connection) + last + listOfNotNull(intuitionFull)).joinToString("\n")
        builder.setStyle(NotificationCompat.BigTextStyle().bigText(big))
        return builder.build()
    }

    private fun acquireWakeLock() {
        val pm = getSystemService(POWER_SERVICE) as PowerManager
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "PAN::ServiceWakeLock")
        wakeLock?.acquire()
    }

    private fun releaseWakeLock() {
        wakeLock?.let { if (it.isHeld) it.release() }
    }

    @SuppressLint("BatteryLife")
    private fun requestBatteryExemption() {
        val pm = getSystemService(POWER_SERVICE) as PowerManager
        if (!pm.isIgnoringBatteryOptimizations(packageName)) {
            panLog("Requesting battery optimization exemption")
            val intent = android.content.Intent(
                android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS
            ).apply {
                data = android.net.Uri.parse("package:$packageName")
                addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            try {
                startActivity(intent)
            } catch (e: Exception) {
                panLog("Battery exemption request failed: ${e.message}")
            }
        } else {
            panLog("Battery optimization already exempted")
        }
    }
}

/**
 * When a line is dropped as ΠAN's own echo (board 1363). Pure. A line he typed or tapped (Home's box,
 * the Allow and Deny of a question) never is: on Dec 10 in the car his Allow came while ΠAN was still
 * saying the question, the tts.stop() before it landed as "ΠAN just stopped talking", the 300 ms
 * cooldown dropped it, and the thread he wanted to ask was never asked.
 */
internal object EchoGate {
    /** After ΠAN stops talking: a heard line inside the cooldown, unless the turn was heard before ΠAN spoke. */
    fun dropsAfterSpeech(typed: Boolean, heardBeforePan: () -> Boolean, msSincePanStopped: Long, cooldownMs: Long): Boolean =
        !typed && msSincePanStopped < cooldownMs && !heardBeforePan()

    /** While ΠAN talks, a heard line is only checked for stop words, else dropped as echo; a typed one goes on. */
    fun checksWhileSpeaking(typed: Boolean, speaking: Boolean): Boolean = speaking && !typed
}
