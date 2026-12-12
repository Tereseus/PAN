package dev.pan.app.tts

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.SystemClock
import android.util.Log
import com.k2fsa.sherpa.onnx.GeneratedAudio
import com.k2fsa.sherpa.onnx.GenerationConfig
import dev.pan.app.debug.VoiceEvents
import dev.pan.app.util.CpuBoost
import com.k2fsa.sherpa.onnx.OfflineTts
import com.k2fsa.sherpa.onnx.OfflineTtsConfig
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsSupertonicModelConfig
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.tanh
import java.io.File
import java.io.FileOutputStream
import java.net.URL

/**
 * ΠAN's voice on the device: Supertonic through sherpa-onnx. The class keeps its first name; the
 * Piper and Kokoro voices and the espeak-ng data they needed were taken out in 0.5.5 (2026-11-17):
 * Piper spoke nothing on sherpa-onnx 2.x, nobody used Kokoro, and espeak-ng is GPL.
 *
 * CRITICAL: OfflineTts must NEVER be created until the model files are fully downloaded.
 * sherpa-onnx will SIGSEGV (native crash, uncatchable) if files are missing.
 */
class PiperTtsEngine(private val context: Context) {

    companion object {
        private const val TAG = "PiperTTS"

        // sherpa-onnx's own packaged models.
        private const val REL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models"
        /** Where a voice that comes inside the app sits in its assets (app/build.gradle.kts fetchVoice). */
        private const val BUNDLED = "voices"

        /**
         * Engines disagree wildly about output level. Measured on one sentence:
         * Piper peaks at -1.7 dBFS, Supertonic -7.6, Kokoro -14.8, and the RMS
         * gap between Piper and Supertonic is 7.5 dB - about half the perceived
         * loudness. Nothing normalised, so changing engine silently changed the
         * volume. Normalise every utterance to a fixed peak instead.
         */
        private const val TARGET_PEAK = 0.95f
        // Supertonic 3's own list. The sherpa-onnx in the AAR must be 2.0 or newer: older ones
        // refuse all but en, ko, es, pt and fr, though the model reads them all.
        private val SUPERTONIC3_LANGS = setOf("en", "ko", "ja", "ar", "bg", "cs", "da", "de", "el", "es", "et", "fi",
            "fr", "hi", "hr", "hu", "id", "it", "lt", "lv", "nl", "pl", "pt", "ro", "ru", "sk", "sl", "sv", "tr", "uk", "vi")

        /** Cap so near-silence is not amplified into hiss. */
        private const val MAX_GAIN = 8f

        /**
         * How far the gain may move between one utterance and the next.
         *
         * playAudio() normalises PER CALL and the streaming path calls it once
         * per SENTENCE, so a reply was re-levelled mid-run: a short "Right."
         * has a low peak and got boosted up to 8x, then the next sentence
         * contained a plosive, peaked near 1.0 and got 1.05x. The result is the
         * volume lurching from quiet to blaring inside one answer, and it became
         * far more audible once replies turned conversational and multi-sentence.
         *
         * Normalising is still right - engines differ by ~7.5 dB - but it has to
         * move slowly. 1.3 tracks a genuine voice change over a few utterances
         * while keeping one reply level.
         */
        private const val MAX_GAIN_STEP = 1.3f

        private val SUPERTONIC_FILES = listOf(
            "text_encoder.int8.onnx", "duration_predictor.int8.onnx",
            "vector_estimator.int8.onnx", "vocoder.int8.onnx",
            "voice.bin", "tts.json", "unicode_indexer.bin"
        )

        val VOICES = mapOf(
            // Supertonic: measured 7.3x realtime vs Kokoro's 0.9x on the same
            // sentence, at 44.1kHz and under half the size. MIT licensed. Four
            // separate onnx graphs; it phonemises from unicode_indexer.bin and needs no
            // phoneme data beside it.
            "supertonic" to VoiceModel("supertonic", "Supertonic (Fast)", "Fast",
                "$REL/sherpa-onnx-supertonic-tts-int8-2026-03-06.tar.bz2",
                "sherpa-onnx-supertonic-tts-int8-2026-03-06", 85_000_000L, 44100,
                // sid 9 of 10, chosen by ear from the full sampler.
                // 1.0 reads as deliberate to the point of sounding slow in
                // conversation. At 1.35 it swallowed and mangled words whatever the step
                // count (2026-11-03): kept to compare against, supertonic3 below replaced it.
                kind = "supertonic", sid = 9, numThreads = 4, speed = 1.35f),
            // Supertonic 3 (May 2026): same four graphs and files as v2 above, so the same
            // loader; Supertone says it repeats and skips words less. The owner heard v2 slur and
            // mangle "determination" (2026-11-03). 12 sentences x3, transcribed by Parakeet:
            // v2 misheard 2.3-6.9% of words at every speed and step count tried; v3 0.7% at
            // 5 steps and 1.20, but 4-5% at 1.35 ("termination"). v3 talks faster on its own:
            // 1.20 is the pace v2 had at 1.35. Each step costs about twice v2's.
            // The wait for the first sound is nearly all steps: 14 ms fixed + 50 ms a step on the
            // laptop. PAN's own lines at 1.20, heard back by Parakeet, words wrong / dropped / last
            // word lost: short lines 3 steps 16 / 25 / 45%, 4 steps 3 / 13 / 19%, 5 steps 6 / 10 / 19%;
            // longer lines 3 / 0.5 / 12%, 0.5 / 0.3 / 3%, 0.7 / 0.2 / 4% (2026-11-05), so 4. Twelve
            // written sentences said 3 was enough, and the owner heard it cut words off.
            // Threads on the Pixel 10 Pro, screen on, 33 letters at 3 steps: 2 473 ms, 3 472, 4 554, 6 669;
            // past 3 they wait on each other. Screen off they all take 550. xnnpack and nnapi were slower.
            // speed is the pace the owner hears. The model itself is asked for 1.0 and the samples
            // are shortened to this pace afterwards: at 1.20 itself it dropped the ends of clauses
            // (Quicken, 2026-11-20).
            "supertonic3" to VoiceModel("supertonic3", "Supertonic 3 (Clear)", "Clear",
                "$REL/sherpa-onnx-supertonic-3-tts-int8-2026-05-11.tar.bz2",
                "sherpa-onnx-supertonic-3-tts-int8-2026-05-11", 129_000_000L, 44100,
                kind = "supertonic", sid = 9, numThreads = 3, speed = 1.20f, steps = 4)
        )
    }

