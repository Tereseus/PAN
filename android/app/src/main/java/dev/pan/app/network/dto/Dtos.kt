package dev.pan.app.network.dto

// Tier 0: /api/v1/auth/me response
data class OrgInfo(
    val id: String,
    val slug: String,
    val name: String,
    val color_primary: String? = null,
    val color_secondary: String? = null,
    val logo_url: String? = null,
)

data class MeResponse(
    val id: Int,
    val email: String,
    val display_name: String,
    val display_nickname: String? = null,
    val role: String? = null,
    val org: OrgInfo? = null,
    // True when this device was paired for a person other than the owner (docs/PEOPLE-PLAN.md).
    val person: Boolean? = null,
)

// Tier 0 Phase 4: /api/v1/org/policy response
data class OrgPolicyResponse(
    val org_id: String,
    val org_slug: String,
    val org_name: String,
    val incognito_allowed: Boolean = true,
    val blackout_allowed: Boolean = true,
    val data_retention_days: Int? = null,
)

data class AudioUpload(
    val transcript: String,
    val timestamp: Long,
    val duration_ms: Long,
    val source: String = "phone_mic" // or "Pandant_mic"
)

data class PhotoUpload(
    val jpeg_base64: String,
    val timestamp: Long,
    val source: String = "Pandant_camera",
    // Opt in to server-side vision analysis for THIS frame. Storing a frame is
    // ~0.1s; describing one costs seconds of local vision, so at one frame every
    // five seconds captioning everything would pin the hub to describe mostly
    // ceilings. Default false: keep everything, describe on request.
    val analyze: Boolean = false
)

data class SensorUpload(
    val sensor_type: String,
    val values: Map<String, Double>,
    val timestamp: Long
)

data class QueryRequest(
    val text: String,
    val context: String? = null,
    val intent_hint: String? = null,
    val sensors: String? = null,  // JSON string of sensor envelope
    // How ΠAN talks on this device (util/Personality.kt); "" means turned off.
    val personality: String = dev.pan.app.util.Personality.forTurn()
)

data class Action(
    val target: String,          // "device", "server", "user", "org"
    val device_id: String? = null,
    val device_type: String? = null,
    val type: String,            // "play_music", "navigate", "run_command", "terminal", "show_notification"
    val args: Map<String, String>? = null
)

data class QueryResponse(
    val response_text: String,
    val audio_url: String? = null,
    val route: String? = null,
    val query: String? = null,
    val response_time_ms: Long? = null,
    val intent: String? = null,
    val actions: List<Action>? = null,
    // How sure the hub was that this was addressed to PAN, and how long to
    // sit on the reply before speaking it. hold_ms > 0 means the hub landed
    // in the middle of that range: say it only if he has stopped talking.
    val addressed: Double? = null,
    val hold_ms: Long = 0L,
    // The reply ends with a question waiting for his yes or no (router.js read-back): words he says
    // over it are his answer, so they stop PAN and go to the hub (SherpaStreamingStt.waitsForAnswer).
    val asks_yes: Boolean = false,
    // ΠAN held back a line while he dictates to Claude, and ended the hold (board 1335): play a short note.
    val held_back: Boolean = false,
    // The hub decided answering needs a look: take a photo and answer from it.
    val camera: Boolean = false,
    // The hub heard him tell PAN to mute (hub of 2026-11-18 on). The device checks its own words
    // for that first, and in a car its ear gets them wrong; the hub's transcript had them right.
    val mute: Boolean = false,
    // The listening mode after this turn, when the hub changed it (hub listen-mode.js).
    val listen_mode: String? = null,
    // When PAN stayed out of it (intent ambient): the hub's one word for why.
    val reason: String? = null,
    // Where the hub's time went on this turn (hub of 2026-11-17 on), as the hub's own JSON.
    val timing: String? = null
)

data class DeviceRegisterRequest(
    val device_id: String,
    val device_name: String,
    val device_type: String = "phone",
    val user_id: String? = null  // links device to a user in multi-user orgs
)

data class HistoryRequest(val role: String, val text: String, val device_id: String)

data class HistoryTurn(val role: String, val text: String, val created_at: String)

data class HistoryResponse(val turns: List<HistoryTurn>)

data class SyncBatch(
    val uploads: List<PendingItem>
)

data class PendingItem(
    val type: String, // "audio", "photo", "sensor"
    val payload: String // JSON string
)

data class ServerStatus(
    val status: String,
    val timestamp: String
)

