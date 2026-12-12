package dev.pan.app.data

import com.google.gson.Gson
import dev.pan.app.data.dao.*
import dev.pan.app.data.entity.*
import dev.pan.app.debug.TestAudio
import dev.pan.app.network.dto.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import javax.inject.Inject
import javax.inject.Singleton

@Singleton
class DataRepository @Inject constructor(
    private val pendingUploadDao: PendingUploadDao,
    private val conversationDao: ConversationDao,
    private val settingsDao: SettingsDao
) {
    private val gson = Gson()
    // His line's detail is written from two coroutines of one turn (the hub's turn id, the ignored
    // mark): one at a time, so neither write drops the other.
    private val lineDetailLock = Mutex()

    // Pending uploads
    suspend fun queueAudioUpload(upload: AudioUpload) {
        // Benchmark speech is a recording, not him (TestAudio.kt). Don't remember keeps nothing.
        if (TestAudio.active || dev.pan.app.audio.ListenMode.forgetting()) return
        pendingUploadDao.insert(PendingUploadEntity(
            type = "audio",
            payload = gson.toJson(upload)
        ))
    }

    suspend fun queuePhotoUpload(upload: PhotoUpload) {
        pendingUploadDao.insert(PendingUploadEntity(
            type = "photo",
            payload = gson.toJson(upload)
        ))
    }

    suspend fun queueSensorUpload(upload: SensorUpload) {
        pendingUploadDao.insert(PendingUploadEntity(
            type = "sensor",
            payload = gson.toJson(upload)
        ))
    }

    suspend fun getPendingUploads(): List<PendingUploadEntity> = pendingUploadDao.getPending()
    suspend fun markSynced(id: Long) = pendingUploadDao.markSynced(id)
    fun pendingCount() = pendingUploadDao.pendingCount()

    // Audio segments from mic capture
    suspend fun saveAudioSegment(samples: ShortArray) {
        // For now, queue a placeholder. STT will process this into a transcript.
        val upload = AudioUpload(
            transcript = "[raw_audio:${samples.size}_samples]",
            timestamp = System.currentTimeMillis(),
            duration_ms = (samples.size * 1000L) / 16000
        )
        queueAudioUpload(upload)
    }

    // Conversations
    /** Both return the new row's id, or -1 when nothing was stored. */
    suspend fun addUserMessage(text: String): Long {
        if (TestAudio.active || dev.pan.app.audio.ListenMode.forgetting()) return -1
        return conversationDao.insert(ConversationEntity(role = "user", text = text))
    }

    suspend fun addPanResponse(text: String, photo: String? = null, ms: Long? = null, detail: String? = null): Long {
        if (TestAudio.active || dev.pan.app.audio.ListenMode.forgetting()) return -1
        // A reply filled in from the hub (talk/TalkSync.kt) while its own stream was stuck: this copy wins.
        runCatching { conversationDao.dropSyncedPan(text, System.currentTimeMillis() - 5 * 60_000L) }
        return conversationDao.insert(ConversationEntity(role = "pan", text = text, photo = photo, ms = ms, detail = detail))
    }

    suspend fun setLineDetail(id: Long, detail: String) = conversationDao.setDetail(id, detail)

    /** A line's detail as stored now, so something added later does not drop what is there. */
    suspend fun lineDetail(id: Long): String? = conversationDao.detailOf(id)

    /**
     * The hub's id for the turn goes on his line too (app 0.5.73), so Home can show the turn's topic
     * on his words as well as on ΠAN's reply. The newest line with the phone's or the hub's words.
     */
    suspend fun setUserLineTurn(rough: String, heard: String, turn: String) = lineDetailLock.withLock {
        // Nothing was stored for such a turn: an older line with the same words keeps its own turn.
        if (turn.isBlank() || TestAudio.active || dev.pan.app.audio.ListenMode.forgetting()) return@withLock
        val line = conversationDao.newestUserLine(rough, heard) ?: return@withLock
        val d = runCatching { org.json.JSONObject(line.detail ?: "{}") }.getOrElse { org.json.JSONObject() }
        if (d.optString("turn") == turn) return@withLock
        d.put("turn", turn)
        conversationDao.setDetail(line.id, d.toString())
    }

    /**
     * ΠAN left this line alone (room talk, another voice, music, under the bar; board 1312): it stays
     * in the store and in the history, and Home folds it into "n ignored" with why. By the phone's
     * words or the hub's, whichever the line holds now.
     */
    suspend fun markUserLineIgnored(rough: String, heard: String, why: String) = lineDetailLock.withLock {
        if (TestAudio.active || dev.pan.app.audio.ListenMode.forgetting()) return@withLock
        val line = conversationDao.newestUserLine(rough, heard) ?: return@withLock
        val d = runCatching { org.json.JSONObject(line.detail ?: "{}") }.getOrElse { org.json.JSONObject() }
        d.put("ignored", why)
        conversationDao.setDetail(line.id, d.toString())
    }

    suspend fun correctUserLine(rough: String, better: String) {
        if (dev.pan.app.audio.ListenMode.forgetting()) return
        if (rough != better && better.isNotBlank()) conversationDao.correctUserLine(rough, better)
    }

    suspend fun dropUserLine(text: String) {
        conversationDao.dropNoteAfterUserLine(text)
        conversationDao.dropUserLine(text)
    }

    /** A line that was nothing (noise, ΠAN's own echo): gone, by the phone's words or the hub's. */
    suspend fun dropUserLine(rough: String, heard: String) = conversationDao.dropUserLineEither(rough, heard)

    /**
     * A turn's full details for the screen (hub screen-report.js, board 1230): shown as a card under
     * ΠAN's spoken line. Kept like the talk, not in a "don't remember" stretch.
     */
    suspend fun addReport(md: String, turn: String?): Long {
        if (md.isBlank() || TestAudio.active || dev.pan.app.audio.ListenMode.forgetting()) return -1
        val detail = turn?.takeIf { it.isNotBlank() }?.let { org.json.JSONObject().put("turn", it).toString() }
        return conversationDao.insert(ConversationEntity(role = "report", text = md, detail = detail))
    }

    /**
     * A file from one of his computers, already downloaded to [file] (board 1297, hub computer_show):
     * shown under ΠAN's line as a picture or a card that opens it. Kept like the talk.
     */
    suspend fun addShown(name: String, file: String, mime: String, turn: String?): Long {
        if (TestAudio.active || dev.pan.app.audio.ListenMode.forgetting()) return -1
        val detail = org.json.JSONObject().put("file", file).put("mime", mime).apply { if (!turn.isNullOrBlank()) put("turn", turn) }.toString()
        return conversationDao.insert(ConversationEntity(role = "shown", text = name, detail = detail))
    }

    // One talk across his devices (talk/TalkSync.kt, board 1269).
    suspend fun hasTurnLine(role: String, turn: String): Boolean = turn.isNotBlank() && conversationDao.countTurnLines(role, turn) > 0
    suspend fun panTextsSince(since: Long): List<String> = conversationDao.panTextsSince(since)

    /** A line said on another of his devices (or a reply that never reached this one), at the hub's time. */
    suspend fun addSyncedLine(role: String, text: String, at: Long, detail: String): Long {
        if (text.isBlank() || TestAudio.active || dev.pan.app.audio.ListenMode.forgetting()) return -1
        return conversationDao.insert(ConversationEntity(role = role, text = text, timestamp = at, detail = detail))
    }

    /** A small line on Home that nobody said: why PAN stayed out of the line above it. */
    suspend fun addNote(text: String) { conversationDao.insert(ConversationEntity(role = "note", text = text)) }

    suspend fun forgetTalkContaining(word: String) = conversationDao.deleteContaining(word)
    suspend fun forgetTalkBetween(from: Long, to: Long) = conversationDao.deleteBetween(from, to)

    fun getRecentConversations() = conversationDao.getRecent()

    // Settings
    suspend fun setSetting(key: String, value: String) = settingsDao.set(SettingEntity(key, value))
    suspend fun getSetting(key: String): String? = settingsDao.get(key)
    fun getAllSettings() = settingsDao.getAll()

    // Deserializers for sync
    fun deserializeAudioUpload(json: String): AudioUpload? =
        try { gson.fromJson(json, AudioUpload::class.java) } catch (e: Exception) { null }

    fun deserializePhotoUpload(json: String): PhotoUpload? =
        try { gson.fromJson(json, PhotoUpload::class.java) } catch (e: Exception) { null }

    fun deserializeSensorUpload(json: String): SensorUpload? =
        try { gson.fromJson(json, SensorUpload::class.java) } catch (e: Exception) { null }
}