    data class VoiceModel(val id: String, val name: String, val quality: String,
        val tarUrl: String, val archiveDir: String, val sizeBytes: Long, val sampleRate: Int,
        val kind: String = "vits", val sid: Int = 0, val numThreads: Int = 2,
        val speed: Float = 1.0f, val steps: Int = 8)

    // Supertonic refines each sentence `steps` times (per voice above; the library default is
    // 5). More steps did not stop v2's slurring; speed did most of the damage. supertonicSteps,
    // speedOverride and silenceScale can be changed live from TEST_TTS (debug builds) to tune
    // by ear; 0 = the voice's own.
    @Volatile var supertonicSteps = 0
    @Volatile var speedOverride = 0f            // 0 = the voice's own speed
    @Volatile var silenceScale = 0.2f           // the library default

    private val modelsDir = File(context.filesDir, "piper-models")
    private var currentVoice: VoiceModel? = null
    // NEVER created until isFullyReady() == true
    private var offlineTts: OfflineTts? = null
    private var audioTrack: AudioTrack? = null
    private var speakJob: Job? = null

    // Last gain actually applied, so the next utterance can only step so far
    // from it. -1 means nothing has played yet and the first value is taken
    // as-is.
    @Volatile private var lastGain = -1f
    private val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())

    /**
     * Only ONE utterance is ever audible at a time.
     *
     * The streaming path calls panSpeak() once per SENTENCE as chunks arrive, so
     * several speak() calls land within a few hundred ms of each other. The old
     * code cancelled the previous job and started a new one - but cancellation in
     * Kotlin is COOPERATIVE and AudioTrack.write() blocks uninterruptibly, so a
     * sentence already mid-write kept playing while the next one opened its own
     * AudioTrack. Two voices, talking over each other.
     *
     * A fair Mutex serialises them instead: sentence two waits for sentence one
     * to finish, which is also the order they should be heard in.
     */
    private val playLock = Mutex()

    /**
     * Synthesis is serialised separately, so the NEXT sentence is made while this one plays.
     * It used to happen inside playLock: every sentence after the first waited for the one
     * before it to finish playing and only then started synthesising, which put a 0.7-1 s
     * silence between every pair of sentences (voicebench, 2026-11-02, screen off).
     */
    private val genLock = Mutex()

    /**
     * Utterances queued or playing. The speaking flag must go FALSE only when the
     * last one finishes - flipping it per sentence would re-arm the microphone in
     * the middle of PAN's own answer, which is how barge-in gets triggered by its
     * own voice.
     */
    private val pending = AtomicInteger(0)

    var onSpeakingStateChanged: ((Boolean) -> Unit)? = null
    val isSpeaking: Boolean get() = pending.get() > 0 || playLock.isLocked

    fun getDownloadedVoices(): List<String> = VOICES.keys.filter { isVoiceDownloaded(it) }

    fun isVoiceDownloaded(quality: String): Boolean {
        val v = VOICES[quality] ?: return false
        if (isBundled(quality)) return true
        val voiceDir = File(modelsDir, v.id)
        // Four graphs plus three data files. A partial extract would load and then SIGSEGV.
        return SUPERTONIC_FILES.all { File(voiceDir, it).length() > 1000 }
    }

    /**
     * ΠAN's voice comes inside the app (assets/voices/<id>/, put there by the build: the owner,
     * 2026-11-19). It used to be a 129 MB download on first start, and the car unit ended up with
     * the voice on disk and the Android voice speaking. Nothing to download, nothing to go wrong.
     */
    fun isBundled(quality: String): Boolean {
        val v = VOICES[quality] ?: return false
        bundled[v.id]?.let { return it }
        val have = runCatching { context.assets.list("$BUNDLED/${v.id}")?.toSet() }.getOrNull() ?: emptySet()
        return SUPERTONIC_FILES.all { it in have }.also { bundled[v.id] = it }
    }
    private val bundled = java.util.concurrent.ConcurrentHashMap<String, Boolean>()

    fun isFullyReady(quality: String): Boolean = isVoiceDownloaded(quality)

    /** Files of voices this app no longer carries (0.5.5), still on a device that had them. */
    fun dropOldVoiceFiles() {
        listOf("espeak-ng-data", "low", "medium", "high", "kokoro").forEach { name ->
            val f = File(modelsDir, name)
            if (f.exists()) runCatching { f.deleteRecursively() }
        }
    }

    suspend fun downloadVoice(quality: String, onProgress: ((Float) -> Unit)? = null): Boolean =
        withContext(Dispatchers.IO) {
            val voice = VOICES[quality] ?: return@withContext false
            modelsDir.mkdirs()
            try {
                val voiceDir = File(modelsDir, voice.id)
                if (!isVoiceDownloaded(quality)) {
                    voiceDir.mkdirs()
                    Log.i(TAG, "Downloading ${voice.name} (${voice.sizeBytes / 1_000_000}MB)...")
                    val tarFile = File(modelsDir, "${voice.id}.tar.bz2")
                    downloadFile(voice.tarUrl, tarFile, voice.sizeBytes, onProgress)
                    // Extract tar.bz2
                    Log.i(TAG, "Extracting ${voice.name}...")
                    extractTarBz2(tarFile, modelsDir)
                    tarFile.delete()
                    // The tar unpacks to its own upstream directory name, which is
                    // recorded per voice; it is renamed to our short id.
                    val extracted = File(modelsDir, voice.archiveDir).takeIf { it.isDirectory }
                        ?: modelsDir.listFiles()?.firstOrNull {
                            it.isDirectory && it.name == voice.archiveDir
                        }
                    if (extracted != null && extracted.name != voice.id) {
                        val target = File(modelsDir, voice.id)
                        if (target.exists()) target.deleteRecursively()
                        extracted.renameTo(target)
                    }
                }
                Log.i(TAG, "${voice.name} ready")
                true
            } catch (e: Exception) {
                Log.e(TAG, "Download failed: ${e.message}")
                false
            }
        }

    /**
     * A Supertonic engine for [voice]. From inside the app when the voice is there (read straight
     * out of the app file through the asset manager, no copy on disk), else from the copy an older
     * build downloaded. The bench opens its own the same way: it used to read only the download,
     * which is not there since 0.5.38, and failed to make an engine at all.
     */
    private fun openSupertonic(voice: VoiceModel, threads: Int, provider: String): OfflineTts {
        val voiceDir = File(modelsDir, voice.id)
        val inApp = isBundled(voice.id)
        val at = { name: String -> if (inApp) "$BUNDLED/${voice.id}/$name" else File(voiceDir, name).absolutePath }
        val modelConfig = OfflineTtsModelConfig(
            supertonic = OfflineTtsSupertonicModelConfig(
                textEncoder = at("text_encoder.int8.onnx"),
                durationPredictor = at("duration_predictor.int8.onnx"),
                vectorEstimator = at("vector_estimator.int8.onnx"),
                vocoder = at("vocoder.int8.onnx"),
                voiceStyle = at("voice.bin"),
                ttsJson = at("tts.json"),
                unicodeIndexer = at("unicode_indexer.bin")
            ),
            numThreads = threads,
            debug = false,
            provider = provider
        )
        return OfflineTts(assetManager = if (inApp) context.assets else null, config = OfflineTtsConfig(model = modelConfig))
    }

    /**
     * Load a voice. ONLY call this when isFullyReady(quality) == true.
     * Will SIGSEGV if files are missing.
     */
    fun setVoice(quality: String): Boolean {
        val voice = VOICES[quality] ?: return false
        if (!isFullyReady(quality)) {
            Log.e(TAG, "Cannot load voice '$quality' — files not ready")
            return false
        }
        // Already the voice: the app asks twice at start (the Android voice coming up, then the
        // service), and loading it again cost 0.75 s on the main thread each time.
        if (offlineTts != null && currentVoice?.id == voice.id) return true
        // Release previous
        try { offlineTts?.release() } catch (_: Exception) {}
        offlineTts = null

        val voiceDir = File(modelsDir, voice.id)
        val inApp = isBundled(quality)

        return try {
            val began = SystemClock.elapsedRealtime()
            offlineTts = openSupertonic(voice, voice.numThreads, "cpu")
            currentVoice = voice
            Log.i(TAG, "Voice loaded: ${voice.name}, sampleRate=${offlineTts?.sampleRate()}, from ${if (inApp) "the app" else "a download"} in ${SystemClock.elapsedRealtime() - began} ms")
            // The copy an older build downloaded is not needed any more: 142 MB back.
            if (inApp && voiceDir.exists()) runCatching { voiceDir.deleteRecursively() }
            true
        } catch (e: Exception) {
            Log.e(TAG, "Failed to load voice: ${e.message}", e)
            false
        }
    }

    /**
     * Interpreting plays on the normal audio path. The call path is what lets the phone cancel
     * PAN's voice from the mic, but it is a VoIP call (AUDIO_OUTPUT_FLAG_VOIP_RX, 'speaker (VOICE)'
     * in the HAL), and the owner said it sounds like one, from 2004. Between one voice on each path
     * he picked this one (2026-11-06). Nothing cancels PAN from the mic here, so SherpaStreamingStt
     * throws away what it heard during a line, and talking over PAN takes a voice louder than PAN.
     */
    @Volatile var plainPath = false
        set(value) {
            if (value && !field) runCatching {
                (context.getSystemService(Context.AUDIO_SERVICE) as AudioManager).clearCommunicationDevice()
            }
            field = value
        }

    /**
     * Where a car screen gets each line's sound before building it here (TetherVoice.fetch): null
     * when the hub names no phone to build for it, or the phone did not answer in time.
     */
    @Volatile var remoteBuilder: ((String, String?, Int?) -> GeneratedAudio?)? = null

    // speak() starts UNDISPATCHED on the caller's thread (the main one) inside a scope on
    // Dispatchers.IO, so withContext(Dispatchers.IO) saw the same dispatcher and did not switch: the
    // first piece of every line was built on the main thread (found Dec 4 with TEST_CABLE, where
    // the cable fetch failed with NetworkOnMainThreadException). A view of IO is another dispatcher,
    // so this one always moves the build off the caller's thread.
    private val BUILD = Dispatchers.IO.limitedParallelism(2)

    /**
     * A line built here for another device (the car screen on this phone's cable, TetherVoice):
     * in the same queue as this phone's own lines, nothing plays. null when the voice is not loaded.
     */
    suspend fun buildForOther(text: String, lang: String?, sid: Int?): GeneratedAudio? {
        val tts = offlineTts ?: return null
        // TEST_CABLE asks this same phone, whose speak() holds the lock while it waits for the answer.
        if (TetherVoice.testing) return withContext(Dispatchers.IO) { synthesize(tts, text, lang, sid, measure = false) }
        genLock.lock()
        try {
            return withContext(Dispatchers.IO) { synthesize(tts, text, lang, sid, measure = false) }
        } finally {
            genLock.unlock()
        }
    }

    // A line built before anyone asked for it, for speak() to find.
    private class Built(val text: String, val lang: String?, val sid: Int?, val audio: GeneratedAudio)
    @Volatile private var built: Built? = null

    /**
     * Build a line that will probably be said. Interpreting has the translation up to 0.3 s before
     * it knows the turn is over, and this voice takes 0.5 to 1 s to build a line. Nothing plays, and
     * the mic stays open: if they talk on, the line is forgotten.
     */
    fun prepare(text: String, lang: String?, sid: Int? = null) {
        val tts = offlineTts ?: return
        // UNDISPATCHED: in the queue before speak() can be, as in speak().
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            genLock.lock()
            try {
                built = Built(text, lang, sid, withContext(Dispatchers.IO) { synthesize(tts, text, lang, sid) })
            } finally {
                genLock.unlock()
            }
        }
    }

    /**
     * The phone card's Test (TierCards.kt, task 1131): how long this voice takes to build a short
     * answer's first clause, in ms. Nothing plays. null when the voice is not loaded.
     */
    suspend fun timeBuild(text: String): Long? {
        val tts = offlineTts ?: return null
        genLock.lock()
        try {
            val t0 = System.currentTimeMillis()
            withContext(Dispatchers.IO) { synthesize(tts, text, "en", measure = false) }
            return System.currentTimeMillis() - t0
        } finally {
            genLock.unlock()
        }
    }

    /** The first line takes far longer than the rest. Build one that nobody hears. */
    fun warm() {
        val tts = offlineTts ?: return
        scope.launch {
            genLock.lock()
            try {
                withContext(Dispatchers.IO) { synthesize(tts, "Hello, how are you today?", "en", measure = false) }
            } finally {
                genLock.unlock()
            }
        }
    }

    // The soft "mm-hm" (SherpaStreamingStt.backchannelOn). Built once, in PAN's own voice.
    @Volatile private var hum: ShortArray? = null
    private var humRate = 0
    @Volatile private var humBuilding = false
    private val humPeak = 0.22f

    /** Build the "mm-hm" ahead of time. Nothing plays. */
    fun prepareHum() {
        val tts = offlineTts ?: return
        if (hum != null || humBuilding || currentVoice?.kind != "supertonic") return
        humBuilding = true
        scope.launch {
            genLock.lock()
            try {
                val a = withContext(Dispatchers.IO) { synthesize(tts, "Mm-hm.", "en", measure = false) }
                val x = trimQuiet(a.samples, a.sampleRate)
                var peak = 0f
                for (s in x) { val v = abs(s); if (v > peak) peak = v }
                val g = if (peak > 0.01f) humPeak / peak else 0f
                // A short fade each side, so it does not click in or out.
                val fade = a.sampleRate / 50
                hum = ShortArray(x.size) { i ->
                    val edge = min(1f, min(i, x.size - 1 - i).toFloat() / fade)
                    (x[i] * g * edge * 32767f).toInt().coerceIn(-32767, 32767).toShort()
                }
                humRate = a.sampleRate
            } catch (e: Exception) {
                Log.w(TAG, "mm-hm build failed: ${e.message}")
            } finally {
                humBuilding = false
                genLock.unlock()
            }
        }
    }

    /**
     * Play the soft "mm-hm" on its own track. Not a line: [isSpeaking] stays false, nothing
     * queues behind it, and stop() does not need to know. Returns its length in ms, or 0 when
     * it did not play (not built yet, PAN is talking, or the car and interpreting path).
     */
    fun hum(): Long {
        val pcm = hum
        if (pcm == null) { prepareHum(); return 0L }
        if (isSpeaking || plainPath || pcm.isEmpty()) return 0L
        val rate = humRate
        scope.launch(Dispatchers.IO) {
            var track: AudioTrack? = null
            try {
                toLoudspeaker()
                track = AudioTrack.Builder()
                    .setAudioAttributes(AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                    .setAudioFormat(AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(rate)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                    .setBufferSizeInBytes(pcm.size * 2)
                    .setTransferMode(AudioTrack.MODE_STATIC)
                    .build()
                track.write(pcm, 0, pcm.size)
                track.play()
                delay(pcm.size * 1000L / rate + 150)
            } catch (e: Exception) {
                Log.w(TAG, "mm-hm failed: ${e.message}")
            } finally {
                try { track?.stop() } catch (_: Exception) {}
                try { track?.release() } catch (_: Exception) {}
            }
        }
        return pcm.size * 1000L / rate
    }

    // Held mid-line while the ear works out whether someone is interrupting (SherpaStreamingStt,
    // BARGE_PAUSE_MS). The line stays queued and "PAN is talking" stays true.
    @Volatile private var held = false

    /** Hold the line being spoken where it is. False when nothing is playing right now. */
    fun pause(): Boolean {
        val t = audioTrack ?: return false
        return try {
            t.pause()
            held = true
            VoiceEvents.emit("tts_pause")
            true
        } catch (_: Exception) { false }
    }

    /** Carry on from where pause() held it. */
    fun resume() {
        if (!held) return
        held = false
        try { audioTrack?.play() } catch (_: Exception) {}
        VoiceEvents.emit("tts_resume")
    }

    /** Whether this voice can say a language. Supertonic 3 reads 31 with one model. */
    fun speaks(lang: String) = currentVoice?.id == "supertonic3" && lang in SUPERTONIC3_LANGS

    /** [sid] is a voice for this line, where the talk has one per person. */
    fun speak(text: String, lang: String? = null, sid: Int? = null) {
        val tts = offlineTts
        if (text.isBlank() || tts == null) return
        // NO stop() here. That cancelled the sentence currently being spoken, and
        // because AudioTrack.write() blocks uninterruptibly the old one kept
        // playing anyway - two voices at once. Queue behind the mutex instead.
        if (pending.getAndIncrement() == 0) onSpeakingStateChanged?.invoke(true)
        val piece = Piece(queued = SystemClock.elapsedRealtime(), chars = text.length)
        // The speaker takes pieces in the order they were handed in: each one waits for the one
        // before it. Building no longer waits for the speaker (task 1107): it held the next
        // piece's build until the piece before had started playing, so a slow device (the car
        // unit) built one piece at a time behind the speaker and sentences ended in silence.
        val before = lastPiece
        val mine = CompletableDeferred<Unit>()
        lastPiece = mine
        // UNDISPATCHED: the place in genLock's queue is taken right here, on the caller's
        // thread, in the order the sentences arrived. A plain launch does not promise that two
        // jobs reach the lock in the order they were launched.
        speakJob = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            var gen = false
            var play = false
            try {
                genLock.lock(); gen = true
                piece.builtFrom = SystemClock.elapsedRealtime()
                val ready = built?.takeIf { it.text == text && it.lang == lang && it.sid == sid }
                built = null
                // A car screen too slow to build its voice gets the sound from the phone on its cable
                // (TetherVoice, board 1225); when the phone does not answer it builds the line itself.
                val audio = ready?.audio ?: withContext(BUILD) { remoteBuilder?.invoke(text, lang, sid) ?: synthesize(tts, text, lang, sid) }
                val samples = if (currentVoice?.kind == "supertonic") trimQuiet(audio.samples, audio.sampleRate) else audio.samples
                piece.built = SystemClock.elapsedRealtime()
                piece.audioMs = VoiceTiming.audioMs(samples.size, audio.sampleRate)
                // The next piece may build now, while this one waits for the speaker.
                genLock.unlock(); gen = false
                before?.await()
                playLock.lock(); play = true
                if (samples.isNotEmpty() && isActive) {
                    playing = piece
                    try { playAudio(samples, audio.sampleRate, piece) } finally { if (playing === piece) playing = null }
                }
            } catch (e: CancellationException) {
                piece.cut = true
                throw e
            } catch (e: Exception) {
                Log.e(TAG, "Speak failed: ${e.message}", e)
            } finally {
                if (gen) genLock.unlock()
                if (play) playLock.unlock()
                mine.complete(Unit)
                if (piece.play > 0 && !piece.handed) { piece.handed = true; runCatching { onPiece?.invoke(piece) } }
                if (pending.decrementAndGet() <= 0) {
                    pending.set(0)
                    closeKeptTrack()
                    onSpeakingStateChanged?.invoke(false)
                }
            }
        }
    }

    /**
     * One piece the voice said, in elapsedRealtime ms: [queued] when its text reached the voice,
     * [builtFrom] and [built] its sound being made, [play] and [end] the speaker (task 1107). The
     * service sends them to the hub beside the turn.
     */
    class Piece(val queued: Long, val chars: Int) {
        @Volatile var builtFrom = 0L
        @Volatile var built = 0L
        @Volatile var play = 0L
        @Volatile var end = 0L
        @Volatile var audioMs = 0L
        @Volatile var cut = false
        @Volatile var handed = false   // given to onPiece (stop() may hand it first, board 1375)
    }

    /** Each piece once it has been played (or cut while playing). */
    var onPiece: ((Piece) -> Unit)? = null

    // The piece on the speaker now, for stop() to hand over before it reports quiet.
    @Volatile private var playing: Piece? = null

    // The last piece handed in, for the next one to wait on. Set on the caller's thread.
    @Volatile private var lastPiece: CompletableDeferred<Unit>? = null

    // The speaker is kept open between pieces when another is already queued (task 1107): a new
    // AudioTrack for each sentence, on the call path, plus the 120 ms wait before closing it, put
    // silence between every two sentences even when the next one was ready.
    @Volatile private var keptTrack = false
    @Volatile private var keptRate = 0
    @Volatile private var keptPlain = false
    @Volatile private var trackFrames = 0L

    /** Close a speaker left open for a piece that never came (cancelled or failed). */
    private fun closeKeptTrack() {
        if (!keptTrack) return
        keptTrack = false
        val t = audioTrack ?: return
        audioTrack = null
        // What was written still plays out: stop() drains a stream track. Released a moment later.
        try { t.stop() } catch (_: Exception) {}
        scope.launch { delay(400); try { t.release() } catch (_: Exception) {} }
    }

    /** Sound is starting, for the card's stop to voice time. */
    var onPlayStart: (() -> Unit)? = null

    /**
     * Debug (TEST_TTS_BENCH): how long clauses take to build on this phone, by thread count, step
     * count and provider. No sound. A second engine, so the real voice stays loaded.
     */
    fun benchSupertonic(threads: List<Int>, steps: List<Int>, provider: String, reps: Int) {
        val voice = currentVoice ?: return
        val texts = listOf("Paris.", "It depends on how you look at it,",
            "The panel is 0.8 mm, so the cover glass decides how thick it gets.")
        for (n in threads) {
            val engine = try {
                openSupertonic(voice, n, provider)
            } catch (e: Exception) {
                Log.e(TAG, "BENCH provider=$provider threads=$n failed: ${e.message}")
                continue
            }
            for (s in steps) for (t in texts) {
                val ms = (0..reps).map {
                    CpuBoost.burst(context)
                    val t0 = SystemClock.elapsedRealtime()
                    engine.generateWithConfig(t, GenerationConfig(silenceScale = silenceScale, speed = Quicken.plan(voice.speed).first, sid = voice.sid, numSteps = s))
                    (SystemClock.elapsedRealtime() - t0).also { CpuBoost.done(it) }
                }.drop(1).sorted()
                Log.i(TAG, "BENCH provider=$provider threads=$n steps=$s chars=${t.length} median=${ms[ms.size / 2]} min=${ms.first()} max=${ms.last()}")
            }
            engine.release()
        }
        Log.i(TAG, "BENCH done")
    }

    // [measure] false for lines nobody hears that are not like the rest: the warm-up line (the first
    // build takes far longer) and the "mm-hm".
    private fun synthesize(tts: OfflineTts, text: String, lang: String? = null, lineSid: Int? = null, measure: Boolean = true): GeneratedAudio {
        val cleaned = text
            .replace(Regex("\\*\\*(.+?)\\*\\*"), "$1")
            .replace(Regex("\\*(.+?)\\*"), "$1")
            .replace(Regex("`(.+?)`"), "$1")
            .replace(Regex("^#+\\s+", RegexOption.MULTILINE), "")
            .replace(Regex("^[\\-*]\\s+", RegexOption.MULTILINE), "")
            // Dashes made the voice swallow the word right after them
            // once speed went above 1.0. A comma gives the same pause
            // and survives the phonemiser. Intra-word hyphens
            // ("well-known") are deliberately left alone.
            .replace(Regex("[\u2014\u2013]"), ", ")
            .replace(Regex("(?<=\\s)-+(?=\\s)"), ",")
            .trim()
        val spoken = if (cleaned.length > 500) cleaned.take(500) + ". See the app." else cleaned
        Log.d(TAG, "Generating (${lang ?: "en"}): ${spoken.take(50)}...")
        // Screen off, synthesis ran 2-2.5x slower on unboosted cores (see CpuBoost).
        CpuBoost.burst(context)
        val genStart = SystemClock.elapsedRealtime()
        VoiceEvents.emit("tts_gen_start", "chars" to spoken.length)
        val voice = currentVoice
        // A line of a few words has nothing around it to carry a rushed sound: at 1.20, 39 of 48
        // came out whole; at 1.0, 47 (2026-11-05).
        val short = voice?.kind == "supertonic" && spoken.split(Regex("\\s+")).size <= 3
        // An interpreted line has to be understood by a stranger, in full. Read back by our ears,
        // wrong sounds at 1.2 / 1.0: English 2.8% / 0.9%, Greek 2.2% / 1.1%, and Japanese 37% / 8%,
        // because Supertonic rushes kanji: its 1.0 is 30% faster than the Android voice. At 0.8 it
        // is that voice's pace, and 1% (Android voice 2.8%), for about 10% more time to build
        // (evals/ears/voice_readback.py, 2026-11-06).
        // The saved pace (Auto or by hand, VoicePace) sets plain lines; TEST_TTS's live override
        // wins over everything. A short line is never said quicker than 1.0, nor quicker than the
        // pace picked.
        val pace = voice?.let { VoicePace.current(context, it) }
        val speed = when {
            speedOverride > 0f -> speedOverride
            lang == "ja" -> 0.8f
            lang != null -> 1.0f
            short -> minOf(1.0f, pace?.speed ?: 1.0f)
            else -> pace?.speed ?: 1.0f
        }
        val steps = if (supertonicSteps > 0) supertonicSteps else pace?.steps ?: voice?.steps ?: 0
        // Asked for more than its own pace, Supertonic drops the ends of clauses. It builds at its
        // own pace and the samples are shortened afterwards (Quicken, with the numbers).
        val (build, extra) = if (voice?.kind == "supertonic") Quicken.plan(speed) else speed to 1f
        val made: GeneratedAudio = if (voice?.kind == "supertonic") {
            tts.generateWithConfig(spoken, GenerationConfig(silenceScale = silenceScale, speed = build,
                sid = lineSid ?: voice.sid, numSteps = steps,
                extra = if (lang != null) mapOf("lang" to lang) else emptyMap()))
        } else {
            tts.generate(text = spoken, sid = voice?.sid ?: 0, speed = speed)
        }
        val builtMs = SystemClock.elapsedRealtime() - genStart
        // Supertonic's quiet either side is cut here (speak() cuts again, which changes nothing),
        // so the length measured below is the sound heard.
        val audio = when {
            voice?.kind != "supertonic" -> made
            extra > 1f -> GeneratedAudio(Quicken.faster(trimQuiet(made.samples, made.sampleRate), made.sampleRate, extra), made.sampleRate)
            else -> GeneratedAudio(trimQuiet(made.samples, made.sampleRate), made.sampleRate)
        }
        val genMs = SystemClock.elapsedRealtime() - genStart
        if (extra > 1f) Log.i(TAG, "built at $build in $builtMs ms, made ${extra}x quicker in ${genMs - builtMs} ms (${made.samples.size} to ${audio.samples.size} samples)")
        CpuBoost.done(genMs)
        VoiceEvents.emit("tts_gen_end", "ms" to genMs,
            "samples" to audio.samples.size, "rate" to audio.sampleRate)
        if (measure && voice?.kind == "supertonic") {
            val audioMs = VoiceTiming.audioMs(audio.samples.size, audio.sampleRate)
            runCatching { VoiceTiming.record(context, genMs, audioMs) }
            // One line per built line, for a logcat capture: build ms (all of it, and the model's
            // part), how long it sounds, and the pace it was built at.
            VoiceEvents.emit("tts_timing", "build_ms" to genMs, "model_ms" to builtMs, "audio_ms" to audioMs,
                "speed" to speed, "steps" to steps, "quicken" to extra, "auto" to (pace?.auto ?: true),
                "chars" to spoken.length)
        }
        return audio
    }

    /**
     * Supertonic leaves about 0.3 s of quiet before a line and 0.35 s after it. With the join,
     * that was 0.8 s of nothing between two sentences, which is what the owner heard as choppy,
     * and the first word of every reply came 0.3 s late (2026-11-05). Cut at 40 dB under the
     * line's loudest moment, keeping a little either side for a soft first or last sound.
     */
    private fun trimQuiet(x: FloatArray, rate: Int): FloatArray {
        val win = rate / 100
        val frames = if (win > 0) x.size / win else 0
        if (frames == 0) return x
        val level = FloatArray(frames) { f ->
            var sum = 0f
            for (i in f * win until (f + 1) * win) sum += x[i] * x[i]
            sum / win
        }
        val quiet = level.max() * 1e-4f   // power, so 40 dB
        val first = level.indexOfFirst { it > quiet }
        val last = level.indexOfLast { it > quiet }
        if (first < 0) return x
        return x.copyOfRange(maxOf(0, first * win - rate / 50), minOf(x.size, (last + 1) * win + rate * 8 / 100))
    }

    fun toLoudspeaker() {
        try {
            val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            val current = am.communicationDevice?.type
            if (current == null || current == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE) {
                val speaker = am.availableCommunicationDevices
                    .firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
                if (speaker != null) {
                    val ok = am.setCommunicationDevice(speaker)
                    Log.i(TAG, "routed to loudspeaker: $ok (was $current)")
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "speaker routing failed: ${e.message}")
        }
    }

    /** board 1384: level every line by its loudness (Loudness.kt) on every path, instead of by its peak. */
    // On from 0.5.160: the bench (TEST_LEVEL_BENCH, Dec 11) cut the phone and car gap on the same line
    // from 4.4 dB (up to 7.2) to 0.3.
    @Volatile var levelByLoudness = true
    /** Lines for the hub's log (TtsManager passes its own). */
    var onLog: ((String) -> Unit)? = null

    class Levelled(val pcm: ShortArray, val gain: Float, val wanted: Float, val peak: Float, val bursts: Int = 0)

    /** A line's sound made ready for the speaker. [prevGain] -1 for a line on its own. */
    fun level(input: FloatArray, sampleRate: Int, plain: Boolean, byLoudness: Boolean, prevGain: Float): Levelled {
        // A squeal from the voice model is brought down first, on every path (Loudness.tameBursts, report 207).
        val samples = input.copyOf()
        val bursts = Loudness.tameBursts(samples, sampleRate)
        var peak = 0f
        for (s in samples) { val a = abs(s); if (a > peak) peak = a }
        val wanted = if (byLoudness) min(Loudness.gainFor(samples, sampleRate), Loudness.MAX_GAIN)
                     else if (peak > 0.01f) min(TARGET_PEAK / peak, MAX_GAIN) else 1f
        // Clamp the step from the previous utterance so one reply is level.
        val gain = if (prevGain <= 0f) wanted
                   else wanted.coerceIn(prevGain / MAX_GAIN_STEP, prevGain * MAX_GAIN_STEP)
        // By peak: soft-clip instead of hard-clipping at the ceiling. tanh squashes the
        // peaks so the whole waveform can be driven harder without the crackle a
        // hard clip produces, which is what actually makes speech sound louder:
        // perceived loudness tracks average level, not peak, and peak alone was
        // already maxed. Not on the plain path: what he chose there was played clean.
        // By loudness: the same on every path, only peaks above the knee rounded off.
        val drive = 1.7f
        val norm = tanh(drive)
        val out = ShortArray(samples.size)
        for (i in samples.indices) {
            val driven = when {
                byLoudness -> Loudness.shape(samples[i], gain)
                plain -> samples[i] * gain
                else -> tanh(samples[i] * gain * drive) / norm
            }
            out[i] = (driven.coerceIn(-1f, 1f) * 32767f).toInt().toShort()
        }
        return Levelled(out, gain, wanted, peak, bursts)
    }

    /**
     * Debug (TEST_LEVEL_BENCH, board 1384): how loud each line comes out on each path, by peak (today)
     * and by loudness. Builds the lines with the voice in use, plays nothing. One log line per line,
     * path and way: "LevelBench i=.. path=phone|car way=peak|loud lufs=.. peak=..".
     */
    /** Debug (report 207): one line built [times] times; how far its loudest 5 ms stands out, and bursts tamed. */
    fun burstBench(lang: String, text: String, times: Int) {
        val tts = offlineTts ?: run { Log.w(TAG, "BurstBench: no voice"); return }
        repeat(times) { i ->
            val audio = synthesize(tts, text, lang, null, measure = false)
            val raw = if (currentVoice?.kind == "supertonic") trimQuiet(audio.samples, audio.sampleRate) else audio.samples
            val over = Loudness.worstOver(raw, audio.sampleRate)
            val bursts = Loudness.tameBursts(raw.copyOf(), audio.sampleRate)
            var pk = 0f; for (v in raw) { val a = abs(v); if (a > pk) pk = a }
            Log.i(TAG, "BurstBench i=$i voice=${currentVoice?.kind} over=%.2f bursts=$bursts peak=%.3f lufs=%.2f".format(over, pk, Loudness.lufs(raw, audio.sampleRate)))
        }
        Log.i(TAG, "BurstBench done")
    }

    fun levelBench(lines: List<Pair<String, String>>) {
        val tts = offlineTts ?: run { Log.w(TAG, "LevelBench: no voice"); return }
        lines.forEachIndexed { i, (lang, text) ->
            val audio = synthesize(tts, text, lang, null, measure = false)
            val raw = if (currentVoice?.kind == "supertonic") trimQuiet(audio.samples, audio.sampleRate) else audio.samples
            for (car in listOf(false, true)) {
                val s = if (car) DeEss.process(raw, audio.sampleRate) else raw
                for (loud in listOf(false, true)) {
                    val lv = level(s, audio.sampleRate, car, loud, -1f)
                    val f = FloatArray(lv.pcm.size) { lv.pcm[it] / 32767f }
                    var pk = 0f; for (v in f) { val a = abs(v); if (a > pk) pk = a }
                    Log.i(TAG, "LevelBench i=$i lang=$lang chars=${text.length} path=${if (car) "car" else "phone"} way=${if (loud) "loud" else "peak"} lufs=%.2f peak=%.3f gain=%.2f".format(Loudness.lufs(f, audio.sampleRate), pk, lv.gain))
                }
            }
        }
        Log.i(TAG, "LevelBench done")
    }

    private suspend fun playAudio(built: FloatArray, sampleRate: Int, piece: Piece? = null) = withContext(Dispatchers.IO) {
        Log.i(TAG, "Playing ${built.size} samples at ${sampleRate}Hz")
        // The car's sound: harsh S sounds softened (DeEss, board 1379). The call path cuts those highs itself.
        val samples = if (plainPath) DeEss.process(built, sampleRate) else built
        val lv = level(samples, sampleRate, plainPath, levelByLoudness, lastGain)
        lastGain = lv.gain
        val shortSamples = lv.pcm
        Log.i(TAG, "level: peak=%.3f gain=%.2fx (wanted %.2fx)%s bursts=%d".format(lv.peak, lv.gain, lv.wanted, if (levelByLoudness) " by loudness" else "", lv.bursts))
        // A squeal brought down goes to the hub's log too, so a report like 207 can be checked against it.
        if (lv.bursts > 0) onLog?.invoke("Voice: a loud burst in this line was brought down (${lv.bursts} x 5 ms, gain %.1fx)".format(lv.gain))

        // Route to the LOUDSPEAKER, not the earpiece.
        //
        // USAGE_VOICE_COMMUNICATION is used so AEC can cancel our own output from
        // the mic (that is what stops TTS triggering barge-in). The side effect is
        // that Android routes it exactly like a phone call, i.e. out of the little
        // earpiece at the top of the phone. Measured on device: STREAM_VOICE_CALL
        // was already at max volume 15/15 with "Devices: earpiece(1)", so it was
        // never a gain problem, it was the wrong speaker - easily 20+ dB.
        //
        // Only overridden when the current device IS the earpiece, so a connected
        // Bluetooth headset or wired headphones keep the audio they should get.
        if (!plainPath) toLoudspeaker()

        // The speaker the piece before left open, when it is the same kind (task 1107).
        val open = audioTrack
        val reuse = keptTrack && open != null && keptRate == sampleRate && keptPlain == plainPath &&
            open.state == AudioTrack.STATE_INITIALIZED
        keptTrack = false
        if (!reuse && open != null && audioTrack === open) {
            // A kept speaker of another kind: close it, then a new one.
            try { open.stop() } catch (_: Exception) {}
            try { open.release() } catch (_: Exception) {}
            audioTrack = null
        }

        val minBuf = AudioTrack.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val bufSize = maxOf(minBuf, shortSamples.size * 2)
        if (!reuse) Log.i(TAG, "AudioTrack: minBuf=$minBuf, bufSize=$bufSize")

        val track = if (reuse) open!! else AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder()
                // VOICE_COMMUNICATION routes through the telephony audio path.
                // When AudioManager is in MODE_IN_COMMUNICATION, AEC can cancel this output
                // from the mic signal — preventing Piper TTS bleed from triggering barge-in.
                .setUsage(if (plainPath) AudioAttributes.USAGE_MEDIA else AudioAttributes.USAGE_VOICE_COMMUNICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setAudioFormat(AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(sampleRate)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
            .setBufferSizeInBytes(bufSize)
            .build()
        if (!reuse) { audioTrack = track; trackFrames = 0L }
        dev.pan.app.debug.AecDump.ref(shortSamples, sampleRate)
        val base = trackFrames
        val target = base + shortSamples.size
        if (!reuse) track.play()
        // The benchmark's "PAN started talking". Output latency after this is the
        // device's, and the acoustic run measures it.
        VoiceEvents.emit("tts_play_start", "frames" to shortSamples.size, "rate" to sampleRate, "kept" to reuse)
        onPlayStart?.invoke()
        if (piece != null && (!reuse || track.playbackHeadPosition >= base)) piece.play = SystemClock.elapsedRealtime()
        // Written in steps that never block, so a barge-in (stop() from another thread) is never
        // stuck behind a full buffer: a kept speaker can still be playing the piece before.
        var written = 0
        while (written < shortSamples.size && isActive && audioTrack === track) {
            val n = try { track.write(shortSamples, written, shortSamples.size - written, AudioTrack.WRITE_NON_BLOCKING) } catch (_: Exception) { -1 }
            if (n < 0) break
            written += n
            if (n == 0) {
                if (piece != null && piece.play == 0L && track.playbackHeadPosition >= base) piece.play = SystemClock.elapsedRealtime()
                delay(10)
            }
        }
        trackFrames = base + written
        Log.i(TAG, "Wrote $written/${shortSamples.size} samples${if (reuse) " to the open speaker" else ""}, state=${track.playState}")
        // Wait for playback to ACTUALLY finish, not for a computed duration.
        //
        // WHAT WAS BROKEN: this slept for (sample count / rate) + 100ms and then
        // stopped the track. But play() does not begin output instantly and
        // write() of a large buffer takes time of its own, so that margin
        // expired while audio was still queued - and stop() cut it. The symptom
        // was the last word (or syllable) being clipped off every utterance,
        // worst at 44.1kHz where the buffer holds more samples.
        //
        // playbackHeadPosition counts frames the hardware has actually played,
        // so waiting on it is exact regardless of startup latency or buffer size.
        val durationMs = (samples.size.toLong() * 1000) / sampleRate
        val left = (target - track.playbackHeadPosition).coerceAtLeast(0L)
        var deadline = System.currentTimeMillis() + left * 1000 / sampleRate + 2000  // never hang
        var keep = false
        try {
            while (isActive &&
                   track.playbackHeadPosition < target &&
                   System.currentTimeMillis() < deadline) {
                delay(20)
                if (piece != null && piece.play == 0L && track.playbackHeadPosition >= base) piece.play = SystemClock.elapsedRealtime()
                if (held) deadline += 20   // time spent held is not time spent playing
            }
            if (piece != null) {
                if (piece.play == 0L) piece.play = SystemClock.elapsedRealtime()
                piece.end = SystemClock.elapsedRealtime()
            }
            // Another piece is already queued: leave the speaker open for it, with no wait.
            keep = isActive && pending.get() > 1 && audioTrack === track
            // A final grace period: the head position reaching the last frame means it
            // was handed to the mixer, not that it left the speaker.
            if (!keep) delay(120)
        } finally {
            // CUT, do not drain. AudioTrack.stop() on a STREAM-mode track plays out
            // everything already written, and bufSize above is deliberately large
            // enough to hold the WHOLE utterance - so stopping used to play the rest
            // of the sentence. That is the tail you hear talking over you after a
            // barge-in. flush() is the only call that discards queued audio, and it
            // is legal only while paused or stopped.
            val interrupted = !isActive
            if (interrupted && piece != null) { piece.cut = true; if (piece.end == 0L) piece.end = SystemClock.elapsedRealtime() }
            val played = try { track.playbackHeadPosition } catch (_: Exception) { -1 }
            if (keep && !interrupted && audioTrack === track) {
                keptTrack = true; keptRate = sampleRate; keptPlain = plainPath
            } else
            // stop() may have already taken and released this track; only clean up
            // the one we still own, or we double-release.
            if (audioTrack === track) {
                if (interrupted) {
                    try { track.pause() } catch (_: Exception) {}
                    try { track.flush() } catch (_: Exception) {}
                }
                try { track.stop() } catch (_: Exception) {}
                try { track.release() } catch (_: Exception) {}
                audioTrack = null
            }
            Log.i(TAG, "Playback ${if (interrupted) "CUT" else if (keep) "done, speaker kept for the next piece" else "done"} (${durationMs}ms, played $played/$target frames)")
            VoiceEvents.emit("tts_play_end", "cut" to interrupted, "played" to played,
                "frames" to shortSamples.size, "rate" to sampleRate)
        }
    }

    fun stop() {
        // Cancel EVERY queued utterance, not just the most recent. speakJob only
        // ever held the last one, so a barge-in used to silence one sentence and
        // let the rest of the queue play on.
        VoiceEvents.emit("tts_stop")
        held = false
        // The piece being played goes to onPiece, marked cut, before quiet is reported: quiet is
        // when the record of what was said leaves, and the cancelled job's own hand-over came after
        // it, so a stopped reply was recorded without its last piece (board 1375).
        playing?.let { p ->
            if (p.play > 0 && !p.handed) {
                p.cut = true
                if (p.end == 0L) p.end = SystemClock.elapsedRealtime()
                p.handed = true
                runCatching { onPiece?.invoke(p) }
            }
        }
        playing = null
        scope.coroutineContext.cancelChildren()
        speakJob = null
        pending.set(0)
        onSpeakingStateChanged?.invoke(false)
        // pause + flush BEFORE stop. stop() alone DRAINS the buffer, so a barge-in
        // used to be followed by the rest of the sentence playing over the user.
        // Take the reference first so playAudio's finally sees it is no longer the
        // owner and does not release the same track twice.
        val t = audioTrack
        audioTrack = null
        try { t?.pause() } catch (_: Exception) {}
        try { t?.flush() } catch (_: Exception) {}
        try { t?.stop() } catch (_: Exception) {}
        try { t?.release() } catch (_: Exception) {}
    }

    fun destroy() {
        stop()
        try { offlineTts?.release() } catch (_: Exception) {}
        offlineTts = null
        scope.cancel()
    }

    private fun extractTarBz2(tarFile: File, destDir: File) {
        // Use ProcessBuilder to run tar (available on Android)
        try {
            val pb = ProcessBuilder("tar", "xjf", tarFile.absolutePath, "-C", destDir.absolutePath)
            pb.redirectErrorStream(true)
            val p = pb.start()
            val output = p.inputStream.bufferedReader().readText()
            val exitCode = p.waitFor()
            if (exitCode != 0) {
                Log.e(TAG, "tar extract failed ($exitCode): $output")
            }
        } catch (e: Exception) {
            Log.e(TAG, "tar extract exception: ${e.message}")
            // Fallback: try bzip2 + tar separately via Java
        }
    }

    private suspend fun downloadFile(url: String, dest: File, totalSize: Long, onProgress: ((Float) -> Unit)?) =
        withContext(Dispatchers.IO) {
            val tmp = File(dest.parent, dest.name + ".tmp")
            URL(url).openConnection().apply {
                connectTimeout = 15000; readTimeout = 30000
            }.getInputStream().use { input ->
                FileOutputStream(tmp).use { output ->
                    val buf = ByteArray(8192)
                    var dl = 0L; var n: Int
                    while (input.read(buf).also { n = it } != -1) {
                        output.write(buf, 0, n); dl += n
                        if (totalSize > 0) onProgress?.invoke(dl.toFloat() / totalSize)
                    }
                }
            }
            tmp.renameTo(dest)
        }
}