data class VisionRequest(
    val image_base64: String,
    val question: String,
    // Don't remember (audio/ListenMode.kt): the hub's bench photo path, which keeps nothing.
    val bench: Boolean? = null
)

data class VisionResponse(
    val description: String,
    // What the hub looked at: "phone_back", "pendant", or "screenshot" (board 1262). Older hubs leave it out.
    val source: String? = null,
    // Where the look ran and how long, shaped like a turn's timing parts (board 1221). Older hubs leave it out.
    val parts: com.google.gson.JsonObject? = null
)

data class ConversationSearchResponse(
    val conversations: List<ConversationItem>,
    val total: Int
)

data class ConversationItem(
    val id: Long,
    val event_type: String,
    val created_at: String,
    val transcript: String,
    val response: String,
    val route: String
)

data class TerminalSendRequest(
    val text: String,
    val session_id: String? = null
)

data class TerminalSendResponse(
    val ok: Boolean,
    val session: String? = null
)

data class PermissionsResponse(
    val permissions: List<PermissionPrompt>
)

data class PermissionPrompt(
    val id: Long,
    val session_id: String,
    val project: String?,
    val prompt: String,
    val timestamp: String
)

data class PermissionRespondRequest(
    val response: String,
    val perm_id: Long
)

data class TerminalWaitResponse(
    val ok: Boolean,
    val response: String?,
    val error: String?
)

// Shared inbound-notification queue the phone polls for.
// Server enqueues on POST /api/v1/slack/inbound (+ other kinds); phone drains
// them on GET /api/v1/slack/pending. Every item carries a `type`:
//   type == "slack"  → RemoteInput reply notification (slack fields populated)
//   type == "meeting" (or any non-slack) → plain alert notification (title/body)
// The queue is SHARED across kinds and ids are one monotonic sequence, so the
// same high-water dedup covers all types.
data class SlackPendingResponse(
    val ok: Boolean = true,
    val notifications: List<SlackNotify> = emptyList(),
    // The hub says to ask again in a second: this person is in a call or being called.
    val fast: Boolean = false,
    // This device carries its person's call and someone else is on: send and play the sound (CallAudio).
    val voice: Boolean = false,
    // The person asked ΠAN to stop what rings here (audio/Ringing.kt).
    @com.google.gson.annotations.SerializedName("stop_ringing") val stopRinging: Boolean = false,
    // This is a car's own screen and it is too slow to speak: the phone in the car talks instead
    // (service/src/car-seat.js). [yieldWhy] says why, for the log and the screen.
    @com.google.gson.annotations.SerializedName("yield_to_phone") val yieldToPhone: Boolean = false,
    @com.google.gson.annotations.SerializedName("yield_why") val yieldWhy: String? = null,
    // This car screen keeps its mic, and the phone with this device key says its lines (car-seat.js 'split').
    @com.google.gson.annotations.SerializedName("car_speaker") val carSpeaker: String? = null,
    // This phone says a car screen's lines: the car's mic listens, so this phone sends no turns.
    @com.google.gson.annotations.SerializedName("speaks_for_car") val speaksForCar: Boolean = false,
    // This car screen plays lines the phone on its USB cable builds (car-seat.js, TetherVoice): where, and the key.
    @com.google.gson.annotations.SerializedName("voice_from") val voiceFrom: String? = null,
    @com.google.gson.annotations.SerializedName("voice_key") val voiceKey: String? = null,
    // This phone tethers by USB: the key a car screen sends with each line it asks for.
    @com.google.gson.annotations.SerializedName("build_key") val buildKey: String? = null,
    // One talk across his devices (hub talk-sync.js, board 1269): the turns said on any of them since
    // the cursor this device sent (talk_since). Null from an older hub.
    val talk: TalkSyncDto? = null
)

/** The hub's turns of the current talk that this device has not seen (talk/TalkSync.kt). */
data class TalkSyncDto(
    val cursor: Long = 0,
    val turns: List<TalkTurnDto> = emptyList()
)

/** One finished turn: his line, what ΠAN said ("" when it kept quiet), and the device it was on. */
data class TalkTurnDto(
    val id: Long = 0,
    val at: Long = 0,
    val turn: String? = null,
    val his: String? = null,
    val said: String? = null,
    val from: String? = null,
    val own: Boolean = false
)

