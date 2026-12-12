package dev.pan.app.ai

import android.content.Context
import android.util.Log
import dev.pan.app.network.PanServerClient
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import javax.inject.Inject
import javax.inject.Singleton

/**
 * When the phone's own model may pick an action (board 1153). Pure.
 *
 * Only with the hub out of reach, and only on a line with words. Dec 4, on a phone, the hub was
 * there but its answer was quiet after 10 s, the line was the "…" of a clip the phone heard no words
 * in, and the model picked "next" and skipped his song twice. A turn with no answer is not the same
 * as no hub: the caller asks the hub's health first (at most [PROBE_MS]) and passes what it said.
 */
object PhoneActionGate {
    const val PROBE_MS = 2500L

    /** A letter or a digit in any script. The "…" of a clip with no words has none. */
    fun hasWords(line: String): Boolean = line.any { it.isLetterOrDigit() }

    /** hubAnswers: the hub answered its health check just now. */
    fun mayRun(line: String, hubAnswers: Boolean): Boolean = !hubAnswers && hasWords(line)
}

/**
 * The phone's own small model for its own actions, for when the hub cannot be reached (board 1153).
 *
 * A Qwen3 0.6B (Apache 2.0) taught on made-up lines in 15 languages turns one line into one phone
 * action as JSON: the light, the battery, the time, a timer, an alarm, the music, something to
 * play, directions, a message to write; or {"a":"none"}. Int4 ONNX, run with the onnxruntime the
 * app already has. It is fetched from the hub once (GET /api/v1/setup/models/phone, files checked by
 * sha256) and loaded only when a turn needs it, then let go after two idle minutes.
 */
@Singleton
class PhoneActionModel @Inject constructor(@ApplicationContext private val context: Context) {
    private val dir get() = File(context.filesDir, "phone-actions")
    private val lock = Mutex()
    private var runner: PhoneActionRunner? = null
    private var lastUsed = 0L

    fun isReady(): Boolean = File(dir, "ready.json").exists()

    /** Fetch the model from the hub when it has one this phone does not. Quiet; false when nothing changed. */
    suspend fun syncFromHub(client: PanServerClient): Boolean = withContext(Dispatchers.IO) {
        val (code, list) = client.hubJson("GET", "/api/v1/setup/models/phone") ?: return@withContext false
        val name = list.optString("model").takeIf { code == 200 && it.isNotBlank() && it != "null" } ?: return@withContext false
        val files = list.optJSONArray("files") ?: return@withContext false
        val ready = File(dir, "ready.json")
        if (ready.exists() && runCatching { JSONObject(ready.readText()).optString("model") }.getOrNull() == name) return@withContext false
        dir.mkdirs()
        for (i in 0 until files.length()) {
            val f = files.getJSONObject(i)
            val dest = File(dir, f.getString("name"))
            if (dest.length() == f.optLong("size") && sha256(dest) == f.optString("sha256")) continue
            if (!client.hubDownload("/api/v1/setup/models/phone/${f.getString("name")}", dest)) return@withContext false
            if (sha256(dest) != f.optString("sha256")) { dest.delete(); Log.w(TAG, "${dest.name}: wrong sha256"); return@withContext false }
        }
        lock.withLock { release() }
        ready.writeText(JSONObject().put("model", name).put("at", System.currentTimeMillis()).toString())
        Log.i(TAG, "phone action model $name ready")
        true
    }

    /**
     * The phone action for one line: {"a": "set_timer", "seconds": 600} and so on, or null when the
     * model is not here, it said none, or it did not finish in time.
     */
    suspend fun decide(line: String, timeoutMs: Long = 6000): JSONObject? = withContext(Dispatchers.Default) {
        if (!isReady() || !PhoneActionGate.hasWords(line)) return@withContext null
        withTimeoutOrNull(timeoutMs) {
            lock.withLock {
                val t0 = System.currentTimeMillis()
                val out = runCatching { lastUsed = System.currentTimeMillis(); (runner ?: PhoneActionRunner(dir).also { runner = it }).generate(PROMPT.format(line.trim().take(300))).also { lastUsed = System.currentTimeMillis() } }.onFailure { Log.w(TAG, "decide failed: ${it.message}") }.getOrNull() ?: return@withLock null
                val json = Regex("\\{.*\\}").find(out)?.value?.let { runCatching { JSONObject(it) }.getOrNull() }
                Log.i(TAG, "decide ${System.currentTimeMillis() - t0} ms: $out")
                json?.takeIf { it.optString("a").isNotBlank() && it.optString("a") != "none" }
            }
        }
    }

    /** Let the model go (it holds some hundreds of MB) when no turn has used it for two minutes. */
    suspend fun releaseIfIdle() = lock.withLock { if (runner != null && System.currentTimeMillis() - lastUsed > 120_000) release() }

    private fun release() { runCatching { runner?.close() }; runner = null }

    private fun sha256(f: File): String {
        if (!f.exists()) return ""
        val md = MessageDigest.getInstance("SHA-256")
        f.inputStream().use { i -> val b = ByteArray(1 shl 16); while (true) { val r = i.read(b); if (r < 0) break; md.update(b, 0, r) } }
        return md.digest().joinToString("") { "%02x".format(it) }
    }

    companion object {
        private const val TAG = "PhoneActionModel"
        /** The same prompt it was taught with (<finetune>/pa1/train_pa1.py). */
        const val PROMPT = "<|im_start|>user\n%s<|im_end|>\n<|im_start|>assistant\n"
    }
}
