package dev.pan.app.data.dao

import androidx.room.*
import dev.pan.app.data.entity.*
import kotlinx.coroutines.flow.Flow

@Dao
interface PendingUploadDao {
    @Insert
    suspend fun insert(upload: PendingUploadEntity)

    @Query("SELECT * FROM pending_uploads WHERE synced = 0 ORDER BY createdAt ASC LIMIT 50")
    suspend fun getPending(): List<PendingUploadEntity>

    @Query("UPDATE pending_uploads SET synced = 1 WHERE id = :id")
    suspend fun markSynced(id: Long)

    @Query("DELETE FROM pending_uploads WHERE synced = 1 AND createdAt < :before")
    suspend fun cleanOld(before: Long)

    @Query("SELECT COUNT(*) FROM pending_uploads WHERE synced = 0")
    fun pendingCount(): Flow<Int>
}

@Dao
interface ConversationDao {
    @Insert
    suspend fun insert(message: ConversationEntity): Long

    // Something learned about a line after it was stored (how it is read aloud, word by word).
    @Query("UPDATE conversations SET detail = :detail WHERE id = :id")
    suspend fun setDetail(id: Long, detail: String)

    @Query("SELECT detail FROM conversations WHERE id = :id")
    suspend fun detailOf(id: Long): String?

    // His newest line with either the phone's words or the hub's (the hub's turn id goes on it, 0.5.73).
    @Query("SELECT * FROM conversations WHERE role = 'user' AND (text = :rough OR text = :heard) ORDER BY id DESC LIMIT 1")
    suspend fun newestUserLine(rough: String, heard: String): ConversationEntity?

    @Query("SELECT * FROM conversations ORDER BY timestamp DESC LIMIT 100")
    fun getRecent(): Flow<List<ConversationEntity>>

    // One talk across his devices (talk/TalkSync.kt): is a line of this hub turn already here.
    @Query("SELECT COUNT(*) FROM conversations WHERE role = :role AND detail LIKE '%\"turn\":\"' || :turn || '\"%'")
    suspend fun countTurnLines(role: String, turn: String): Int

    // ΠAN's lines since a time, newest first (a reply already here under no turn id is not added twice).
    @Query("SELECT text FROM conversations WHERE role = 'pan' AND timestamp >= :since ORDER BY timestamp DESC LIMIT 20")
    suspend fun panTextsSince(since: Long): List<String>

    // The device's own copy of a reply came after all: the synced copy of the same words goes.
    @Query("DELETE FROM conversations WHERE role = 'pan' AND text = :text AND timestamp >= :since AND detail LIKE '%\"synced\":true%' AND detail NOT LIKE '%\"from\":%'")
    suspend fun dropSyncedPan(text: String, since: Long)

    @Query("DELETE FROM conversations WHERE timestamp < :before")
    suspend fun cleanOld(before: Long)

    // The hub heard the line better than the phone did: the newest line with the rough words gets the good ones.
    @Query("UPDATE conversations SET text = :better WHERE id = (SELECT id FROM conversations WHERE role = 'user' AND text = :rough ORDER BY id DESC LIMIT 1)")
    suspend fun correctUserLine(rough: String, better: String)

    @Query("DELETE FROM conversations WHERE id = (SELECT id FROM conversations WHERE role = 'user' AND text = :text ORDER BY id DESC LIMIT 1)")
    suspend fun dropUserLine(text: String)

    // The same, by the phone's words or the hub's: the hub's "heard" may already have replaced them
    // (correctUserLine) when the turn is dropped as noise or echo (board 1312).
    @Query("DELETE FROM conversations WHERE id = (SELECT id FROM conversations WHERE role = 'user' AND (text = :rough OR text = :heard) ORDER BY id DESC LIMIT 1)")
    suspend fun dropUserLineEither(rough: String, heard: String)

    // The "Not for PAN" note that belongs to that line, if it has one (the row right after it).
    @Query("DELETE FROM conversations WHERE role = 'note' AND id = (SELECT MIN(id) FROM conversations WHERE id > (SELECT id FROM conversations WHERE role = 'user' AND text = :text ORDER BY id DESC LIMIT 1))")
    suspend fun dropNoteAfterUserLine(text: String)

    // Forgetting in Memory also takes the phone's own copy of the talk.
    @Query("DELETE FROM conversations WHERE text LIKE '%' || :word || '%'")
    suspend fun deleteContaining(word: String)

    @Query("DELETE FROM conversations WHERE timestamp >= :from AND timestamp < :to")
    suspend fun deleteBetween(from: Long, to: Long)
}

@Dao
interface SettingsDao {
    @Upsert
    suspend fun set(setting: SettingEntity)

    @Query("SELECT value FROM settings WHERE `key` = :key")
    suspend fun get(key: String): String?

    @Query("SELECT * FROM settings")
    fun getAll(): Flow<List<SettingEntity>>
}
