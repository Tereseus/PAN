package dev.pan.app.network

import android.util.Log
import dev.pan.app.network.dto.*
import dev.pan.app.network.dto.TerminalSendRequest
import dev.pan.app.util.Constants
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import javax.inject.Inject
import javax.inject.Singleton

@Singleton
class PanServerClient @Inject constructor(
    internal val api: PanServerApi,
    private val okHttpClient: OkHttpClient
) {
    companion object {
        private const val TAG = "PanServer"
        /** Debug builds only (TEST_OWNER_VIEW): show the owner's Models page on a test phone paired
         *  for a person, to try the picker's screens. The hub still refuses what a person may not do. */
        @Volatile var ownerViewForTest = false
        // How long a turn waits for the last pieces of its streamed sound to be answered before it
        // goes. They usually are already (the last one went at the pause); the hub waits for any
        // still on their way.
        private const val STREAM_ACK_WAIT_MS = 250L
        // The hub sends something on a turn's stream at least every 5 s (a keepalive while it
        // thinks). Nothing for this long means the stream is stuck on the way, not that the hub is
        // slow: the car on Dec 2 waited out the old 30 s twice for answers the hub had sent in 3 s.
        internal const val STALL_MS = 12_000L
        // Then the turn's answer is asked for on a new connection (hub turn-results.js), this long.
        internal const val RESULT_WAIT_MS = 20_000L
        internal const val RESULT_POLL_MS = 1_500L
    }

    // A turn's reply stream: the read gives up after STALL_MS of silence instead of 30 s.
    private val turnStreamClient by lazy {
        okHttpClient.newBuilder().readTimeout(STALL_MS, java.util.concurrent.TimeUnit.MILLISECONDS).build()
    }
    // Its own connections, so asking for a stuck turn's answer never reuses a connection that may be
    // stuck the same way (a new request on the same link was answered in 283 ms, Dec 2).
    private val resultClient by lazy {
        okHttpClient.newBuilder().connectionPool(okhttp3.ConnectionPool())
            .readTimeout(5, java.util.concurrent.TimeUnit.SECONDS).build()
    }

    // The turn's sound goes up while he talks over this same client (TurnStream.kt).
    init { TurnStream.client = okHttpClient }

    private val _isConnected = MutableStateFlow(false)
    val isConnected: StateFlow<Boolean> = _isConnected

    // Prevent connection flapping — only flip to disconnected after 3 consecutive failures
    private var consecutiveFailures = 0

    // Whose device this is at the hub. A device paired for a person other than the owner
    // (docs/PEOPLE-PLAN.md) is refused the owner's things (approvals, alerts, Intuition, the
    // device list), so the app does not keep asking for them. Asked again every minute: the
    // owner can take a device back or hand it over at any time.
    @Volatile private var person: Boolean? = null
    @Volatile private var personAskedAt = 0L

    /** False only when the hub has said this device belongs to a person other than the owner. */
    suspend fun ownersDevice(): Boolean {
        val now = android.os.SystemClock.elapsedRealtime()
        if (personAskedAt == 0L || now - personAskedAt > (if (person == null) 5_000L else 60_000L)) {
            personAskedAt = now
            try {
                val r = api.getMe()
                if (r.isSuccessful) person = r.body()?.person == true
            } catch (_: Exception) {}
        }
        return person != true
    }

    suspend fun checkHealth(): Boolean {
        return try {
            val response = api.health()
            if (response.isSuccessful) {
                consecutiveFailures = 0
                _isConnected.value = true
            } else {
                consecutiveFailures++
                if (consecutiveFailures >= 3) {
                    _isConnected.value = false
                }
            }
            response.isSuccessful
        } catch (e: Exception) {
            consecutiveFailures++
            if (consecutiveFailures >= 3) {
                _isConnected.value = false
            }
            false
        }
    }

    suspend fun sendAudio(upload: AudioUpload): Boolean {
        return try {
            api.uploadAudio(upload).isSuccessful
        } catch (e: Exception) {
            Log.e(TAG, "Failed to send audio: ${e.message}")
            false
        }
    }

    suspend fun sendPhoto(upload: PhotoUpload): Boolean {
        return try {
            api.uploadPhoto(upload).isSuccessful
        } catch (e: Exception) {
            Log.e(TAG, "Failed to send photo: ${e.message}")
            false
        }
    }

    suspend fun sendSensor(upload: SensorUpload): Boolean {
        return try {
            api.uploadSensor(upload).isSuccessful
        } catch (e: Exception) {
            Log.e(TAG, "Failed to send sensor data: ${e.message}")
            false
        }
    }

    suspend fun askPan(text: String, intentHint: String? = null): QueryResponse? {
        return try {
            val response = api.query(QueryRequest(text, null, intentHint))
            if (response.isSuccessful) response.body() else null
        } catch (e: Exception) {
            Log.e(TAG, "Query failed: ${e.message}")
            null
        }
    }

    suspend fun analyzeImage(imageBase64: String, question: String): String? = analyzeImageFrom(imageBase64, question)?.description

    /** The hub's answer and what it looked at: "phone_back", "pendant", or "screenshot" when it
     *  answered from the screenshot he just took (board 1262). */
    suspend fun analyzeImageFrom(imageBase64: String, question: String): VisionResponse? {
        return try {
            val response = api.vision(VisionRequest(imageBase64, question,
                bench = if (dev.pan.app.audio.ListenMode.forgetting()) true else null))
            if (response.isSuccessful) {
                response.body()
            } else {
                Log.e(TAG, "Vision API failed: ${response.code()}")
                null
            }
        } catch (e: Exception) {
            Log.e(TAG, "Vision request failed: ${e.message}")
            null
        }
    }

    /**
     * Something that happened on this phone, for Intuition on the hub (board 1262): kind is one of
     * the hub's device-triggers.js kinds ("screenshot", "app_opened"). A screenshot carries its JPEG.
     * Never throws; true when the hub took it.
     */
    suspend fun sendTrigger(kind: String, atMs: Long = System.currentTimeMillis(), image: ByteArray? = null): Boolean = withContext(Dispatchers.IO) {
        try {
            val body = JSONObject().apply {
                put("kind", kind)
                put("at", atMs)
                put("device_id", android.os.Build.MODEL.lowercase().replace(" ", "-"))
                if (image != null) put("image_base64", android.util.Base64.encodeToString(image, android.util.Base64.NO_WRAP))
            }.toString().toRequestBody("application/json".toMediaType())
            val request = Request.Builder()
                .url("${Constants.PLACEHOLDER_BASE_URL}/api/v1/triggers")
                .post(body)
                .build()
            okHttpClient.newCall(request).execute().use { r ->
                if (!r.isSuccessful) Log.w(TAG, "Trigger $kind not taken: HTTP ${r.code}")
                r.isSuccessful
            }
        } catch (e: Exception) {
            Log.w(TAG, "Trigger $kind failed: ${e.message}")
            false
        }
    }

    /** New messages from his other apps (board 1367, MessageListener): true when the hub took them. */
    suspend fun sendMessages(batch: List<dev.pan.app.service.MessagePick.Msg>): Boolean = withContext(Dispatchers.IO) {
        try {
            val list = org.json.JSONArray()
            for (m in batch) list.put(JSONObject().apply {
                put("app", m.app); put("app_name", m.appName); put("conversation", m.conversation)
                put("sender", m.sender); put("text", m.text); put("at", m.at); put("group", m.group)
            })
            val body = JSONObject().apply {
                put("device_id", android.os.Build.MODEL.lowercase().replace(" ", "-"))
                put("messages", list)
            }.toString().toRequestBody("application/json".toMediaType())
            val request = Request.Builder().url("${Constants.PLACEHOLDER_BASE_URL}/api/v1/messages/in").post(body).build()
            okHttpClient.newCall(request).execute().use { r ->
                if (!r.isSuccessful) Log.w(TAG, "Messages not taken: HTTP ${r.code}")
                r.isSuccessful
            }
        } catch (e: Exception) {
            Log.w(TAG, "Messages not sent: ${e.message}")
            false
        }
    }

    /** The look was at a screenshot the hub already keeps: only the finished turn goes up, no picture. */
    suspend fun recordScreenshotTurn(caption: String, question: String) = withContext(Dispatchers.IO) {
        if (dev.pan.app.audio.ListenMode.forgetting()) return@withContext
        try {
            val body = JSONObject().apply {
                put("source", "screenshot")
                put("caption", caption)
                put("question", question)
                put("device_id", android.os.Build.MODEL.lowercase().replace(" ", "-"))
            }.toString().toRequestBody("application/json".toMediaType())
            val request = Request.Builder().url("${Constants.PLACEHOLDER_BASE_URL}/api/v1/capture").post(body).build()
            okHttpClient.newCall(request).execute().use { r -> if (!r.isSuccessful) Log.w("Capture", "Screenshot turn not kept: ${r.code}") }
        } catch (e: Exception) {
            Log.w("Capture", "Screenshot turn not kept: ${e.message}")
        }
    }

    /**
     * Capture pipe — upload the actual photo bytes (not just the spoken
     * description) so the IMAGE reaches the desktop: POSTs base64 JSON to
     * /api/v1/capture, which writes public/captures/cap_<ts>.jpg and posts an
     * image message to the Π thread. Best-effort: catch + log, never throw —
     * a failed upload must not delay or break the voice reply.
     */
    suspend fun uploadCapture(imageBytes: ByteArray, caption: String?, question: String?, onDevice: Boolean = false) = withContext(Dispatchers.IO) {
        // Don't remember: the photo and its answer are not kept anywhere.
        if (dev.pan.app.audio.ListenMode.forgetting()) return@withContext
        try {
            val deviceId = android.os.Build.MODEL.lowercase().replace(" ", "-")
            val base64 = android.util.Base64.encodeToString(imageBytes, android.util.Base64.NO_WRAP)
            val body = JSONObject().apply {
                put("image_base64", base64)
                if (!caption.isNullOrBlank()) put("caption", caption)
                if (!question.isNullOrBlank()) put("question", question)
                put("device_id", deviceId)
                // Tells the server this was analyzed on-device (Nano), so it writes
                // the VisionAnalysis memory event that /vision would have written.
                put("on_device", onDevice)
            }.toString().toRequestBody("application/json".toMediaType())

            // Same base-URL machinery as the streaming calls — the OkHttp
            // interceptor rewrites to Tailscale when active.
            val request = Request.Builder()
                .url("${Constants.PLACEHOLDER_BASE_URL}/api/v1/capture")
                .post(body)
                .build()

            okHttpClient.newCall(request).execute().use { response ->
                if (!response.isSuccessful) {
                    Log.w("Capture", "Upload failed: ${response.code}")
                }
            }
        } catch (e: Exception) {
            Log.w("Capture", "Upload failed: ${e.message}")
        }
    }

    /**
     * Slack bridge reply — POST {channelId, text} to /api/v1/slack/reply.
     * The hub relays it to the scoped work-pc client which posts it to Slack
     * as the user. Raw-OkHttp style (same as uploadCapture) so the OkHttp
     * interceptor rewrites the base URL to Tailscale when active. Returns true
     * only when the hub reports the reply was accepted (HTTP 2xx + {ok:true}).
     */
    suspend fun sendSlackReply(channelId: String, text: String): Boolean = withContext(Dispatchers.IO) {
        try {
            val body = JSONObject().apply {
                put("channelId", channelId)
                put("text", text)
            }.toString().toRequestBody("application/json".toMediaType())

            val request = Request.Builder()
                .url("${Constants.PLACEHOLDER_BASE_URL}/api/v1/slack/reply")
                .post(body)
                .build()

            okHttpClient.newCall(request).execute().use { response ->
                if (!response.isSuccessful) {
                    Log.w(TAG, "Slack reply failed: HTTP ${response.code}")
                    return@withContext false
                }
                val ok = try {
                    JSONObject(response.body?.string() ?: "{}").optBoolean("ok", true)
                } catch (_: Exception) { true }
                ok
            }
        } catch (e: Exception) {
            Log.e(TAG, "Slack reply failed: ${e.message}")
            false
        }
    }

    // The stream of a call's sound stays open for as long as the call: no read timeout.
    private val streamClient by lazy { okHttpClient.newBuilder().readTimeout(0, java.util.concurrent.TimeUnit.MILLISECONDS).build() }

    /** A piece of this device's microphone sound for the call its person is on (CallAudio). -> the status, 0 when the hub cannot be reached */
    suspend fun voiceSend(sound: ByteArray, opus: Boolean = false): Pair<Int, Boolean?> = withContext(Dispatchers.IO) {
        try {
            val request = Request.Builder().url("${Constants.PLACEHOLDER_BASE_URL}/api/v1/people/voice" + if (opus) "?c=1" else "")
                .post(sound.toRequestBody("application/octet-stream".toMediaType())).build()
            okHttpClient.newCall(request).execute().use { r ->
                // Can every device listening play Opus? 204: yes, and the piece went. Otherwise the hub says in its answer.
                val text = if (r.code == 200) r.body?.string() ?: "" else ""
                r.code to when {
                    r.code == 204 -> true
                    text.contains("\"opus\":true") -> true
                    text.contains("\"opus\":false") -> false
                    else -> null
                }
            }
        } catch (e: Exception) { 0 to null }
    }

    /** The others' sound in the call, as one open stream. The caller reads it and closes it. Blocking: call it off the main thread. */
    fun voiceStream(): okhttp3.Response? = try {
        // The same path as the sound out (one rule on the hub's list for a person's device). listen=2: this app plays Opus as well as mu-law.
        streamClient.newCall(Request.Builder().url("${Constants.PLACEHOLDER_BASE_URL}/api/v1/people/voice?listen=2")
            .post(ByteArray(0).toRequestBody("application/octet-stream".toMediaType())).build()).execute()
    } catch (e: Exception) { null }

    /**
     * A plain JSON call to the hub: the status and the body, or null when the hub cannot be reached.
     * For the few screens that only show what the hub decides (People, in Settings).
     */
    suspend fun hubJson(method: String, path: String, body: JSONObject? = null): Pair<Int, JSONObject>? = withContext(Dispatchers.IO) {
        try {
            val json = (body ?: JSONObject()).toString().toRequestBody("application/json".toMediaType())
            val request = Request.Builder().url("${Constants.PLACEHOLDER_BASE_URL}$path")
                .apply { if (method == "GET") get() else method(method, json) }.build()
            okHttpClient.newCall(request).execute().use { response ->
                val text = response.body?.string() ?: ""
                response.code to (runCatching { JSONObject(text) }.getOrNull() ?: JSONObject())
            }
        } catch (e: Exception) {
            Log.w(TAG, "$method $path failed: ${e.message}")
            null
        }
    }

    /**
     * One file from the hub into [dest], streamed (the phone's own small model, board 1153: some
     * hundreds of MB). Written to a .part file and moved into place only when whole. Blocking IO.
     */
    suspend fun hubDownload(path: String, dest: java.io.File): Boolean = withContext(Dispatchers.IO) {
        val part = java.io.File(dest.parentFile, dest.name + ".part")
        try {
            val client = okHttpClient.newBuilder().readTimeout(java.time.Duration.ofSeconds(60)).callTimeout(java.time.Duration.ofMinutes(30)).build()
            client.newCall(Request.Builder().url("${Constants.PLACEHOLDER_BASE_URL}$path").get().build()).execute().use { r ->
                if (!r.isSuccessful) return@withContext false
                part.outputStream().use { out -> r.body?.byteStream()?.copyTo(out, 1 shl 16) ?: return@withContext false }
            }
            dest.delete()
            part.renameTo(dest)
        } catch (e: Exception) {
            Log.w(TAG, "Download $path failed: ${e.message}")
            part.delete()
            false
        }
    }

    /**
     * A line in [src] put into [tgt] by the hub (POST /api/v1/translate, peer-translate.js): its own
     * translator first, the smart model only when that has nothing. Null when neither can.
     */
    suspend fun translateText(text: String, src: String, tgt: String): String? {
        val r = hubJson("POST", "/api/v1/translate", JSONObject().put("text", text).put("src", src).put("tgt", tgt)) ?: return null
        return r.second.optString("text").takeIf { r.first == 200 && r.second.optBoolean("ok") && it.isNotBlank() }
    }

    /**
     * How a line in another script is said: Latin letters for the whole line and, word by word, the
     * reading and a short meaning. The hub works it out (reading.js); null when it has no reader
     * for the language or cannot be reached.
     */
    suspend fun reading(text: String, lang: String): JSONObject? = withContext(Dispatchers.IO) {
        try {
            val body = JSONObject().apply { put("text", text); put("lang", lang) }
                .toString().toRequestBody("application/json".toMediaType())
            val request = Request.Builder().url("${Constants.PLACEHOLDER_BASE_URL}/api/v1/reading").post(body).build()
            okHttpClient.newCall(request).execute().use { response ->
                if (!response.isSuccessful) return@withContext null
                JSONObject(response.body?.string() ?: "{}").takeIf { it.optBoolean("ok") }
            }
        } catch (e: Exception) {
            Log.w(TAG, "Reading failed: ${e.message}")
            null
        }
    }

    suspend fun recall(text: String): String? {
        return try {
            val response = api.recall(QueryRequest(text))
            if (response.isSuccessful) response.body()?.response_text else null
        } catch (e: Exception) {
            Log.e(TAG, "Recall failed: ${e.message}")
            null
        }
    }

    suspend fun searchConversations(query: String, limit: Int = 5): List<dev.pan.app.network.dto.ConversationItem> {
        return try {
            val response = api.searchConversations(query, limit)
            if (response.isSuccessful) response.body()?.conversations ?: emptyList()
            else emptyList()
        } catch (e: Exception) {
            Log.e(TAG, "Conversation search failed: ${e.message}")
            emptyList()
        }
    }

    suspend fun sendTerminalCommand(text: String, sessionId: String? = null): Boolean {
        return try {
            val response = api.sendTerminalCommand(TerminalSendRequest(text, sessionId))
            response.isSuccessful && (response.body()?.ok == true)
        } catch (e: Exception) {
            Log.e(TAG, "Terminal send failed: ${e.message}")
            false
        }
    }

    suspend fun registerDevice(deviceId: String, deviceName: String): Boolean {
        // A person's device is known to the hub by its PAN Link key: it has nothing to register,
        // and the hub refuses it.
        if (!ownersDevice()) return true
        return try {
            val resp = api.registerDevice(
                dev.pan.app.network.dto.DeviceRegisterRequest(
                    device_id = deviceId,
                    device_name = deviceName,
                    device_type = "phone",
                    user_id = android.os.Build.MODEL  // placeholder — replaced by org login later
                )
            )
            resp.isSuccessful
        } catch (e: Exception) {
            Log.e(TAG, "Device registration failed: ${e.message}")
            false
        }
    }

    suspend fun askPanWithContext(
        text: String, intentHint: String?, conversationHistory: String,
        sensors: Map<String, Any?>? = null
    ): QueryResponse? {
        return try {
            val sensorJson = if (sensors != null && sensors.isNotEmpty()) {
                org.json.JSONObject(sensors).toString()
            } else null
            val response = api.query(QueryRequest(text, conversationHistory, intentHint, sensorJson))
            if (response.isSuccessful) response.body() else null
        } catch (e: Exception) {
            Log.e(TAG, "Query failed: ${e.message}")
            null
        }
    }

    /**
     * Streaming query — calls /api/v1/query/stream via SSE.
     * Invokes [onChunk] for each text chunk as it arrives, so TTS can start
     * speaking the first sentence while the rest is still generating.
     * Returns the final QueryResponse (intent, actions, etc.) when stream ends.
     */
    /** Streaming recall — FTS5 DB search + Cerebras, SSE so phone speaks immediately. */
    suspend fun recallStream(
        text: String,
        onChunk: (String) -> Unit
    ): String? = withContext(Dispatchers.IO) {
        try {
            val body = JSONObject().apply { put("text", text) }
                .toString().toRequestBody("application/json".toMediaType())

            val request = Request.Builder()
                .url("${Constants.PLACEHOLDER_BASE_URL}/api/v1/recall/stream")
                .post(body)
                .addHeader("Accept", "text/event-stream")
                .build()

            val response = okHttpClient.newCall(request).execute()
            if (!response.isSuccessful) {
                Log.e(TAG, "Recall stream failed: ${response.code}")
                return@withContext null
            }

            val source = response.body?.source() ?: return@withContext null
            val fullText = StringBuilder()

            while (!source.exhausted()) {
                val line = source.readUtf8Line() ?: break
                if (!line.startsWith("data: ")) continue
                val data = line.removePrefix("data: ").trim()
                if (data.isEmpty()) continue
                try {
                    val json = JSONObject(data)
                    when (json.optString("type")) {
                        "chunk" -> {
                            val chunk = json.optString("text", "")
                            if (chunk.isNotEmpty()) { fullText.append(chunk); onChunk(chunk) }
                        }
                        "done" -> break
                    }
                } catch (e: Exception) { Log.w(TAG, "Recall SSE parse: ${e.message}") }
            }

            response.body?.close()
            fullText.toString().ifEmpty { null }
        } catch (e: Exception) {
            Log.e(TAG, "Recall stream failed: ${e.message}")
            null
        }
    }

    /** His turn is coming: the hub reads this history now, and the turn only reads his words. */
    fun warm(conversationHistory: String, bench: Boolean) {
        val body = JSONObject().apply {
            if (bench) put("bench", true)
            if (conversationHistory.isNotEmpty()) put("context", conversationHistory)
        }.toString().toRequestBody("application/json".toMediaType())
        val request = Request.Builder()
            .url("${Constants.PLACEHOLDER_BASE_URL}/api/v1/voice/warm")
            .post(body)
            .build()
        okHttpClient.newCall(request).enqueue(object : okhttp3.Callback {
            override fun onFailure(call: okhttp3.Call, e: java.io.IOException) {}
            override fun onResponse(call: okhttp3.Call, response: okhttp3.Response) { response.close() }
        })
    }

    /**
     * A car screen too slow to speak hands a line to the phone in the car (service/src/car-seat.js
     * 'split'). [done] gets true when the hub took it, false when the screen must say it itself.
     */
    fun postCarSay(deviceId: String, text: String, done: (Boolean) -> Unit) {
        val body = JSONObject().put("text", text).put("device_id", deviceId).toString().toRequestBody("application/json".toMediaType())
        val request = Request.Builder()
            .url("${Constants.PLACEHOLDER_BASE_URL}/api/v1/car/say?device_id=${java.net.URLEncoder.encode(deviceId, "UTF-8")}")
            .post(body)
            .build()
        okHttpClient.newCall(request).enqueue(object : okhttp3.Callback {
            override fun onFailure(call: okhttp3.Call, e: java.io.IOException) { done(false) }
            override fun onResponse(call: okhttp3.Call, response: okhttp3.Response) { val ok = response.isSuccessful; response.close(); done(ok) }
        })
    }

    /** Tell the hub this device's listening mode (normal, listen, name, mute) when the button changes it. */
    fun postListenMode(mode: String) {
        val body = JSONObject().put("mode", mode).toString().toRequestBody("application/json".toMediaType())
        val request = Request.Builder()
            .url("${Constants.PLACEHOLDER_BASE_URL}/api/v1/listen-mode")
            .post(body)
            .build()
        okHttpClient.newCall(request).enqueue(object : okhttp3.Callback {
            override fun onFailure(call: okhttp3.Call, e: java.io.IOException) {}
            override fun onResponse(call: okhttp3.Call, response: okhttp3.Response) { response.close() }
        })
    }

    suspend fun askPanStream(
        text: String,
        conversationHistory: String = "",
        sensorJson: String? = null,
        canCamera: Boolean = false,
        audio: ShortArray? = null,
        audioStream: TurnStream.Ticket? = null,
        bench: Boolean = false,
        unfinished: Boolean = false,
        tentative: Boolean = false,
        sincePanMs: Long? = null,
        addressed: Boolean = false,
        musicPlaying: Boolean = false,
        otherAssistant: String? = null,
        listenMode: String? = null,
        modeWords: JSONObject? = null,
        personality: String = dev.pan.app.util.Personality.forTurn(),
        // This turn's own name (the hub keeps its answer under it, turn-results.js). Given by the
        // caller so a later line joined to this one can name it (board 1309).
        turnKey: String = java.util.UUID.randomUUID().toString(),
        // The turn whose line this one carries (the carry-on joined it): the hub drops that one's
        // unspoken answer instead of answering the same words twice (hub turn-join.js, board 1309).
        joinsTurn: String? = null,
        onListenMode: ((String) -> Unit)? = null,
        onCall: ((okhttp3.Call) -> Unit)? = null,
        onHeard: ((String) -> Unit)? = null,
        onInterpreting: (() -> Unit)? = null,
        onInterpreter: ((String?) -> Unit)? = null,
        onLineLang: ((String) -> Unit)? = null,
        onSent: ((bytes: Long, ms: Long) -> Unit)? = null,
        onChunk: (String) -> Unit
    ): QueryResponse? = withContext(Dispatchers.IO) {
        try {
            // The sound already went up while he talked (TurnStream.kt): the turn names it. Not for a
            // bench turn, and not when a piece of it failed: then the sound goes with the turn.
            var streamed = audioStream != null && !bench && audio != null && audio.isNotEmpty() &&
                audioStream.allUp(STREAM_ACK_WAIT_MS)
            if (audioStream != null && !streamed) TurnStream.drop(audioStream)
            // This turn's own name (turnKey): if the reply stream gets stuck, the hub gives its answer again under it.
            fun body(streamed: Boolean) = JSONObject().apply {
                put("text", text)
                put("turn_key", turnKey)
                if (!joinsTurn.isNullOrBlank()) put("joins_turn", joinsTurn)
                // This app keeps the opening of a line open for the rest (TurnRules.waitsForMore, board 1310).
                put("waits_for_more", true)
                // What this phone sent, for the minute it signs (security/DeviceProof.kt, board 1245).
                if (!bench) dev.pan.app.security.DeviceProof.noteTurn(turnKey, text)
                // The device's ear wrote no words for this sound: the hub listens (stt/SttEngine.kt UNHEARD).
                if (text == dev.pan.app.stt.UNHEARD) put("words_unheard", true)
                // Conversation benchmark turn: the hub answers it the same way and
                // persists nothing (service/src/bench-context.js).
                if (bench) put("bench", true)
                // He stopped mid-sentence (SttEngine.turnUnfinished): maybe searching for a word.
                if (unfinished) put("unfinished", true)
                // A no-words clip while a question waits (audio/TurnRules.kt): the hub must not cancel
                // the waiting turn for it unless it turns out to be real words for ΠAN.
                if (tentative) put("tentative", true)
                // The assistant button was pressed: this line is for ΠAN (router.js addressed_now).
                if (addressed) put("addressed_now", true)
                // Music is playing on this device: the hub answers only lines that name PAN.
                if (musicPlaying) put("media_playing", true)
                // Another voice assistant's app is in front (board 1061): he is talking to it, so the hub
                // answers only lines that name ΠAN or follow the assistant button.
                if (otherAssistant != null) put("other_assistant", otherAssistant)
                // The listening mode and the person's own words for it (hub listen-mode.js).
                if (listenMode != null) put("listen_mode", listenMode)
                if (modeWords != null) put("mode_words", modeWords)
                // How ΠAN talks on this device (util/Personality.kt), every turn; "" means turned off.
                // The hub uses it for this turn instead of its own global setting.
                put("personality", personality)
                // This device's own name for ΠAN (util/PanName.kt); "" means ΠAN. The hub reads it as "Pan".
                put("pan_name", dev.pan.app.util.PanName.name)
                // How long ago PAN last stopped talking: inside 45 s this line is part of a talk.
                if (sincePanMs != null) put("since_pan_ms", sincePanMs)
                if (conversationHistory.isNotEmpty()) put("context", conversationHistory)
                if (sensorJson != null) put("sensors", sensorJson)
                if (canCamera) put("can_camera", true)
                // 0.5.104+: this screen can show a turn's full details (hub screen-report.js, board 1230).
                put("can_report", true)
                // The turn's audio: the hub transcribes it again with a bigger model and
                // answers what that heard (hub-asr.js). 16kHz PCM16 little-endian.
                // Sent as G.711 mu-law, half the bytes (Nov 14: on his 4G hotspot the upload was most
                // of the wait). The hub turns it back into PCM16; its speech model heard 28 of 30 test
                // lines the same both ways (the two that differed were Spanish and Japanese, garbled both ways).
                // The silence before he starts, after he stops and inside long pauses stays on the phone
                // (util/TrimSilence.kt, Dec 1: 39% of the sound sent was silence).
                // Streamed (board 1193): the hub has the sound already and usually heard it already.
                if (streamed && audioStream != null) {
                    put("audio_stream_id", audioStream.id)
                    put("audio_stream_chunks", audioStream.chunks)
                } else if (audio != null && audio.isNotEmpty()) {
                    val sound = dev.pan.app.util.TrimSilence.trim(audio)
                    put("audio_ulaw", android.util.Base64.encodeToString(dev.pan.app.util.Ulaw.encode(sound), android.util.Base64.NO_WRAP))
                }
            }.toString().toRequestBody("application/json".toMediaType())

            // Build against default URL — the OkHttp interceptor will rewrite to Tailscale if active
            fun request(body: okhttp3.RequestBody) = Request.Builder()
                .url("${Constants.PLACEHOLDER_BASE_URL}/api/v1/query/stream")
                .post(body)
                .addHeader("Accept", "text/event-stream")
                .build()

            var sent = body(streamed)
            var call = turnStreamClient.newCall(request(sent))
            onCall?.invoke(call)
            // The hub starts its answer the moment the whole request is in (it sends the stream's
            // headers before doing anything else), so this is how long the turn took to go up and
            // the first byte to come back: the part of the wait that is the network, not the hub.
            val sentAt = android.os.SystemClock.elapsedRealtime()
            // The words of the reply that came in (not the "one moment" filler), so an answer fetched
            // after a stall only adds what is missing.
            val streamedWords = StringBuilder()
            // Nothing came for STALL_MS (the stream is stuck on the way, Dec 2): the hub's answer is asked
            // for on a new connection. Not when this turn was cancelled here.
            suspend fun afterStall(e: java.io.IOException, sawHeaders: Boolean): QueryResponse? {
                // Report 158 (Dec 8): a stream cut after the hub began (not only a stall) lost an
                // answer the hub had; it showed only later by talk sync. Asked for here too.
                if (call.isCanceled() || (e !is java.io.InterruptedIOException && !sawHeaders)) throw e
                Log.w(TAG, "Turn stream stuck (${if (sawHeaders) "after the hub began" else "no answer yet"}): asking for the turn's answer")
                val got = fetchTurnResult(turnKey) ?: return null
                val said = got.response_text.trim()
                val before = streamedWords.toString().trim()
                if (before.isNotEmpty() && said.startsWith(before) && said.length > before.length) onChunk(said.substring(before.length))
                return got
            }
            var response = try { call.execute() } catch (e: java.io.IOException) { return@withContext afterStall(e, false) }
            // The hub does not have the whole stream (a restart, a lost piece): send the sound now.
            if (streamed && response.code == 409) {
                response.close()
                Log.w(TAG, "Hub does not have the streamed sound: sending it with the turn")
                streamed = false
                sent = body(false)
                call = turnStreamClient.newCall(request(sent))
                onCall?.invoke(call)
                response = try { call.execute() } catch (e: java.io.IOException) { return@withContext afterStall(e, false) }
            }
            onSent?.invoke(sent.contentLength(), android.os.SystemClock.elapsedRealtime() - sentAt)
            if (!response.isSuccessful) {
                Log.e(TAG, "Stream request failed: ${response.code}")
                response.close()
                // A 5xx on the way (the link's proxy, a Craft swap) may come after the hub took the turn.
                return@withContext if (response.code >= 500 && !call.isCanceled()) fetchTurnResult(turnKey) else null
            }

            val source = response.body?.source() ?: return@withContext null
            var finalResult: QueryResponse? = null

            try {
                while (!source.exhausted()) {
                    val line = source.readUtf8Line() ?: break
                    if (!line.startsWith("data: ")) continue
                    val data = line.removePrefix("data: ").trim()
                    if (data.isEmpty()) continue

                    try {
                        val json = JSONObject(data)
                        when (json.optString("type")) {
                            "chunk" -> {
                                val chunk = json.optString("text", "")
                                if (chunk.isNotEmpty()) onChunk(chunk)
                                if (!json.optBoolean("filler", false)) streamedWords.append(chunk)
                            }
                            "heard" -> {
                                val heard = json.optString("text", "")
                                if (heard.isNotEmpty()) onHeard?.invoke(heard)
                            }
                            // The hub's voice ID for this line, for Home's top line (VoiceStatus).
                            "voice" -> dev.pan.app.audio.VoiceStatus.scored(
                                json.optDouble("likeness", 0.0).toFloat(), json.optString("verdict", "unsure"))
                            // Sent before any chunk while he has PAN interpreting.
                            "interpreting" -> onInterpreting?.invoke()
                            // Before the chunks of an interpreted reply: the language it is in (hub of 2026-11-18 on).
                            "line_lang" -> json.optString("lang", "").takeIf { it.isNotBlank() }?.let { onLineLang?.invoke(it) }
                            // The hub changed the listening mode (a mode command it heard), before any chunk.
                            "listen_mode" -> json.optString("mode", "").takeIf { it.isNotBlank() }?.let { onListenMode?.invoke(it) }
                            // After the reply: whether he has PAN interpreting now, and into what.
                            "interpreter" -> onInterpreter?.invoke(json.optString("lang", "").ifBlank { null })
                            "ambient" -> {
                                // #462: server flagged this as ambient — silently drop, no TTS.
                                // Final 'done' will follow with empty response; we tag intent=ambient
                                // here so caller can short-circuit even if 'done' is missed.
                                finalResult = QueryResponse(
                                    response_text = "",
                                    intent = "ambient",
                                    route = "ambient",
                                    query = null,
                                    actions = emptyList()
                                )
                            }
                            "done" -> {
                                val result = json.optJSONObject("result")
                                if (result != null) finalResult = doneResponse(result)
                                // A report for the screen may follow a few seconds after (board 1230).
                                ReportWatch.expect(android.os.SystemClock.elapsedRealtime())
                                break
                            }
                        }
                    } catch (e: Exception) {
                        Log.w(TAG, "SSE parse error: ${e.message}")
                    }
                }
            } catch (e: java.io.IOException) {
                // A stall after an "ambient" note still has its answer: nothing to say. The stuck
                // stream stays open while the answer is fetched: the hub ends a turn whose device hung up.
                return@withContext try { finalResult ?: afterStall(e, true) } finally { response.body?.close() }
            }

            response.body?.close()
            // The stream ended with no done event (report 158: "Stream returned null/empty" while the
            // hub had answered): the hub's kept answer for this turn, if it has one.
            if (finalResult == null && !call.isCanceled()) {
                Log.w(TAG, "Turn stream ended with no answer: asking for the turn's answer")
                finalResult = fetchTurnResult(turnKey)?.also { got ->
                    val said = got.response_text.trim()
                    val before = streamedWords.toString().trim()
                    // As after a stall: only the missing end streams; a reply with nothing streamed is said from the done.
                    if (before.isNotEmpty() && said.length > before.length && said.startsWith(before)) onChunk(said.substring(before.length))
                }
            }
            finalResult
        } catch (e: Exception) {
            Log.e(TAG, "Stream failed: ${e.message}")
            null
        }
    }

    /** The done event's result as a [QueryResponse]. */
    private fun doneResponse(result: JSONObject) = QueryResponse(
        response_text = result.optString("response", ""),
        intent = result.optString("intent", "query"),
        route = result.optString("intent", null),
        query = result.optString("query", null),
        // What the hub wants this device to do with the reply (the navigate
        // action for "take me to <place>", hub of Nov 28 on). Before 0.5.68 they were always dropped.
        actions = actionsOf(result),
        addressed = if (result.has("addressed") && !result.isNull("addressed")) result.optDouble("addressed") else null,
        hold_ms = result.optLong("hold_ms", 0L),
        asks_yes = result.optBoolean("asks_yes", false),
        held_back = result.optBoolean("held_back", false),
        camera = result.optBoolean("camera", false),
        mute = result.optBoolean("mute", false),
        listen_mode = result.optString("listen_mode", "").ifBlank { null },
        reason = result.optString("reason", "").ifBlank {
            if (result.optBoolean("to_claude", false)) "dictating" else null
        },
        timing = result.optJSONObject("timing")?.toString()
    )

    /**
     * A turn's answer from the hub after its reply stream got stuck (hub turn-results.js), on a new
     * connection: polled while the hub says the turn is still running, for up to RESULT_WAIT_MS.
     * Null when the hub never had the turn, does not keep answers (an older hub), or cannot be reached.
     */
    private suspend fun fetchTurnResult(turnKey: String): QueryResponse? {
        resultClient.connectionPool.evictAll()
        val until = android.os.SystemClock.elapsedRealtime() + RESULT_WAIT_MS
        while (android.os.SystemClock.elapsedRealtime() < until) {
            val req = Request.Builder()
                .url("${Constants.PLACEHOLDER_BASE_URL}/api/v1/query/stream/result?key=${java.net.URLEncoder.encode(turnKey, "UTF-8")}")
                .get().build()
            val (kind, result) = try {
                resultClient.newCall(req).execute().use { r ->
                    val body = runCatching { JSONObject(r.body?.string() ?: "{}") }.getOrNull()
                    TurnResult.kind(r.code, body?.optString("state")) to body?.optJSONObject("done")?.optJSONObject("result")
                }
            } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {
                Log.w(TAG, "Turn answer fetch failed: ${e.message}")
                TurnResult.Kind.RETRY to null   // the link may be back in a moment
            }
            when (kind) {
                TurnResult.Kind.DONE -> {
                    Log.i(TAG, "Turn answer fetched after the stream got stuck")
                    // Cancelled is no answer: the hub may have ended it because the stream closed.
                    return result?.let { doneResponse(it) }?.takeIf { it.intent != "cancelled" }
                }
                TurnResult.Kind.STOP -> return null
                TurnResult.Kind.RUNNING, TurnResult.Kind.RETRY -> kotlinx.coroutines.delay(RESULT_POLL_MS)
            }
        }
        return null
    }

    /** The done event's actions array as [Action]s; empty when there is none or it is broken. */
    private fun actionsOf(result: JSONObject): List<Action> {
        val arr = result.optJSONArray("actions") ?: return emptyList()
        return (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            val type = o.optString("type", "").ifBlank { return@mapNotNull null }
            val args = o.optJSONObject("args")?.let { a -> a.keys().asSequence().associateWith { k -> a.optString(k) } }
            Action(
                target = o.optString("target", "device"),
                device_id = o.optString("device_id", "").ifBlank { null },
                device_type = o.optString("device_type", "").ifBlank { null },
                type = type,
                args = args,
            )
        }
    }
}