// Tolerant of BOTH queue shapes. Slack items fill channelId/sender/text/…;
// meeting/alert items fill title/body/data. All are nullable so Gson parses
// either shape without crashing (and it silently ignores unknown fields too).
data class SlackNotify(
    val id: Long,                 // server-assigned queue id (monotonic) — used for dedup
    val type: String? = null,     // "slack" | "meeting" | … (absent on legacy slack items)
    // ── Slack shape ──
    val channelId: String? = null,// Slack channel id — echoed back on reply
    val channel: String? = null,  // human-readable channel name (e.g. "#general")
    val sender: String? = null,   // display name of who sent it
    val text: String? = null,     // message body
    val kind: String? = null,     // dm / channel / mention (optional)
    val received: String? = null,
    // ── Generic alert shape (meeting, etc.) ──
    val title: String? = null,    // alert headline
    val body: String? = null,     // alert body text
    val data: Map<String, Any>? = null // arbitrary extra payload (unused for display)
)

// Sensor config DTOs
data class SensorDefinition(
    val id: String,
    val name: String,
    val category: String,
    val description: String?,
    val icon: String?,
    val sort_order: Int = 0
)

data class DeviceSensorConfig(
    val id: String,
    val name: String,
    val category: String,
    val description: String?,
    val icon: String?,
    val available: Int,
    val muted: Int,
    val enabled: Boolean = true,
    val policy: String? = null,        // null=user control, "force_on", "force_off"
    val policy_reason: String? = null,
    val locked: Boolean = false,       // true if org policy overrides user toggle
    val attachments: Map<String, Boolean> = emptyMap()
)

data class DeviceSensorsResponse(
    val device: DeviceSensorDevice,
    val sensors: List<DeviceSensorConfig>
)

data class DeviceSensorDevice(
    val id: Int,
    val name: String,
    val device_type: String
)

data class SensorUpdateRequest(
    val enabled: Boolean
)

data class SensorAttachRequest(
    val enabled: Boolean
)

// Telemetry log entry — matches server's /api/v1/logs schema
data class LogEntry(
    val device_id: String,
    val device_type: String = "phone",
    val level: String = "info",
    val source: String = "app",
    val message: String,
    val meta: Map<String, String>? = null
)

data class LogInsertResponse(
    val ok: Boolean,
    val inserted: Int
)

// Intuition snapshot DTOs — /api/v1/intuition/current
data class IntuitionNow(
    val where: String? = null,
    val activity: String? = null,
    val social: List<String>? = null,
    val focus: String? = null,
    val mood: String? = null,
    val mood_detail: String? = null,
    val urgency: String? = null,
    val direction: String? = null,
    val need: String? = null,
    val engagement: String? = null,
    val complexity: String? = null,
    val recent_topics: List<String>? = null,
    val last_heard: String? = null,
    val last_seen: String? = null
)

data class IntuitionPanService(
    val name: String,
    val status: String
)

data class IntuitionPan(
    val services: List<IntuitionPanService>? = null,
    val status: String? = null
)

data class IntuitionSnapshot(
    val commander: String? = null,
    val as_of: Long? = null,
    val now: IntuitionNow? = null,
    val pan: IntuitionPan? = null
)

data class IntuitionResponse(
    val ok: Boolean,
    val snapshot: IntuitionSnapshot? = null,
    val as_of: Long? = null
)

// Memory tab
data class MemoryItem(
    val id: Long,
    val kind: String,                       // "talk" or "photo"
    @com.google.gson.annotations.SerializedName("when") val at: String = "",   // the hub's local time
    val ms: Long = 0,                       // the same moment, for this phone's clock
    val heard: String? = null,
    val said: String? = null,
    val photo: String? = null,              // a path on the hub, e.g. /photos/x.jpg
    val device: String? = null,
    val who: String? = null,                // "his", "other" (voice ID) or null (not sure)
    @com.google.gson.annotations.SerializedName("who_name") val whoName: String? = null   // someone else the hub knows by voice
)

data class MemoryResponse(
    val items: List<MemoryItem> = emptyList(),
    val total: Int = 0,
    val error: String? = null
)

/** One of ids, q or date. Nothing is forgotten without confirm = "yes". */
data class ForgetRequest(
    val ids: List<Long>? = null,
    val q: String? = null,
    val date: String? = null,
    val tz: Int? = null,                    // with date: this phone's minutes east of UTC
    val confirm: String = "yes"
)

data class ForgetResponse(
    val ok: Boolean = false,
    val forgotten: Int = 0,
    val error: String? = null
)

// Home, "Needs you"
data class AlertItem(
    val id: Long,
    val alert_type: String? = null,
    val severity: String? = null,
    val title: String = "",
    val detail: String? = null,
    val created_at: String? = null
)

data class AlertUpdateRequest(val status: String, val resolved_by: String = "phone")
