package dev.pan.app.stt

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.os.SystemClock
import android.util.Log
import com.k2fsa.sherpa.onnx.EndpointConfig
import com.k2fsa.sherpa.onnx.EndpointRule
import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.OnlineModelConfig
import com.k2fsa.sherpa.onnx.OnlineRecognizer
import com.k2fsa.sherpa.onnx.OnlineRecognizerConfig
import com.k2fsa.sherpa.onnx.OnlineStream
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig
import com.k2fsa.sherpa.onnx.SileroVadModelConfig
import com.k2fsa.sherpa.onnx.Vad
import com.k2fsa.sherpa.onnx.VadModelConfig
import dagger.hilt.android.qualifiers.ApplicationContext
import dev.pan.app.BuildConfig
import dev.pan.app.debug.TestAudio
import dev.pan.app.debug.VoiceEvents
import dev.pan.app.util.CpuBoost
import kotlinx.coroutines.*
import java.io.File
import java.io.FileOutputStream
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean
import javax.inject.Inject
import javax.inject.Singleton

/**
 * SherpaStreamingStt - continuous recognition, no turns.
 *
 * WHY THIS EXISTS. GoogleStreamingStt uses Android's SpeechRecognizer, which is
 * turn-based by construction: it recognises ONE utterance and then has to be
 * restarted. Its own header says so ("Automatically restarts after each
 * utterance to stay always-listening"). That restart is a real seam in the
 * audio - it is where the first word of a sentence goes missing - and the
 * utterance boundary is decided by a silence timeout measured in SECONDS, which
 * is most of why talking to PAN feels like radio and not like a phone call.
 *
 * This engine has no seam. ONE AudioRecord and ONE OnlineStream are opened when
 * listening starts and are never torn down until it stops. Audio flows in
 * continuously; text comes out continuously.
 *
 * The recogniser, not a timeout, decides when a thought ended: isEndpoint() is
 * evaluated on the decoded stream, so "he stopped talking" is a property of what
 * was said rather than of how long the microphone was quiet. ENDPOINT_SILENCE_S
 * below is ~1s against Google's 3-4s, and it is a real dial we can turn.
 *
 * It also keeps listening while PAN is speaking. VOICE_COMMUNICATION plus the
 * hardware AEC is the same recipe BargeInMonitor already proved works on this
 * phone, but because this engine transcribes instead of measuring energy, an
 * interruption arrives as WORDS. A door slam has no words. That is a better
 * discriminator than any threshold, and it is why BargeInMonitor is not started
 * alongside this engine (see PanForegroundService) - two AudioRecords competing
 * for one microphone is also a good way to get a device-specific init failure.
 *
 * Model: sherpa-onnx streaming zipformer transducer, 20M params, int8. ~45MB,
 * downloaded once on first run. sherpa-onnx itself is NOT a new dependency - the
 * same AAR already ships for Piper TTS and has carried the streaming ASR classes
 * all along.
 */
@Singleton
class SherpaStreamingStt @Inject constructor(
    @ApplicationContext private val context: Context
) : SttEngine {
    /** On a car unit (no real battery): stricter holds while PAN speaks (board 1341). */
    private val carUnit by lazy { dev.pan.app.sensor.SensorContext.isCarUnit(context) }

    companion object {
        private const val TAG = "SherpaSTT"
        private const val SAMPLE_RATE = 16000

        // Speech this recent means he is still talking (stillTalking). Longer than the gap
        // between words, shorter than the pause a turn ends on.
        private const val STILL_TALKING_MS = 300L

        // Trailing silence that raises a CANDIDATE end-of-turn. Deliberately
        // short: it is no longer the decision, only the moment the decision is
        // made. Smart Turn (a model that LISTENS to the last 8 s) plus the
        // dangling-word rule in isTurnComplete() decide whether to commit or keep
        // listening. A fixed silence timer cannot tell "what is the capital of
        // peru" (finished) from "I want you to" (obviously not).
        private const val ENDPOINT_SILENCE_S = 0.35f
        // Ceiling for an utterance the detector thinks is INCOMPLETE. If he
        // genuinely trailed off mid-sentence we still have to answer something,
        // so this is the point where we stop waiting and commit anyway.
        private const val INCOMPLETE_MAX_WAIT_MS = 1400L
        // While he reads out a number or spells a word (ReadingOut, board 1150), the line is never
        // finished at a pause and the wait for the next group is longer than for a trailing word.
        private const val READING_MAX_WAIT_MS = 2200L
        // The same ceiling while interpreting. See SttEngine.interpreting.
        private const val INTERPRETING_MAX_WAIT_MS = 600L
        // A pause Smart Turn hears as clearly unfinished gets longer. PAN talked over people who
        // paused inside a long sentence (fake_person.py, 2026-11-06). A finished line scores high,
        // so it does not pay for this.
        private const val INTERPRETING_UNFINISHED_WAIT_MS = 1000L
        private const val UNFINISHED_P = 0.5f
        // Silence before the interpreter's ear starts on the turn: three VAD windows. It costs
        // nothing if he goes on, so it does not wait for EOT_VAD_SILENCE_MS.
        private const val EAR_SILENCE_MS = 96L

        // FLOW MODE. Another turn committed this recently means he is still
        // talking - explaining something, not asking a series of questions.
        private const val FLOW_WINDOW_MS = 2500L
        // While in flow, a grammatically complete clause is NOT enough to commit;
        // he has to actually stop. Measured need: one monologue produced eleven
        // commits and PAN answered nine of them ("Right." / "Understood." /
        // "Got it.") while he was mid-explanation, because every clause he
        // finished looked like a finished turn. A clause boundary is not a turn
        // boundary. The first utterance still commits at ENDPOINT_SILENCE_S.
        private const val FLOW_SILENCE_MS = 1100L
        // Silence with no speech in it at all. Longer, so a pause before you
        // actually start talking is not treated as a finished sentence.
        private const val ENDPOINT_SILENCE_NO_SPEECH_S = 2.4f
        // Hard ceiling on a single utterance so one long ramble still commits.
        private const val ENDPOINT_MAX_UTTERANCE_S = 20.0f

        // Smart Turn's window: it listens to the last 8 s of the current turn.
        private const val TURN_AUDIO_MAX = 8 * SAMPLE_RATE
        // A turn with no words is sent to the hub only with this much sound (pre-roll and the
        // closing pause included): a short knock or a breath is not worth a trip.
        private const val UNHEARD_MIN_SAMPLES = SAMPLE_RATE * 6 / 5
        // The whole turn is kept so the hub can transcribe it again with Parakeet; a turn longer
        // than this is not sent and the hub gets the ear's words only. Was 20 s: in the car (Dec 6)
        // his lines ran 25 to 30 s, the start fell off, the app dropped the sound the hub already
        // had streamed whole, and the car's garbled words were used for 3 of 10 lines. A turn's
        // endpoints (the 20 s rule below) do not end the turn, so it can run longer than that.
        private const val UTT_AUDIO_MAX = 60 * SAMPLE_RATE
        // Longest we wait for a verdict before deciding on the words alone. The
        // model takes tens of ms; this only fires if the phone is badly loaded,
        // and it is logged when it does, so a slow model can never go unnoticed
        // or leave him hanging.
        private const val TURN_JUDGE_TIMEOUT_MS = 800L
        // Dec 11: the wait above now fits each device's own look times (JudgeCost.kt, board 1342):
        // 800 ms on a fast phone, up to 1.6 s on a slow car unit, so its verdict is not dropped.
        private val judgeCost = JudgeCost()

        // Echo window. GoogleStreamingStt needs 8000ms because its finals land
        // 4-5s after PAN speaks - it waits out its own silence timeout first.
        // Here a final lands ~1s after the audio ends, so the window to catch
        // PAN's own voice coming back through the speaker is much tighter, and a
        // tighter window is less likely to eat a genuine follow-up that happens
        // to reuse PAN's words.
        private const val TTS_ECHO_WINDOW_MS = 3000L

        // 70M zipformer, not the 20M one this started on. The small model
        // turned "what do you think I should do today" into "but do you think i
        // should do to day" and heard "'s all my computer on my honest meant"
        // out of a real sentence. 27MB more, downloaded not bundled, and the
        // APK does not grow either way.
        private const val MODEL_REPO =
            "https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-en-2023-06-26/resolve/main"
        // Verified sizes, so a truncated download cannot masquerade as a good one.
        private val MODEL_FILES = mapOf(
            "encoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx" to 71_083_163L,
            "decoder-epoch-99-avg-1-chunk-16-left-128.onnx"      to  2_092_621L,
            "joiner-epoch-99-avg-1-chunk-16-left-128.int8.onnx"  to    259_335L,
            "tokens.txt"                                         to      5_048L,
            "silero_vad.onnx"                  to  1_807_522L,
        )
        // Files that do not live in MODEL_REPO. silero_vad.onnx was never in the
        // zipformer repo (404): the Pixel only had it from an old copy, so every
        // fresh install (the car head unit, 2026-11-14) failed here and the mic
        // never started. This copy is the same 1,807,522 bytes.
        private val MODEL_URLS = mapOf(
            "silero_vad.onnx" to "https://huggingface.co/csukuangfj/vad/resolve/main/silero_vad.onnx",
        )

        // Silero speaks in 512-sample windows at 16kHz (32ms). Not a free choice.
        private const val VAD_WINDOW = 512
        private const val VAD_THRESHOLD = 0.5f
        // Keep feeding this long after speech drops. MUST exceed
        // ENDPOINT_SILENCE_S or the recogniser never sees the trailing
        // silence that tells it the thought ended, and nothing ever commits.
        private const val VAD_HANGOVER_MS = 1500L
        // Sustained speech required to call it an interruption while PAN is
        // talking. Raised from 400ms: PAN's own voice sustains far longer than
        // that, so 400 was satisfied by the echo itself.
        private const val BARGE_IN_SPEECH_MS = 700L
        // Speech dips between syllables. The run only ends after this long with nothing over the
        // threshold: when one quiet 32 ms window ended it, "actually no, forget that, what about
        // a hybrid" took 3.3 s to stop PAN (conversation test, 2026-11-05).
        private const val BARGE_IN_GAP_MS = 160L
        // WORDS over PAN (docs/TURN-TAKING.md, row 4). "Wait," and "stop," last a quarter of a
        // second: the 0.7 s rule never saw them, PAN only stopped 0.7 s into the phrase after
        // them, 1.5 to 1.8 s from the first sound, and the word itself was lost (voicebench on
        // the OnePlus Pad, 2026-11-15). So a loud run this long is read on a stream of its own,
        // again every BARGE_WORDS_EVERY_MS while it lasts and once when it ends, with this much
        // audio from before it. A real word that PAN is not saying stops PAN; "mm hmm" and
        // PAN's own words coming back do not.
        private const val BARGE_WORDS_MIN_MS = 200L
        /**
         * Hold, then decide. On a real phone the call path's echo canceller eats a voice that
         * talks over PAN: of a "stop" said across the room the Pixel's speech detector caught
         * 0.1 to 0.2 s, and the reading was "WELL", "ONE", "NONE" (48 clips, 2026-11-15; 9 of 36
         * stop lines stopped PAN, 7 of 12 "yeah"s did too, both by luck). So PAN's voice is held
         * the moment a voice is heard over it, the canceller has nothing left to cancel, and
         * what he says next is read clean. Then PAN stops for good or carries on.
         */
        private const val BARGE_PAUSE_MS = 96L
        // The car unit (Dec 8, board 1341): its loud speakers leave peaks of PAN's own voice over the
        // echo gate, and 101 and 160 ms runs of them held PAN mid-sentence twice ("it hears itself and
        // cuts out"). There a hold needs the speech detector too and this long a run; his "stop" is longer.
        private const val CAR_BARGE_PAUSE_MS = 300L
        // Quiet after a sound that did not stop PAN, before it carries on.
        private const val BARGE_RESUME_AFTER_MS = 900L
        // The same quiet when the sound read clean as listening ("yeah", "mm hmm", "right") and
        // nothing else (board 1149, the owner Nov 29): PAN carries on almost at once instead of
        // sitting a second on every "yeah". A sound that read as nothing still waits the full time:
        // a chewed "stop" reads as nothing too.
        private const val BACK_RESUME_AFTER_MS = 250L
        // Never held longer than this without a decision.
        private const val BARGE_PAUSE_MAX_MS = 4000L
        /**
         * "Mm-hm" from PAN while he pauses in the middle of a thought (Settings, off unless he
         * turns it on). Only on a pause Smart Turn hears as unfinished, in a turn already this
         * many words long, once per pause and not more often than BACK_EVERY_MS. It is not a
         * line: "PAN is talking" stays false, so the turn stays open and nothing is cut.
         */
        @Volatile var backchannelOn = false
        private const val BACK_AFTER_MS = 450L
        private const val BACK_EVERY_MS = 12_000L
        private const val BACK_MIN_WORDS = 6
        // Only when Smart Turn is this sure he is not done, and the words do not read as done
        // either: at 0.48 it said "mm-hm" to "how long does it take to boil an egg" and then
        // answered 0.2 s later (voicebench 2026-11-15).
        private const val BACK_MAX_P = 0.2f
        // Its own sound must not count as him talking again.
        private const val BACK_TAIL_MS = 250L
        /**
         * Debug (TEST_READ_BELOW): while PAN talks, read the last second every 300 ms whatever
         * the level and only report it (`below_words`), never act. For measuring what PAN's own
         * echo reads as on a loudspeaker device, where nobody gets over the level gate.
         */
        @Volatile var readBelowGate = false
        // A run that has ENDED is read from this length: "wait," and "stop," were 260 ms of
        // speech by the VAD but under 200 ms over the level, and were never read.
        private const val BARGE_WORDS_MIN_ENDED_MS = 64L
        // Silence pushed after the audio so the recogniser gives up its last word. The same as
        // FLUSH_PAD_S: at 0.3 s "wait" came back empty and "stop" as "STO" (Pad, 2026-11-15).
        private const val BARGE_WORDS_PAD_S = 0.66f
        private const val BARGE_WORDS_EVERY_MS = 250L
        private const val BARGE_WORDS_LEAD_MS = 250L
        // A run that ended longer ago than this is not read any more.
        private const val BARGE_WORDS_LATE_MS = 600L
        // Sound alone, with no word the recogniser could read, still stops PAN after this long:
        // someone speaking a language the phone's ear does not know. Not while music plays.
        private const val BARGE_IN_LEVEL_MS = 1500L
        // Listening, not interrupting.
        // With what the recogniser writes for "yeah" under PAN's voice ("yet", "year").
        private val BACKCHANNEL = setOf("mm", "hmm", "hm", "mhm", "mmhmm", "uh", "huh", "um", "ah", "oh",
            "yeah", "yea", "yah", "ya", "yet", "year", "yes", "yep", "yup", "right", "ok", "okay", "sure",
            "i", "see", "cool", "nice", "wow", "true", "exactly", "got", "it", "a", "the", "and", "so")
        // "mm hmm" comes out as "M M", "MC", "HM", "MHM": hums, not words.
        private val HUM = Regex("^(m+c?|h+m+|m+h+m*|u+h+|a+h+|o+h+|e+h+|h+)$")
        // These stop PAN even alone.
        // With how the recogniser writes them under PAN's voice ("wait" came out as "WEIGHT").
        private val STOP_LIKE = Regex("^s[tnmpkclwhq]")
        // Board 1261: how long ΠAN waits on the hub's "was that for ΠAN?", and how long the same talk
        // (the TV, someone else) is let be after a "no".
        private const val OVER_ASK_MS = 800L
        private const val OVER_IGNORE_MS = 4000L
        private val STOP_WORDS = setOf("stop", "wait", "weight", "await", "no", "nope", "nah", "hey", "pan",
            "don't", "dont", "shut", "silence", "shush",
            "pam", "hold", "actually", "quiet", "enough", "pause", "sorry", "but", "what", "why", "how",
            "when", "where", "who", "never", "listen", "excuse")

        /** What was heard over PAN is only listening sounds: no stop word, no real word. */
        internal fun onlyListening(heard: String?): Boolean {
            val words = (heard ?: "").lowercase().replace(Regex("[^\\p{L}' ]+"), " ").split(' ').filter { it.isNotBlank() }
            if (words.isEmpty()) return false
            if (words.any { w -> STOP_WORDS.any { it == w || (w.length >= 3 && it.startsWith(w)) } }) return false
            if (words.any { STOP_LIKE.containsMatchIn(it) && it !in BACKCHANNEL }) return false
            return words.all { it in BACKCHANNEL || HUM.matches(it) || it.length < 2 }
        }

        // A VAD CANNOT TELL PAN'S VOICE FROM HIS. Both are speech, and Silero is
        // right to say so - the echo left after AEC is quieter, not less speechy.
        // That is why VAD-alone cut PAN off on every reply, and why BargeInMonitor
        // needed energy: he is close to the microphone and the residual is not.
        // These three numbers are BargeInMonitor's, which were tuned on this exact
        // handset after it kept interrupting itself.
        //
        // Measure the residual for this long after TTS starts, before trusting
        // any level. AEC needs time to converge; judging earlier under-measures
        // the worst-case bleed and every hard consonant then reads as a person.
        private const val CALIBRATION_MS = 1200L
        // He has to exceed the measured residual by this much.
        private const val BARGE_IN_HEADROOM = 2.2f
        // Floor, so near-silence during TTS cannot produce a tiny threshold that
        // anything clears. 500/32768 in the 16-bit units BargeInMonitor used.
        private const val BARGE_IN_MIN_RMS = 500f / 32768f
        // The room rings on after PAN stops, and Silero calls that speech. With nothing cancelling
        // it, that opened a turn for the ear after 11 to 14 lines in 18, and none at this length
        // (evals/ears/sim_mic.py, 2026-11-06). Whoever talks in this time is still in the pre-roll.
        private const val ECHO_TAIL_MS = 300L
        // Pre-roll kept so the words that INTERRUPT are not lost: the
        // recogniser is not being fed while PAN speaks, so without this the
        // first half-second of the interruption would be gone.
        private const val PREROLL_MS = 600L
        // A barge-in is only called about a second into the interruption, so it needs more.
        private const val BARGE_PREROLL_MS = 1200L
        // A Smart Turn verdict this sure ends the turn even when the last word is on
        // the DANGLING list. Questions end on those words all the time: "how many legs
        // does a spider have" scored 0.99 and was still held 1.4 s for ending on
        // "have" (voicebench, 2026-11-02). Unsure fragments like "I want you to"
        // score well below this, so the word veto still catches them.
        private const val STRONG_TURN_P = 0.9f

        // Silence the VAD must hear before Smart Turn is asked: Pipecat's default for the
        // same model. This used to wait for the recogniser's endpoint, which fires 0.9-1 s
        // after he stops (chunk lookahead plus 0.35 s of decoded silence), and the verdict
        // then usually missed the judge timeout: commits landed at 1.15-1.4 s after his
        // last word, most with no verdict at all (voicebench, 2026-11-02).
        private const val EOT_VAD_SILENCE_MS = 200L
        // JUDGING ALL THE WAY THROUGH A PAUSE (docs/TURN-TAKING.md, row 1). On the Pad
        // (2026-11-15) a sure turn went out 380 to 460 ms after his last word: 200 ms of quiet,
        // then 150 to 250 ms for Smart Turn, then 50 to 100 ms to flush the recogniser. And a
        // whole sentence it misjudged at 0.2 s ("tell me a short joke", 0.15) waited for the one
        // second look at 0.65 s and went out at 840 to 900 ms.
        // So: a first look this soon after he goes quiet, which only counts when it is sure, with
        // the usual look at EOT_VAD_SILENCE_MS running beside it if it has not answered by then.
        private const val JUDGE_EARLY_MS = 96L
        // Not on a chip where one look takes this long (the car's): two at once make both late.
        private const val JUDGE_EARLY_MAX_COST_MS = 400L
        // While a turn is held as unfinished, look again each time the pause has grown this much.
        // These looks between the first and REJUDGE_MS, and after it, only count when sure:
        // more looks must not mean more chances to cut him off at a pause for thought.
        private const val REJUDGE_STEP_MS = 200L
        // Zeros pushed through the recogniser at decision time. A streaming zipformer
        // emits a word only after hearing ~0.5 s past it, so 0.2-0.7 s into a pause his
        // last word is often still inside it; this pushes it out now. The sherpa-onnx
        // examples flush these models with the same 0.66 s.
        private const val FLUSH_PAD_S = 0.66f
        // Second Smart Turn verdict for a pause the first one called unfinished. Late enough
        // for the silence to count, early enough to beat INCOMPLETE_MAX_WAIT_MS by ~0.6 s.
        private const val REJUDGE_MS = 650L
        // The same look while interpreting, early enough to beat INTERPRETING_MAX_WAIT_MS.
        private const val INTERPRETING_REJUDGE_MS = 380L
    }

    // Words a finished sentence does not end on. Kept deliberately small and
    // obvious - a long list starts guessing, and a wrong 'incomplete' only costs
    // INCOMPLETE_MAX_WAIT_MS while a wrong 'complete' truncates him mid-sentence.
    private val DANGLING = setOf(
        "a", "an", "the", "my", "your", "our", "their", "his", "her",
        "to", "of", "in", "on", "at", "for", "with", "from", "by", "into", "about",
        "and", "or", "but", "so", "because", "if", "when", "while", "that", "than",
        "is", "are", "was", "were", "be", "been", "am", "do", "does", "did",
        "can", "could", "will", "would", "should", "shall", "may", "might", "must",
        "have", "has", "had",
        "very", "really", "just", "uh", "um", "er",
        // NOT pronouns. "how old are you" and "what about you" end on one and are
        // finished; holding them cost 1428ms and he repeated himself, so the
        // recogniser heard "how old are you how old are you". A dangling SUBJECT
        // pronoun cannot be told from a trailing object pronoun by last word alone,
        // and a wrong "incomplete" is the more visible failure.
        // NOT "like" either - "what is it like" is a complete question.
    )

    private val modelDir = File(context.filesDir, "asr-model")

    // NO SHARED NATIVE HANDLES.
    //
    // These were fields, and rapid mute-toggling proved why that is fatal: a
    // second read loop started before the first had exited, overwrote them, and
    // then one loop released what the other was still calling into. The logs
    // showed it plainly - two "streaming (continuous...)" lines two seconds
    // apart on different threads - and the process died with
    //   Scudo ERROR: invalid chunk state when deallocating  (Vad_compute)
    // and then a SIGSEGV. Every handle now lives as a local inside the
    // coroutine that uses it, so two loops cannot see each other's memory even
    // if they briefly overlap.
    //
    // The recognizer is the one exception. Building it takes ~2 s, and rebuilding it on every
    // unmute lost his first words (2026-11-03). Only one loop ever runs now (startListening
    // joins the old loop first, and does nothing while one is starting or running), and the
    // recognizer is freed only after destroy(), by the last loop or by destroy itself.
    private val recLock = Any()
    @Volatile private var warmRec: OnlineRecognizer? = null
    @Volatile private var destroyed = false

    private fun recognizer(): OnlineRecognizer =
        synchronized(recLock) { warmRec ?: buildRecognizer().also { warmRec = it } }

    /** Build the recognizer while muted, so the first unmute starts listening at once. */
    fun warmUp() {
        scope.launch {
            if (destroyed || warmRec != null || !isModelReady()) return@launch
            runCatching { recognizer() }
                .onSuccess { log("recognizer ready (muted)") }
                .onFailure { log("recognizer warm-up FAILED: ${it.message}") }
        }
    }

    private var readJob: Job? = null
    // The loop stopListening() cancelled, still closing. Car, Dec 11: mute and unmute in the same
    // second (the updater turning the mic on as the car seat turned it off and on) started a new loop
    // while the old one was still in its finally; the old one then logged "released" after the new
    // one's "AEC attached", and the ear wrote no words for the rest of the drive while the hub heard
    // him fine. The next start waits for this one too (board 1381).
    private var closingJob: Job? = null

    private var callback: ((String, Boolean) -> Unit)? = null
    private var _enabled = true
    private val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())

    override var isListening: Boolean = false
        private set

    // The entire point of this engine.
    override val listensThroughTts = true

    override var onLog: ((String) -> Unit)? = null
    override var isTtsSpeaking: (() -> Boolean)? = null
    /** Hold PAN's voice where it is (true when it could), and let it carry on. */
    var onPauseTts: (() -> Boolean)? = null
    var onResumeTts: (() -> Unit)? = null
    /**
     * Board 1261 (the owner Dec 9): ΠAN stops when he says something meant for it and keeps going for
     * other people, the TV or the radio. Given words said over ΠAN (no stop word in them), answers
     * whether they were meant for ΠAN (the hub, by meaning: POST /api/v1/voice/over); null when it
     * cannot tell, which stops ΠAN as before. Set by the service.
     */
    var askOver: (suspend (String) -> Boolean?)? = null
    /** Plays the soft "mm-hm" and says how long it is in ms, or 0 when it did not play. */
    var onBackchannel: (() -> Long)? = null
    // When the sound of the current reply began. 0 until it does.
    @Volatile private var soundAt = 0L
    override fun onTtsSound() {
        if (soundAt == 0L) soundAt = System.currentTimeMillis()
    }
    override var onInterrupt: (() -> Unit)? = null
    @Volatile private var speechStartListener: (() -> Unit)? = null
    override fun onSpeechStart(listener: () -> Unit) { speechStartListener = listener }
    @Volatile override var queryPending: Boolean = false
    @Volatile override var waitsForAnswer: Boolean = false

    override var enabled: Boolean
        get() = _enabled
        set(value) {
            _enabled = value
            if (!value) stopListening()
            else if (!isListening && callback != null) startListening(callback!!)
        }

    /**
     * The word half of "has he finished a thought?". Smart Turn is the other half.
     *
     * This used to be the whole decision, on the assumption that the real turn
     * models were too heavy for the phone - LiveKit's is a 165MB Qwen fine-tune
     * with a BPE tokenizer. Smart Turn v3.2 turned out to be 8.7MB and to take
     * AUDIO, not text, so it now runs on every pause (see SmartTurn.kt).
     *
     * This rule is KEPT as a veto for UNSURE verdicts (below STRONG_TURN_P), not
     * replaced. Hesitant fragments are exactly
     * where these models are least sure - the int8 build scored "I want you to"
     * anywhere from 0.25 to 0.63 depending on the runtime - and a sentence cannot
     * end on "to" whatever a model says. A wrong 'finished' cuts him off
     * mid-sentence; a wrong 'unfinished' only costs INCOMPLETE_MAX_WAIT_MS. So a
     * turn commits only when the model says done AND the last word is not dangling.
     */
    private fun isTurnComplete(text: String): Boolean {
        val words = text.lowercase().trim()
            .replace(Regex("[^a-z0-9' ]"), " ")
            .split(Regex("\\s+")).filter { it.isNotBlank() }
        if (words.isEmpty()) return false
        // Nothing can follow these and still be the same sentence ending here.
        if (words.last() in DANGLING) return false
        // "how much is", "i want to go" - a two-word fragment ending on a verb
        // particle is still mid-thought even though the last word is not dangling.
        if (words.size >= 2 && words[words.size - 2] in DANGLING && words.size < 4) return false
        return true
    }

    private fun log(msg: String) {
        Log.i(TAG, msg)
        onLog?.invoke("[STT] $msg")
    }

    // ---- echo bookkeeping ---------------------------------------------------
    // The last committed turn's audio, keyed by its text so a later turn can never be sent
    // with an earlier one's words. Set on the read loop, taken on the query path.
    @Volatile private var lastTurn: Pair<String, ShortArray>? = null

    override fun takeTurnAudio(text: String): ShortArray? {
        val t = lastTurn ?: return null
        if (t.first != text) return null
        lastTurn = null
        return t.second
    }

    // The same turn's sound as it went up while he talked (network/TurnStream.kt), keyed the same way.
    @Volatile private var lastTurnStream: Pair<String, dev.pan.app.network.TurnStream.Ticket>? = null

    override fun takeTurnStream(text: String): dev.pan.app.network.TurnStream.Ticket? {
        val t = lastTurnStream ?: return null
        if (t.first != text) return null
        lastTurnStream = null
        return t.second
    }

    // Text of the last turn that went out still sounding unfinished (INCOMPLETE_MAX_WAIT_MS ran out).
    @Volatile private var lastUnfinished: String? = null

    override fun turnUnfinished(text: String): Boolean = lastUnfinished == text

    // Text of the last turn whose words were all heard before PAN last started talking.
    @Volatile private var lastHeardBeforePan: String? = null

    override fun turnHeardBeforePan(text: String): Boolean = lastHeardBeforePan == text

    // The last window the VAD called speech while PAN was quiet, so it was him (or the room).
    @Volatile private var hisSpeechAt = 0L

    override fun stillTalking(): Boolean = System.currentTimeMillis() - hisSpeechAt < STILL_TALKING_MS

    // While PAN talks, nothing commits: the next sentence of its reply must not wait on that.
    @Volatile private var speechSinceCommit = false

    override fun turnOpen(): Boolean = speechSinceCommit && isTtsSpeaking?.invoke() != true

    @Volatile override var interpreting = false
    @Volatile override var ear: TurnEar? = null

    @Volatile private var stopAt = 0L

    override fun lastStopAt(): Long = stopAt

    private fun toPcm16(audio: FloatArray, len: Int): ShortArray =
        ShortArray(len) { i -> (audio[i].coerceIn(-1f, 1f) * 32767f).toInt().toShort() }

    // Same approach GoogleStreamingStt already uses and which is proven on this
    // phone: remember what PAN said, and subtract it if it comes back.
    private val recentTtsOutput = mutableListOf<String>()
    private val ttsTimestamps = mutableListOf<Long>()

    /** What a stretch of audio says, on a stream of its own. Runs off the audio thread. */
    private fun wordsOver(rec: OnlineRecognizer, frames: List<FloatArray>, pad: FloatArray): String {
        val s = rec.createStream("")
        try {
            for (w in frames) s.acceptWaveform(w, SAMPLE_RATE)
            s.acceptWaveform(pad, SAMPLE_RATE)
            s.inputFinished()
            while (rec.isReady(s)) rec.decode(s)
            return rec.getResult(s).text.trim()
        } finally {
            runCatching { s.release() }
        }
    }

    /**
     * Whether words heard while PAN talks are him cutting in. PAN's own words (its voice comes
     * back through the microphone) and "mm hmm" are not. A stop word or two real words count at
     * once. One other word counts only when the sound has [ended]: read half way through,
     * "mm hmm" came out as "IMMIT" and stopped PAN (voicebench on the Pad, 2026-11-15).
     */
    internal fun interrupts(heard: String, ended: Boolean, held: Boolean = false): Boolean {
        val now = System.currentTimeMillis()
        val pan = HashSet<String>()
        for (i in recentTtsOutput.indices) {
            if (now - ttsTimestamps[i] > TTS_ECHO_WINDOW_MS) continue
            pan.addAll(recentTtsOutput[i].split(' '))
        }
        val words = heard.lowercase().replace(Regex("[^\\p{L}' ]+"), " ").split(' ').filter { it.isNotBlank() }
        // PAN is asking his yes or no (a read-back): what he says over it is his answer, held or not.
        // Dec 8, the owner in the car: he had to hear the whole question before his yes counted. Two
        // causes: his "yes" was dropped as PAN's own echo because PAN had said "I need your yes" a
        // moment before, and a lone yes only counted once PAN was already held, which the car's loud
        // speakers rarely allow. Now only the piece being said (the question itself) is taken as echo,
        // and any word of his ends it. The hub still judges yes by meaning and by voice ID.
        if (waitsForAnswer) {
            val last = recentTtsOutput.lastOrNull()?.split(' ')?.toHashSet() ?: hashSetOf()
            return words.any { it.length >= 2 && !HUM.matches(it) && it !in last }
        }
        val his = words.filter { w ->
            w !in pan && !(w.length > 3 && pan.any { it.length > 3 && (it.contains(w) || w.contains(it)) })
        }
        // Also the start of one: "stop" under PAN's voice came out as "STO".
        if (his.any { w -> STOP_WORDS.any { it == w || (w.length >= 3 && it.startsWith(w)) } }) return true
        // One-letter pieces and hums are not words.
        val said = his.filter { it.length >= 2 && it !in BACKCHANNEL && !HUM.matches(it) }
        // PAN's voice is held. On a real phone the first word said over PAN reads as anything
        // ("stop" came out "WELL", "STUD", "AND"; "yeah" as "EVEN", "RUNNING"). The owner, 2026-11-15:
        // "yeah" and humming must not stop it, that makes no sense. So only what is safe to
        // act on: a stop word (above), a word that starts the way "stop" and "shut" do, which
        // is how half the chewed "stop"s still read ("SNAPPED", "SMOKE", "STUD", "SHE"), or
        // three real words, which is someone talking. Replayed on the Pixel recordings:
        // listening sounds stop PAN 1 of 22 (was 18), one "stop" alone 2 of 24 (was 18): he
        // says it twice, and the second one lands while PAN is held and reads clean.
        if (held) return said.any { STOP_LIKE.containsMatchIn(it) } || said.size >= 3
        return (said.size >= 2 && said.any { it.length >= 3 }) || (ended && said.any { it.length >= 4 })
    }

    override fun registerTtsOutput(text: String) {
        // Without punctuation: the recognizer never writes "sunny," or "night.".
        val lower = text.lowercase().replace(Regex("[^\\p{L}\\p{N}' ]+"), " ").trim()
        recentTtsOutput.add(lower)
        // About 0.4 s a spoken word; onTtsDone moves this to when PAN really stopped. At 80 ms a
        // word the window had closed before a long line even finished, and on a Bluetooth
        // speaker PAN heard its own sentence and answered it (OnePlus Pad test, Nov 15).
        ttsTimestamps.add(System.currentTimeMillis() + lower.split("\\s+".toRegex()).size * 400L)
        while (recentTtsOutput.size > 10) {
            recentTtsOutput.removeAt(0)
            ttsTimestamps.removeAt(0)
        }
    }

    override fun onTtsDone() {
        val now = System.currentTimeMillis()
        for (i in ttsTimestamps.indices) {
            if (now - ttsTimestamps[i] < 120_000L && ttsTimestamps[i] < now) ttsTimestamps[i] = now
        }
    }

    private fun stripEcho(text: String): String {
        val now = System.currentTimeMillis()
        var result = text.lowercase().trim()
        var removed = false
        for (i in recentTtsOutput.indices) {
            if (now - ttsTimestamps[i] > TTS_ECHO_WINDOW_MS) continue
            val ttsWords = recentTtsOutput[i].split("\\s+".toRegex()).filter { it.length > 2 }.toSet()
            if (ttsWords.isEmpty()) continue
            val resultWords = result.split("\\s+".toRegex()).toMutableList()
            val matched = mutableSetOf<Int>()
            for (tw in ttsWords) {
                for (j in resultWords.indices) {
                    if (j in matched) continue
                    if (resultWords[j] == tw || (resultWords[j].length > 3 && tw.length > 3 &&
                            (resultWords[j].contains(tw) || tw.contains(resultWords[j])))) {
                        matched.add(j); break
                    }
                }
            }
            if (matched.size > ttsWords.size * 0.8) {
                result = resultWords.filterIndexed { k, _ -> k !in matched }.joinToString(" ").trim()
                removed = true
            }
        }
        // A piece made only of words PAN just said is its tail coming back on its own: "night",
        // after the rest of "...rain late at night" had been taken out (OnePlus Pad test, Nov 15).
        if (!removed) {
            val heard = result.split("\\s+".toRegex()).filter { it.isNotBlank() }
            if (heard.isNotEmpty() && heard.size <= 6) {
                for (i in recentTtsOutput.indices) {
                    if (now - ttsTimestamps[i] > TTS_ECHO_WINDOW_MS) continue
                    val said = recentTtsOutput[i].split("\\s+".toRegex()).toSet()
                    if (heard.all { w -> w in said || (w.length > 3 && said.any { it.length > 3 && (it.contains(w) || w.contains(it)) }) }) return ""
                }
            }
        }
        val remaining = result.split("\\s+".toRegex()).filter { it.length > 1 }
        // Only what is LEFT after taking PAN's own words out can be too short to be
        // him. A turn with no echo in it is his, one word or not: blanking every
        // turn under two words threw away "yes", "no", "why" and "thanks".
        return if (remaining.isEmpty() || (removed && remaining.size < 2)) "" else result
    }

    // ---- model --------------------------------------------------------------

    /** True when every model file is present AND the right size. */
    fun isModelReady(): Boolean =
        MODEL_FILES.all { (name, size) -> File(modelDir, name).length() == size }

    /**
     * Fetch the model once. Mirrors PiperTtsEngine's download: .tmp then rename,
     * so a half-finished file never looks like a usable model.
     */
    suspend fun downloadModel(onProgress: ((Float) -> Unit)? = null): Boolean =
        withContext(Dispatchers.IO) {
            if (isModelReady()) return@withContext true
            modelDir.mkdirs()
            val total = MODEL_FILES.values.sum()
            var done = 0L
            for ((name, size) in MODEL_FILES) {
                val dest = File(modelDir, name)
                if (dest.length() == size) { done += size; continue }
                val inApp = fromApp(name)
                log(if (inApp != null) "copying $name from the app (${size / 1_048_576}MB)" else "downloading $name (${size / 1_048_576}MB)")
                try {
                    val tmp = File(modelDir, "$name.tmp")
                    (inApp ?: URL(MODEL_URLS[name] ?: "$MODEL_REPO/$name").openConnection().apply {
                        connectTimeout = 15000; readTimeout = 60000
                    }.getInputStream()).use { input ->
                        FileOutputStream(tmp).use { output ->
                            val buf = ByteArray(8192)
                            var n: Int
                            while (input.read(buf).also { n = it } != -1) {
                                output.write(buf, 0, n)
                                done += n
                                onProgress?.invoke(done.toFloat() / total)
                            }
                        }
                    }
                    tmp.renameTo(dest)
                } catch (e: Exception) {
                    log("download FAILED for $name: ${e.message}")
                    return@withContext false
                }
            }
            val ok = isModelReady()
            log(if (ok) "model ready" else "model incomplete after download")
            ok
        }

    /**
     * A model file that came inside the app (assets/asr/, put there by the build: fetchSpeech in
     * app/build.gradle.kts), or null in a build without it. The models were a 107 MB download
     * from outside sites on the first tap of the mic; now that tap copies them from the app, with
     * no network. An older install that already downloaded them keeps its copy.
     */
    private fun fromApp(name: String): java.io.InputStream? = runCatching { context.assets.open("asr/$name") }.getOrNull()

    private val turnModelFile get() = File(modelDir, SmartTurn.MODEL_FILE)
    private val turnModelDownloading = AtomicBoolean(false)

    /**
     * Fetch Smart Turn in the background. It never blocks the recogniser: until
     * it lands, turns are judged on the words alone, exactly as before, and the
     * read loop picks the model up the moment the file is complete.
     */
    private fun ensureSmartTurnModel() {
        if (turnModelFile.length() == SmartTurn.MODEL_BYTES) return
        if (!turnModelDownloading.compareAndSet(false, true)) return
        scope.launch {
            try {
                modelDir.mkdirs()
                val inApp = fromApp(SmartTurn.MODEL_FILE)
                log(if (inApp != null) "copying smart-turn from the app (${SmartTurn.MODEL_BYTES / 1_048_576}MB)" else "downloading smart-turn (${SmartTurn.MODEL_BYTES / 1_048_576}MB)")
                val tmp = File(modelDir, "${SmartTurn.MODEL_FILE}.tmp")
                (inApp ?: URL(SmartTurn.MODEL_URL).openConnection().apply {
                    connectTimeout = 15000; readTimeout = 60000
                }.getInputStream()).use { input -> FileOutputStream(tmp).use { input.copyTo(it) } }
                if (tmp.length() == SmartTurn.MODEL_BYTES && tmp.renameTo(turnModelFile)) {
                    log("smart-turn ready")
                } else {
                    log("smart-turn download wrong size (${tmp.length()}) - discarded")
                    tmp.delete()
                }
            } catch (e: Exception) {
                log("smart-turn download FAILED: ${e.message}")
            } finally {
                turnModelDownloading.set(false)
            }
        }
    }

    private fun buildRecognizer(): OnlineRecognizer {
        val cfg = OnlineRecognizerConfig(
            featConfig = FeatureConfig(sampleRate = SAMPLE_RATE, featureDim = 80),
            modelConfig = OnlineModelConfig(
                transducer = OnlineTransducerModelConfig(
                    encoder = File(modelDir, "encoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx").absolutePath,
                    decoder = File(modelDir, "decoder-epoch-99-avg-1-chunk-16-left-128.onnx").absolutePath,
                    joiner  = File(modelDir, "joiner-epoch-99-avg-1-chunk-16-left-128.int8.onnx").absolutePath,
                ),
                tokens = File(modelDir, "tokens.txt").absolutePath,
                numThreads = 2,
                // Left empty on purpose: sherpa reads the model type out of the
                // encoder's own onnx metadata. Hard-coding it here is how you get
                // a runtime failure after swapping to a different checkpoint.
                modelType = "",
            ),
            endpointConfig = EndpointConfig(
                rule1 = EndpointRule(false, ENDPOINT_SILENCE_NO_SPEECH_S, 0.0f),
                rule2 = EndpointRule(true, ENDPOINT_SILENCE_S, 0.0f),
                rule3 = EndpointRule(false, 0.0f, ENDPOINT_MAX_UTTERANCE_S),
            ),
            enableEndpoint = true,
            decodingMethod = "greedy_search",
        )
        return OnlineRecognizer(config = cfg)
    }

    private fun buildVad(): Vad = Vad(
        config = VadModelConfig(
            sileroVadModelConfig = SileroVadModelConfig(
                model = File(modelDir, "silero_vad.onnx").absolutePath,
                threshold = VAD_THRESHOLD,
                minSilenceDuration = 0.25f,
                minSpeechDuration = 0.20f,
                windowSize = VAD_WINDOW,
            ),
            sampleRate = SAMPLE_RATE,
            numThreads = 1,
        )
    )

    // ---- listening ----------------------------------------------------------

    @SuppressLint("MissingPermission")
    override fun startListening(onResult: (String, Boolean) -> Unit) {
        runCatching { PausePace.init(context) }   // board 1342: his pauses, kept on the phone
        // isListening only becomes true INSIDE the coroutine, after the model
        // loads, so it cannot guard the gap between this call and that point.
        // The previous job is the real interlock.
        if (!_enabled) return
        callback = onResult
        // Already starting or running: the loop answers through `callback`, so swapping it is
        // all this call needs. Restarting here is what lost his first words after unmuting
        // (2026-11-03): `enabled = true` started a loop, TOGGLE_MIC's own startListening
        // cancelled it just as its model had loaded, and the second loop loaded it again,
        // about 5 s from tap to listening.
        if (readJob?.isActive == true) return

        val previous = readJob ?: closingJob
        closingJob = null
        readJob = scope.launch {
            // Wait out the old loop before touching audio or the models. This is
            // what makes "two loops at once" impossible rather than unlikely.
            runCatching { previous?.cancelAndJoin() }
            if (!isModelReady()) {
                log("model not present - getting it (from the app, or a download in an older build)")
                if (!downloadModel()) { log("cannot start: no model"); return@launch }
            }

            ensureSmartTurnModel()

            val rec = try {
                recognizer()
            } catch (e: Exception) {
                log("recognizer init FAILED: ${e.message}"); return@launch
            }
            // (rec is local; nothing outside this coroutine may see it)
            val vad = try {
                buildVad()
            } catch (e: Exception) {
                log("VAD init FAILED: ${e.message}"); return@launch
            }
            val st = rec.createStream("")
            // (st is local too)

            // VOICE_COMMUNICATION + hardware AEC: the same combination
            // BargeInMonitor already proved on this phone. It is what makes it
            // possible to leave the microphone open while the speaker is playing.
            val minBuf = AudioRecord.getMinBufferSize(
                SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT
            )
            // VOICE_COMMUNICATION. Do not change this again without a way to test
            // echo on a real device first.
            //
            // It was switched to VOICE_RECOGNITION to try to fix transcription
            // accuracy - that source applies far less processing, and the
            // telephony chain's AEC/NS/AGC does chew up consonant detail. It was
            // also immediately and completely wrong: AcousticEchoCanceler still
            // ATTACHES on VOICE_RECOGNITION, but that path does not give it the
            // speaker reference signal, so it cancels nothing. PAN heard its own
            // voice, the VAD correctly called it speech, barge-in fired, and it
            // cut itself off on every reply after the first.
            //
            // The echo cancellation is load-bearing for an always-open mic. It is
            // worth more than the accuracy it costs, so accuracy has to come from
            // somewhere else - a better acoustic model, not a rawer signal.
            val recorder = try {
                // One second of headroom. A bigger buffer adds no delay (read() returns as
                // soon as a window is there); it only stops a slow decode or a flush at the
                // end of a turn from overrunning it and dropping his next words.
                AudioRecord(
                    MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                    SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT, maxOf(minBuf * 4, SAMPLE_RATE * 2)
                )
            } catch (e: Exception) {
                log("AudioRecord init FAILED: ${e.message}"); return@launch
            }
            if (recorder.state != AudioRecord.STATE_INITIALIZED) {
                log("AudioRecord not initialised"); recorder.release(); return@launch
            }
            // (recorder is local too)

            // Local, like everything else native in here.
            var aec: AcousticEchoCanceler? = null
            if (AcousticEchoCanceler.isAvailable()) {
                runCatching {
                    aec = AcousticEchoCanceler.create(recorder.audioSessionId)?.also { it.enabled = true }
                }.onSuccess { if (aec != null) log("AEC attached") }
            }
            // NoiseSuppressor deliberately NOT attached. It is tuned for making
            // speech pleasant to a listener, and it removes exactly the low-energy
            // consonant detail an acoustic model leans on. Kept as a field so it
            // can be switched back on in one line if the room turns out to need it
            // more than the model does.

            recorder.startRecording()
            // The call path above strips music out before anything here hears it, so YAMNet
            // listens on a second, raw stream when the phone allows one (MusicDetector).
            MusicDetector.get(context).startRaw()
            isListening = true
            log("streaming (continuous, endpoint ${ENDPOINT_SILENCE_S}s)")

            // AudioRecord.read() may return FEWER samples than asked for, and
            // Silero's ONNX graph has a fixed 512-sample input - handing it a
            // short frame threw
            //   Vad_compute: Invalid input shape: {254}
            // which killed the read loop, and every later call then failed with
            // "NULL input supplied for input h" because the VAD's recurrent
            // state was left half-updated. That is the microphone dying
            // mid-conversation. So reads are accumulated and the VAD is only
            // ever given whole windows; the remainder carries to the next read.
            val shorts = ShortArray(VAD_WINDOW)
            val carry = FloatArray(VAD_WINDOW * 2)
            var carried = 0
            val window = FloatArray(VAD_WINDOW)
            var lastPartial = ""

            // Rolling pre-roll of recent audio. While PAN is speaking the
            // recogniser is NOT being fed, so without this the opening words of
            // an interruption would be gone by the time we noticed it.
            val prerollMax = (BARGE_PREROLL_MS / 32).toInt().coerceAtLeast(1)
            val prerollFeed = (PREROLL_MS / 32).toInt().coerceAtLeast(1)
            val preroll = ArrayDeque<FloatArray>()

            var lastSpeechAt = 0L      // last window the VAD called speech
            // Last window of HIS speech that went to the recogniser. lastSpeechAt also moves on
            // PAN's own echo while it talks, and a pause measured from that opened a "turn" on
            // the first quiet window after every reply. End-of-turn is keyed on this instead.
            var heardAt = 0L
            var speechRunStart = 0L    // start of the current run of him talking over PAN
            var speechRunPeak = 0f     // its loudest frame, for the barge-in log (board 1375)
            var lastLoudAt = 0L        // last window of that run
            var barged = false         // already interrupted this TTS turn
            var pausedAt = 0L          // PAN's voice is held since then, waiting for a decision
            var loudStart = 0L; var loudLast = 0L; var loudPeak = 0f; var loudVad = 0   // loud_run
            // Words over PAN: one reading at a time, off this thread (wordsOver).
            var wordsCheck: Deferred<String>? = null
            var wordsCheckAt = 0L      // when the last reading started
            var wordsCheckedEnd = 0L   // the lastLoudAt it covered
            var wordsCheckEnded = false // the run was over when it started
            var overAsk: Deferred<Boolean?>? = null   // board 1261: was it meant for ΠAN? (the hub)
            var overAskWords = ""
            var overIgnoreUntil = 0L                  // after "not for ΠAN", the same talk does not hold it again at once
            var wordsRun = 0L          // the run (speechRunStart) the readings belong to
            var overWords: String? = null // what the last reading of this run heard
            val wordsPad = FloatArray((BARGE_WORDS_PAD_S * SAMPLE_RATE).toInt())
            var gateOpen = false       // was the recogniser being fed last window
            var heldIncomplete = false // logged the hold once for this utterance
            var paceHeldFor = -1L      // the pause (heardAt) held because the line sounded unfinished (PausePace)
            var paceSentFor = -1L      // the pause after which a line that sounded unfinished was sent
            var lastCommitAt = 0L      // when a turn was last handed to the service
            var ttsStartedAt = 0L      // when the current TTS playback began
            var ttsBeganAt = 0L        // the same, kept after PAN stops (turnHeardBeforePan)
            var residualPeak = 0f      // loudest echo seen during calibration
            var echoGoneAt = 0L        // while interpreting, no speech counts before this
            var wasSpeech = false      // VAD state last window, for the benchmark's vad_on/vad_off
            var spokeSinceCommit = false // PAN answered the last turn, so this is not a run-on

            // ---- Smart Turn ----
            // The audio of the CURRENT turn - exactly what the recogniser has been
            // fed since the last commit - so the model hears what was transcribed.
            val turnAudio = FloatArray(UTT_AUDIO_MAX)
            var turnLen = 0
            var turnClipped = false    // the start of this turn fell off the buffer
            var earFor = -1L           // the pause the interpreter's ear last started on
            fun feed(w: FloatArray, vad: Boolean = false) {
                // The same window goes up to the hub as he talks (network/TurnStream.kt), the first
                // one of a turn opening its stream. Not while interpreting: that line is heard on
                // the hub by another model, from the sound sent with the turn.
                if (interpreting || ear != null) dev.pan.app.network.TurnStream.spoil()
                else dev.pan.app.network.TurnStream.feed(w, vad, turnStart = turnLen == 0)
                st.acceptWaveform(w, SAMPLE_RATE)
                val over = turnLen + w.size - UTT_AUDIO_MAX
                if (over > 0) {
                    System.arraycopy(turnAudio, over, turnAudio, 0, turnLen - over)
                    turnLen -= over
                    turnClipped = true
                }
                System.arraycopy(w, 0, turnAudio, turnLen, w.size)
                turnLen += w.size
            }
            // Local like every other native handle here; closed in finally, and only
            // after any inference still running on it has returned.
            var turnModel: SmartTurn? = null
            var turnModelFailed = false
            fun turnModelOrNull(): SmartTurn? {
                if (turnModel != null || turnModelFailed) return turnModel
                if (turnModelFile.length() != SmartTurn.MODEL_BYTES) return null
                turnModel = try {
                    SmartTurn(turnModelFile).also { log("smart-turn loaded") }
                } catch (e: Exception) {
                    turnModelFailed = true
                    log("smart-turn init FAILED (${e.message}) - judging turns on words alone")
                    null
                }
                return turnModel
            }
            // One verdict per PAUSE, keyed on when he last spoke. isEndpoint() stays
            // true for every 32 ms window of a pause; running the model on each would
            // be ~30 inferences a second for the same audio. And it runs OFF this
            // thread: AudioRecord's buffer holds ~160 ms, so inference inline would
            // drop the first words he says after the pause - the exact thing this
            // engine exists to stop doing.
            var judge: Deferred<Float>? = null
            var judgeFor = -1L         // lastSpeechAt the in-flight verdict is about
            var judgeStarted = 0L
            var judgedFor = -1L        // lastSpeechAt the current verdict is about
            var verdict = -1f          // Smart Turn probability for that pause
            var slowLoggedFor = -1L    // pause we already reported a slow verdict for
            var flushedFor = -1L       // pause the recogniser was already flushed for
            var rejudgedFor = -1L      // pause that already had its second verdict
            var backFor = -1L          // pause that already had its "mm-hm" (or was refused one)
            var lastBackAt = 0L
            var backWords = -1         // words he had said when it played; -1 = none this turn
            var judgeWaited = 0L       // how long the pause was when the look in flight started
            var judgeMid = false       // that look only counts when sure (REJUDGE_STEP_MS)
            var lastJudgeMs = 0L       // how long the last look took
            var early: Deferred<Float>? = null // the first look, at JUDGE_EARLY_MS
            var earlyFor = -1L
            var earlyStarted = 0L
            var earlyTriedFor = -1L
            var decidedFor = 0L        // pause that already committed; only new speech reopens it
            val flushPad = FloatArray((FLUSH_PAD_S * SAMPLE_RATE).toInt())

            try {
                while (isActive && isListening) {
                    val n = recorder.read(shorts, 0, shorts.size)
                    if (n <= 0) continue
                    // Benchmark audio replaces the microphone here and only here, so
                    // everything below runs exactly as it does for him (TestAudio.kt).
                    if (BuildConfig.DEBUG) TestAudio.fill(shorts, n)
                    // The pendant's mic takes over from the phone's at the same point.
                    if (dev.pan.app.ble.PendantMic.live) dev.pan.app.ble.PendantMic.fill(shorts, n)
                    // In a call with someone on this ΠAN the same sound goes to them (CallAudio).
                    dev.pan.app.audio.CallAudio.feed(shorts, n)
                    for (i in 0 until n) {
                        if (carried < carry.size) carry[carried++] = shorts[i] / 32768.0f
                    }
                    if (carried < VAD_WINDOW) continue
                    System.arraycopy(carry, 0, window, 0, VAD_WINDOW)
                    carried -= VAD_WINDOW
                    if (carried > 0) System.arraycopy(carry, VAD_WINDOW, carry, 0, carried)
                    val frame = window.copyOf()
                    // Music in the room (YAMNet, its own thread): the bar case.
                    MusicDetector.get(context).feed(frame)

                    // The VAD runs on EVERY window, always. It is the thing that
                    // decides whether any of this is speech at all. Feeding the
                    // recogniser ungated is what made it decode room noise into
                    // sentences like "company bone have been not a pulling".
                    val detected = try {
                        (vad?.compute(frame) ?: 0f) >= VAD_THRESHOLD
                    } catch (e: Exception) {
                        // Never let one bad window take the microphone down with
                        // it - going deaf is far worse than misjudging 32ms.
                        log("VAD window failed (${e.message}) — treating as speech")
                        true
                    }
                    val now = System.currentTimeMillis()
                    dev.pan.app.debug.AecDump.proc(frame)
                    val isSpeech = detected && now >= echoGoneAt
                    if (isSpeech) lastSpeechAt = now

                    preroll.addLast(frame)
                    while (preroll.size > prerollMax) preroll.removeFirst()

                    // Level of this window, used only to separate him from the echo.
                    var sumSq = 0.0
                    for (v in frame) sumSq += v.toDouble() * v
                    val rms = kotlin.math.sqrt(sumSq / frame.size).toFloat()
                    dev.pan.app.audio.VoiceStatus.frame(rms)   // the live level on Home's top line

                    val ttsOn = isTtsSpeaking?.invoke() == true
                    if (isSpeech && !ttsOn) {
                        hisSpeechAt = now
                        speechSinceCommit = true
                    }
                    if (isSpeech != wasSpeech) {
                        wasSpeech = isSpeech
                        VoiceEvents.emit(if (isSpeech) "vad_on" else "vad_off", "tts" to ttsOn)
                        if (isSpeech && !ttsOn) speechStartListener?.invoke()
                    }
                    if (!ttsOn) {
                        if (ttsStartedAt != 0L) {
                            VoiceEvents.emit("tts_echo", "peak" to residualPeak, "barged" to barged)
                            // Interpreting plays on the normal audio path, and nothing there takes
                            // PAN out of the mic. Left alone, the gate stayed open on the echo and
                            // fed the last 0.6 s of PAN to the ear, ahead of whoever spoke next.
                            if (interpreting && !barged) {
                                preroll.clear()
                                lastSpeechAt = 0L
                                echoGoneAt = now + ECHO_TAIL_MS
                            }
                        }
                        barged = false
                        pausedAt = 0L
                        ttsStartedAt = 0L
                        residualPeak = 0f
                        soundAt = 0L
                    } else if (ttsStartedAt == 0L) {
                        ttsStartedAt = now
                        ttsBeganAt = now
                        residualPeak = 0f
                    }
                    if (ttsOn) spokeSinceCommit = true

                    if (ttsOn && !barged) {
                        // PAN is talking. Do not transcribe - what reaches the mic
                        // here is AEC residual of PAN's own voice, and decoding it
                        // produces garbage that no echo filter can match back.
                        // Watch the VAD instead: a sustained run of confident
                        // speech through a converged AEC is a person talking over
                        // PAN. This is what BargeInMonitor did with a hand-tuned
                        // energy threshold; a neural VAD is the same idea without
                        // the four constants that had to keep being nudged.
                        // Learn how loud PAN's own bleed is, then require him to be
                        // clearly louder than it for a sustained stretch.
                        // From the first sound: building a line can take a second, and a level
                        // learned over that silence is one PAN's own voice clears.
                        val sound = soundAt
                        if (sound == 0L || now - sound < CALIBRATION_MS) {
                            if (sound != 0L && rms > residualPeak) residualPeak = rms
                            continue
                        }
                        val threshold = maxOf(residualPeak * BARGE_IN_HEADROOM, BARGE_IN_MIN_RMS)
                        // Recording both voices at once (TEST_AEC_DUMP): PAN talks on.
                        if (dev.pan.app.debug.AecDump.active) continue
                        if (readBelowGate) {
                            wordsCheck?.let { c ->
                                if (c.isCompleted) {
                                    val heard = runCatching { c.getCompleted() }.getOrDefault("")
                                    wordsCheck = null
                                    VoiceEvents.emit("below_words", "text" to heard, "ms" to (now - wordsCheckAt),
                                        "rms" to rms, "residual" to residualPeak, "his" to interrupts(heard, false))
                                }
                            }
                            if (wordsCheck == null && now - wordsCheckAt >= 300L) {
                                val snap = preroll.toList().takeLast(31)
                                wordsCheckAt = now
                                wordsCheck = scope.async(Dispatchers.Default) { wordsOver(rec, snap, wordsPad) }
                            }
                            continue
                        }
                        // Measuring only: sound over the gate while PAN talks, whatever the speech
                        // detector thinks of it (`loud_run`: how long, how loud, how much of it
                        // the detector called speech).
                        if (rms >= threshold) {
                            if (loudStart == 0L) { loudStart = now; loudPeak = 0f; loudVad = 0 }
                            loudLast = now
                            if (rms > loudPeak) loudPeak = rms
                            if (isSpeech) loudVad++
                        } else if (loudStart != 0L && now - loudLast > 64L) {
                            if (loudLast - loudStart >= 64L) VoiceEvents.emit("loud_run", "ms" to (loudLast - loudStart + 32),
                                "peak" to loudPeak, "vad" to loudVad, "threshold" to threshold, "held" to (pausedAt != 0L))
                            loudStart = 0L
                        }
                        // Speech no louder than the echo already is, is PAN, not him.
                        // Where PAN's voice can be held, sound over the gate counts whatever the
                        // speech detector says: it missed 25 of 36 short "stop"s on the Pixel
                        // one run and 3 of 30 the next, and every one of them was over the gate.
                        // Holding costs a second if it was nothing.
                        val canHold = onPauseTts != null && !interpreting && !carUnit
                        if ((isSpeech || canHold) && rms >= threshold) {
                            if (now - lastLoudAt > BARGE_IN_GAP_MS) { speechRunStart = now; speechRunPeak = 0f }
                            lastLoudAt = now
                            if (rms > speechRunPeak) speechRunPeak = rms
                        }
                        val alive = now - lastLoudAt <= BARGE_IN_GAP_MS
                        if (wordsRun != speechRunStart) {
                            wordsRun = speechRunStart
                            overWords = null
                            wordsCheckedEnd = 0L
                        }
                        if (pausedAt == 0L && !interpreting && alive && speechRunStart != 0L && now >= overIgnoreUntil &&
                            lastLoudAt - speechRunStart >= (if (carUnit) CAR_BARGE_PAUSE_MS else BARGE_PAUSE_MS) &&
                            !MusicDetector.get(context).heardMusic() && onPauseTts?.invoke() == true) {
                            pausedAt = now
                            log("held: a voice over PAN, %d ms at rms %.4f over %.4f".format(
                                now - speechRunStart, rms, threshold))
                            VoiceEvents.emit("barge_pause", "speech_ms" to (now - speechRunStart),
                                "rms" to rms, "threshold" to threshold)
                        }
                        var bargeBy: String? = null
                        var bargeWords = ""
                        wordsCheck?.let { c ->
                            if (c.isCompleted) {
                                val heard = runCatching { c.getCompleted() }.getOrDefault("")
                                wordsCheck = null
                                overWords = heard
                                val his = interrupts(heard, wordsCheckEnded, pausedAt != 0L)
                                VoiceEvents.emit("over_words", "text" to heard, "ms" to (now - wordsCheckAt), "his" to his,
                                    "ended" to wordsCheckEnded, "held" to (pausedAt != 0L))
                                val stopWord = heard.lowercase().split(Regex("[^\\p{L}']+")).any { w -> w.isNotBlank() && STOP_WORDS.any { it == w || (w.length >= 3 && it.startsWith(w)) } }
                                val ask = askOver
                                if (his && !stopWord && !waitsForAnswer && ask != null) {
                                    // Not a stop word: ask whether it was meant for ΠAN, holding ΠAN's voice meanwhile.
                                    if (pausedAt == 0L && onPauseTts?.invoke() == true) pausedAt = now
                                    overAskWords = heard
                                    overAsk = scope.async(Dispatchers.IO) { withTimeoutOrNull(OVER_ASK_MS) { runCatching { ask(heard) }.getOrNull() } }
                                } else if (his) { bargeBy = "words"; bargeWords = heard }
                            }
                        }
                        overAsk?.let { a ->
                            if (a.isCompleted) {
                                overAsk = null
                                val forPan = runCatching { a.getCompleted() }.getOrNull()
                                VoiceEvents.emit("over_ask", "text" to overAskWords, "for_pan" to forPan)
                                if (forPan == false) {
                                    log("kept talking: words over it were not for ΠAN: \"${overAskWords.takeLast(40)}\"")
                                    if (pausedAt != 0L) { pausedAt = 0L; speechRunStart = 0L; lastLoudAt = 0L; onResumeTts?.invoke() }
                                    overIgnoreUntil = now + OVER_IGNORE_MS
                                } else { bargeBy = "words"; bargeWords = overAskWords }
                            }
                        }
                        val asking = overAsk != null
                        // Interpreting, the other person speaks a language this recogniser cannot
                        // read, so there the level rule stays as it was.
                        if (bargeBy == null && wordsCheck == null && !interpreting && speechRunStart != 0L &&
                            lastLoudAt - speechRunStart >= (if (alive) BARGE_WORDS_MIN_MS else BARGE_WORDS_MIN_ENDED_MS) &&
                            now - lastLoudAt < BARGE_WORDS_LATE_MS &&
                            lastLoudAt != wordsCheckedEnd && (!alive || now - wordsCheckAt >= BARGE_WORDS_EVERY_MS)) {
                            val back = ((now - speechRunStart + BARGE_WORDS_LEAD_MS) / 32).toInt().coerceIn(1, preroll.size)
                            val snap = preroll.toList().takeLast(back)
                            wordsCheckAt = now
                            wordsCheckedEnd = lastLoudAt
                            wordsCheckEnded = !alive
                            CpuBoost.burst(context)
                            wordsCheck = scope.async(Dispatchers.Default) { wordsOver(rec, snap, wordsPad) }
                        }
                        // Sound with no words in it. Words that were not his (PAN's own, "mm hmm")
                        // never count here, however long they go on.
                        val levelMs = if (interpreting) BARGE_IN_SPEECH_MS else BARGE_IN_LEVEL_MS
                        if (bargeBy == null && wordsCheck == null && !asking && now >= overIgnoreUntil && alive && now - speechRunStart >= levelMs &&
                            (interpreting || (overWords.isNullOrBlank() && !MusicDetector.get(context).heardMusic()))) {
                            bargeBy = "level"
                        }
                        // Held, the sound is over, and its last reading was taken while it was
                        // still going: judge that reading as the finished sound it now is.
                        var loneStop = false
                        if (pausedAt != 0L && bargeBy == null && wordsCheck == null && !asking && !alive &&
                            lastLoudAt == wordsCheckedEnd && interrupts(overWords ?: "", true, true)) {
                            bargeBy = "words"
                            bargeWords = overWords ?: ""
                        }
                        // One short sound and then quiet stopped a held PAN. What it read as is
                        // not what he said ("stop" read "WRONG", "SNAPPED"), so it is a stop and
                        // not a turn: nothing of it goes to the recogniser or the hub.
                        // An answer to PAN's question is a turn, never a lone stop.
                        val answer = bargeBy == "words" && waitsForAnswer
                        if (pausedAt != 0L && bargeBy == "words" && !alive && !answer) loneStop = true
                        // Held, and what was heard did not stop PAN ("mm hmm", a cough, nothing
                        // readable) and nothing followed: carry on from where it was.
                        if (pausedAt != 0L && bargeBy == null && wordsCheck == null && !asking &&
                            ((!alive && now - lastLoudAt >= (if (onlyListening(overWords)) BACK_RESUME_AFTER_MS else BARGE_RESUME_AFTER_MS)) ||
                                now - pausedAt >= BARGE_PAUSE_MAX_MS)) {
                            log("carrying on after ${now - pausedAt} ms: \"${overWords ?: ""}\"")
                            VoiceEvents.emit("barge_resume", "held_ms" to (now - pausedAt), "words" to (overWords ?: ""))
                            pausedAt = 0L
                            speechRunStart = 0L
                            lastLoudAt = 0L
                            onResumeTts?.invoke()
                        }
                        if (bargeBy != null) {
                            barged = true
                            val heldSince = pausedAt
                            pausedAt = 0L
                            // The speech's loudest frame, not this frame's: by the time the words are
                            // read the speech is often over and this frame is quiet (board 1375).
                            log("barge-in by $bargeBy: ${now - speechRunStart}ms of speech, peak rms " +
                                "%.4f (now %.4f) over threshold %.4f (residual %.4f) $bargeWords".format(speechRunPeak, rms, threshold, residualPeak))
                            VoiceEvents.emit("barge_in", "speech_ms" to (now - speechRunStart),
                                "rms" to rms, "peak" to speechRunPeak, "threshold" to threshold, "by" to bargeBy, "words" to bargeWords,
                                "lone" to loneStop)
                            onInterrupt?.invoke()
                            if (loneStop) {
                                preroll.clear()
                                lastSpeechAt = 0L
                            } else {
                                // After a hold, only what he said once PAN was quiet: the part
                                // before it is what the echo canceller chewed ("okay, stop" went
                                // to the hub as "snog").
                                // An answer keeps all of what he said: "yes" is often before the hold.
                                val clean = if (heldSince == 0L) preroll.size
                                    else if (answer) ((now - speechRunStart + BARGE_WORDS_LEAD_MS) / 32).toInt().coerceIn(1, preroll.size)
                                    else ((now - heldSince - 64L) / 32).toInt().coerceIn(0, preroll.size)
                                if (answer) waitsForAnswer = false
                                for (w in preroll.toList().takeLast(clean)) feed(w)
                                gateOpen = true   // or the gate feeds these windows a second time
                            }
                        }
                        continue
                    }

                    // Gate. Stays open through the hangover so the recogniser
                    // still sees the trailing silence that fires its endpoint, and
                    // until his last pause is decided, so one slow window near the end
                    // of the hangover cannot strand a turn that never committed.
                    // A reading of words over PAN may still be running (PAN just stopped): the
                    // recogniser decodes one stream at a time.
                    wordsCheck?.let { c -> runCatching { c.join() }; wordsCheck = null }
                    val open = now - lastSpeechAt <= VAD_HANGOVER_MS || heardAt != decidedFor
                    if (!open) { gateOpen = false; continue }

                    // FIRST WORDS. Silero will not call it speech until it has
                    // heard ~200ms of it, and the gate cannot open before that,
                    // so the opening of every sentence is already in the past by
                    // the time we start feeding. That is the "it always misses
                    // the first two or three words" symptom, and it is not the
                    // model's fault - the audio was captured, we were throwing it
                    // away. The pre-roll has it. Feed it in.
                    if (!gateOpen) {
                        gateOpen = true
                        for (w in preroll.toList().takeLast(prerollFeed)) if (w !== frame) feed(w)
                    }

                    feed(frame, isSpeech)
                    if (isSpeech) {
                        // His own pause length (PausePace, board 1342): only a pause where the line
                        // sounded unfinished and was held, the one decision the learnt wait makes. Every
                        // gap between words drowned these out (step 1 learnt 0.9 s, far below his holds).
                        // A line that sounded unfinished and was sent when the wait ran out counts too
                        // when he speaks again within PausePace.CEIL_MS, so a shorter wait cannot hide
                        // the longer pauses it cuts. Never while ΠAN talks or once it began (that is its
                        // own voice, or a new turn).
                        if (heardAt != 0L && heardAt == paceHeldFor && heardAt != decidedFor && turnLen > 0 &&
                            isTtsSpeaking?.invoke() != true && ttsBeganAt <= heardAt) {
                            val gap = now - heardAt
                            if (PausePace.notePause(gap)) {
                                log("pace: he went on after ${gap}ms, held as unfinished")
                                VoiceEvents.emit("pace_gap", "ms" to gap, "sent" to false)
                            }
                        } else if (heardAt != 0L && heardAt == paceSentFor && heardAt == decidedFor &&
                            isTtsSpeaking?.invoke() != true && ttsBeganAt <= heardAt) {
                            val gap = now - heardAt
                            if (PausePace.notePause(gap, PausePace.CEIL_MS)) {
                                log("pace: he went on ${gap}ms after an unfinished line was sent")
                                VoiceEvents.emit("pace_gap", "ms" to gap, "sent" to true)
                            }
                        }
                        heardAt = now
                    }
                    while (rec.isReady(st)) rec.decode(st)

                    val endpoint = rec.isEndpoint(st)
                    var text = rec.getResult(st).text.trim()

                    // Collect a finished verdict. One that finished after he started
                    // talking again is about a pause that is over - drop it.
                    judge?.let { j ->
                        if (j.isCompleted) {
                            val p = runCatching { j.getCompleted() }.getOrElse {
                                log("smart-turn inference FAILED (${it.message})"); -1f
                            }
                            // A failed call still SETTLES the pause (verdict -1 = none).
                            // Leaving it unjudged would relaunch the model on every
                            // 32 ms window of the same pause, forever.
                            CpuBoost.done(now - judgeStarted)
                            lastJudgeMs = now - judgeStarted
                            judgeCost.add(lastJudgeMs)
                            if (judgeFor == heardAt) {
                                // A look between the scheduled ones only counts when it is sure.
                                val counts = !judgeMid || p >= STRONG_TURN_P
                                if (counts) {
                                    verdict = p
                                    judgedFor = judgeFor
                                }
                                if (p >= 0f) log("smart-turn p=%.2f in %dms%s".format(p, now - judgeStarted,
                                    if (judgeMid) " (between looks, ${judgeWaited}ms quiet)" else ""))
                                VoiceEvents.emit("turn_p", "p" to p, "ms" to (now - judgeStarted),
                                    "quiet_ms" to judgeWaited, "mid" to judgeMid, "counts" to counts)
                            }
                            judge = null
                        }
                    }
                    early?.let { j ->
                        if (j.isCompleted) {
                            val p = runCatching { j.getCompleted() }.getOrDefault(-1f)
                            lastJudgeMs = now - earlyStarted
                            judgeCost.add(lastJudgeMs)
                            val counts = earlyFor == heardAt && judgedFor != heardAt && p >= STRONG_TURN_P
                            if (counts) {
                                verdict = p
                                judgedFor = earlyFor
                                log("smart-turn p=%.2f in %dms (early)".format(p, now - earlyStarted))
                            }
                            if (earlyFor == heardAt) VoiceEvents.emit("turn_p", "p" to p, "ms" to (now - earlyStarted),
                                "quiet_ms" to JUDGE_EARLY_MS, "early" to true, "counts" to counts)
                            early = null
                        }
                    }

                    // A candidate end-of-turn, not necessarily the end of a turn. It starts
                    // at the VAD's silence (EOT_VAD_SILENCE_MS), not at the recogniser's
                    // endpoint. With no Smart Turn to ask (not downloaded, or it failed to
                    // load) there is nothing to decide at 0.2 s, so the endpoint stays the
                    // trigger. Each pause is decided once; only new speech reopens it.
                    val model = turnModelOrNull()
                    val waited = now - heardAt
                    val listener = ear
                    if (listener != null && heardAt != decidedFor && heardAt != earFor &&
                        waited >= EAR_SILENCE_MS && turnLen > 0) {
                        earFor = heardAt
                        listener.onPause(turnAudio.copyOf(turnLen), heardAt)
                    }
                    // The first look, as soon as he goes quiet. Not while interpreting: that has
                    // its own waits, tuned on its own bench.
                    if (!interpreting && model != null && early == null && judge == null && turnLen > 0 &&
                        heardAt != decidedFor && judgedFor != heardAt && earlyTriedFor != heardAt &&
                        waited >= JUDGE_EARLY_MS && waited < EOT_VAD_SILENCE_MS && lastJudgeMs <= JUDGE_EARLY_MAX_COST_MS) {
                        earlyTriedFor = heardAt
                        earlyFor = heardAt
                        earlyStarted = now
                        val snap = turnAudio.copyOfRange(maxOf(0, turnLen - TURN_AUDIO_MAX), turnLen)
                        CpuBoost.burst(context)
                        early = scope.async(Dispatchers.Default) { model.probability(snap) }
                    }
                    val candidate = heardAt != decidedFor &&
                        (if (model != null) waited >= EOT_VAD_SILENCE_MS else endpoint)

                    if (candidate) {
                        // The line has likely ended: the hub starts hearing what came up so far
                        // (network/TurnStream.kt). Once per pause; talking on sends the rest.
                        dev.pan.app.network.TurnStream.tail()
                        // Ask the model about THIS pause, once.
                        if (model != null && judgedFor != heardAt && judge == null) {
                            val snap = turnAudio.copyOfRange(maxOf(0, turnLen - TURN_AUDIO_MAX), turnLen)
                            judgeFor = heardAt
                            judgeStarted = now
                            judgeWaited = waited
                            judgeMid = false
                            CpuBoost.burst(context)
                            judge = scope.async(Dispatchers.Default) { model.probability(snap) }
                        }
                        // The words are made whole WHILE the verdict is on its way, not after it:
                        // the flush is 50 to 100 ms on this thread, and it used to come after the
                        // verdict. Zeros go to the recogniser only, never to Smart Turn's buffer,
                        // so a pause he talks on through just looks a little longer to it.
                        if (flushedFor != heardAt && listener == null) {
                            flushedFor = heardAt
                            val before = text
                            val t0 = SystemClock.elapsedRealtime()
                            st.acceptWaveform(flushPad, SAMPLE_RATE)
                            while (rec.isReady(st)) rec.decode(st)
                            text = rec.getResult(st).text.trim()
                            VoiceEvents.emit("flush", "ms" to (SystemClock.elapsedRealtime() - t0),
                                "grew" to (text != before), "text" to text)
                        }
                        val awaiting = model != null && judgedFor != heardAt
                        // Measured from the PAUSE, not from judgeStarted: a stale call
                        // for an earlier pause may still be the one in flight.
                        val judgeLimit = judgeCost.timeoutMs()
                        val timedOut = awaiting && waited > EOT_VAD_SILENCE_MS + judgeLimit
                        if (timedOut && slowLoggedFor != heardAt) {
                            slowLoggedFor = heardAt
                            log("smart-turn slow (>${judgeLimit}ms, this device's own limit) - deciding on words alone")
                            VoiceEvents.emit("turn_slow")
                        }

                        if (awaiting && !timedOut) {
                            // Verdict not in yet. Keep listening; the next window decides.
                        } else {
                            val modelDone = when {
                                model == null -> true            // not downloaded yet
                                judgedFor == heardAt -> verdict < 0f || verdict >= SmartTurn.THRESHOLD
                                else -> true                     // timed out
                            }
                            val sure = judgedFor == heardAt && verdict >= STRONG_TURN_P
                            // Interpreting, only a sure verdict ends the turn at once: at 0.67 "Thank
                            // you, that is very kind of you" went out at the comma (2026-11-05). The
                            // rest wait for INTERPRETING_MAX_WAIT_MS, and the translation is ready then.
                            val reading = !interpreting && ReadingOut.endsMidReading(text)
                            val complete = if (interpreting) sure || model == null
                                else !reading && (text.isBlank() || sure || (isTurnComplete(text) && modelDone))
                            val pTag = when {
                                model == null || judgedFor != heardAt -> ""
                                verdict < 0f -> " p=none"
                                else -> " p=%.2f".format(verdict)
                            }
                            // How long a pause this particular moment requires.
                            // Flow means he is still mid-thought across commits. Once PAN
                            // has answered, his next words are a new turn, not a run-on,
                            // and must not pay FLOW_SILENCE_MS. Keying on time alone would
                            // tax every quick reply as soon as answers get fast.
                            val inFlow = lastCommitAt != 0L && (now - lastCommitAt) < FLOW_WINDOW_MS &&
                                !spokeSinceCommit
                            val needed = when {
                                !complete -> when {
                                    reading -> READING_MAX_WAIT_MS
                                    !interpreting -> (if (PausePace.LIVE) PausePace.unfinishedWait() else null) ?: INCOMPLETE_MAX_WAIT_MS
                                    judgedFor == heardAt && verdict >= 0f && verdict < UNFINISHED_P -> INTERPRETING_UNFINISHED_WAIT_MS
                                    else -> INTERPRETING_MAX_WAIT_MS
                                }
                                inFlow    -> if (interpreting) INTERPRETING_MAX_WAIT_MS else FLOW_SILENCE_MS
                                else      -> 0L
                            }
                            if (waited < needed) {
                                // Mid-thought pause. Do NOT reset - keep the stream open so
                                // the rest of the sentence appends to what he already said
                                // instead of arriving as a separate, headless utterance.
                                if (!complete && !reading && !interpreting) paceHeldFor = heardAt
                                if (!heldIncomplete) {
                                    heldIncomplete = true
                                    log(if (complete) "holding, still talking$pTag: ...${text.takeLast(24)}"
                                        else if (reading) "holding, reading out a number or letters$pTag: ...${text.takeLast(24)}"
                                        else "holding, sounds unfinished$pTag: ...${text.takeLast(24)}")
                                    VoiceEvents.emit("hold", "complete" to complete, "in_flow" to inFlow, "reading" to reading,
                                        "needed_ms" to needed, "text" to text)
                                    // What his own pauses say this wait would be (board 1342, learning only).
                                    if (!complete && !reading && !interpreting) {
                                        val learnt = PausePace.unfinishedWait() ?: -1L
                                        log("pace: fixed ${INCOMPLETE_MAX_WAIT_MS}ms, his pauses say ${if (learnt > 0) "${learnt}ms" else "not yet"} (${PausePace.samples()} pauses)")
                                        VoiceEvents.emit("pace", "fixed_ms" to INCOMPLETE_MAX_WAIT_MS, "learnt_ms" to learnt, "samples" to PausePace.samples())
                                    }
                                }
                                if (backchannelOn && !complete && !interpreting && backFor != heardAt &&
                                    waited >= BACK_AFTER_MS && now - lastBackAt >= BACK_EVERY_MS &&
                                    judgedFor == heardAt && verdict >= 0f && verdict < BACK_MAX_P && !isTurnComplete(text)) {
                                    backFor = heardAt
                                    val words = text.split(Regex("\\s+")).count { it.isNotBlank() }
                                    if (words >= BACK_MIN_WORDS && !MusicDetector.get(context).heardMusic()) {
                                        val ms = onBackchannel?.invoke() ?: 0L
                                        if (ms > 0L) {
                                            lastBackAt = now
                                            backWords = words
                                            echoGoneAt = now + ms + BACK_TAIL_MS
                                            VoiceEvents.emit("backchannel", "waited_ms" to waited, "ms" to ms,
                                                "p" to verdict, "words" to words)
                                        }
                                    }
                                }
                                // One more look once the pause has grown. Smart Turn hears the
                                // silence too, and 0.2 s of it is not much: "tell me a short joke"
                                // scored 0.11 at 0.2 s and 0.99 at ~0.9 s (voicebench, 2026-11-02),
                                // and was held the full INCOMPLETE_MAX_WAIT_MS for it.
                                // And now also in between and after, each time the pause has grown by
                                // REJUDGE_STEP_MS; those looks only count when sure (judgeMid).
                                val lateDue = rejudgedFor != heardAt &&
                                    waited >= (if (interpreting) INTERPRETING_REJUDGE_MS else REJUDGE_MS)
                                val midDue = !interpreting && !lateDue && waited - judgeWaited >= REJUDGE_STEP_MS
                                if (!complete && model != null && judge == null && early == null &&
                                    judgedFor == heardAt && (lateDue || midDue)) {
                                    if (lateDue) rejudgedFor = heardAt
                                    val snap = turnAudio.copyOfRange(maxOf(0, turnLen - TURN_AUDIO_MAX), turnLen)
                                    judgeFor = heardAt
                                    judgeStarted = now
                                    judgeWaited = waited
                                    judgeMid = !lateDue
                                    CpuBoost.burst(context)
                                    judge = scope.async(Dispatchers.Default) { model.probability(snap) }
                                }
                            } else {
                                log("commit after ${waited}ms$pTag")
                                VoiceEvents.emit("commit", "waited_ms" to waited, "in_flow" to inFlow,
                                    "p" to (if (judgedFor == heardAt) verdict else null), "text" to text)
                                heldIncomplete = false
                                decidedFor = heardAt
                                paceSentFor = if (!complete && !reading && !interpreting) heardAt else -1L
                                lastCommitAt = now
                                spokeSinceCommit = false
                                rec.reset(st)
                                // PAN's own "mm-hm" is in this turn's sound. Take it out of the
                                // words if the ear wrote it down, and send words only: a fresh
                                // transcript of the audio on the hub would bring it back.
                                val backed = backWords >= 0
                                if (backed) {
                                    val w = text.split(Regex("\\s+")).filter { it.isNotBlank() }.toMutableList()
                                    while (w.size > backWords && HUM.matches(w[backWords].lowercase())) w.removeAt(backWords)
                                    text = w.joinToString(" ")
                                    backWords = -1
                                }
                                val pcm = if (turnClipped || backed) null else toPcm16(turnAudio, turnLen)
                                // What already went up of this sound (network/TurnStream.kt). Only a
                                // turn sent with its sound uses it; any other is dropped at the hub.
                                val streamed = if (pcm != null) dev.pan.app.network.TurnStream.commit()
                                    else { dev.pan.app.network.TurnStream.abandon(); null }
                                var streamUsed = false
                                val heardBy = listener?.onCommit(turnAudio.copyOf(turnLen), heardAt, text) == true
                                stopAt = heardAt
                                turnLen = 0
                                turnClipped = false
                                lastPartial = ""
                                LiveWords.text.value = ""
                                // No words, but a real stretch of sound and not PAN's own voice: the hub
                                // listens to it (UNHEARD).
                                if (text.isBlank() && !heardBy && pcm != null && pcm.size >= UNHEARD_MIN_SAMPLES &&
                                    isTtsSpeaking?.invoke() != true) {
                                    log("no words from the ear for ${pcm.size * 1000 / SAMPLE_RATE} ms of sound: the hub will listen")
                                    VoiceEvents.emit("final_unheard", "ms" to pcm.size * 1000 / SAMPLE_RATE)
                                    lastTurn = UNHEARD to pcm
                                    lastTurnStream = streamed?.let { streamUsed = true; UNHEARD to it }
                                    lastUnfinished = null
                                    lastHeardBeforePan = if (heardAt < ttsBeganAt) UNHEARD else null
                                    withContext(Dispatchers.Main) { callback?.invoke(UNHEARD, true) }
                                }
                                if (text.isNotBlank() && !heardBy) {
                                    val clean = stripEcho(text)
                                    if (clean.isBlank()) {
                                        log("echo discarded: ${text.take(40)}")
                                        VoiceEvents.emit("echo_drop", "text" to text)
                                    } else {
                                        VoiceEvents.emit("final", "text" to clean, "audio" to (pcm != null))
                                        // Only a turn with none of PAN's own voice in it goes to the
                                        // hub: echo is subtracted from TEXT here, and a fresh
                                        // transcript of the audio would bring it back.
                                        // (stripEcho lowercases, and the zipformer speaks in
                                        // capitals, so compare against the lowercased text or
                                        // no turn is ever sent - which is what 0.4.43 did.)
                                        lastTurn = if (pcm != null && clean == text.lowercase().trim()) clean to pcm else null
                                        lastTurnStream = if (lastTurn != null && streamed != null) { streamUsed = true; clean to streamed } else null
                                        // A number read out to the end is a whole line, not a word search.
                                        lastUnfinished = if (complete || reading) null else clean
                                        lastHeardBeforePan = if (heardAt < ttsBeganAt) clean else null
                                        withContext(Dispatchers.Main) { callback?.invoke(clean, true) }
                                    }
                                }
                                if (streamed != null && !streamUsed) dev.pan.app.network.TurnStream.drop(streamed)
                                // Only now: a waiting reply must not start between the commit and
                                // onSpeech getting these words, or they are dropped as tts_speaking.
                                speechSinceCommit = false
                            }
                        }
                    } else if (text.isNotBlank() && text != lastPartial) {
                        heldIncomplete = false
                        lastPartial = text
                        // The box on Home. Not while PAN talks: those words are mostly its own voice.
                        LiveWords.text.value = if (isTtsSpeaking?.invoke() == true) "" else text
                        VoiceEvents.emit("partial", "text" to text)
                        withContext(Dispatchers.Main) { callback?.invoke(text, false) }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                log("read loop error: ${e.message}")
            } finally {
                // NATIVE LIFETIME BELONGS TO THIS COROUTINE.
                //
                // stopListening() used to free these itself, right after
                // readJob?.cancel(). cancel() does not WAIT - so the loop could be
                // inside vad.compute() when the Vad was released underneath it, and
                // the process died with
                //   SIGABRT / Scudo ERROR: invalid chunk state when deallocating
                //   #07 Java_com_k2fsa_sherpa_onnx_Vad_compute
                // A use-after-free across the JNI boundary, made likely by muting,
                // which is exactly what he had been doing all afternoon.
                //
                // Releasing here means it cannot run until the loop has actually
                // left compute(). Whoever uses a native handle owns its lifetime.
                // The model may still be mid-inference on another thread. Wait for
                // that call to return before closing the session it is using.
                withContext(NonCancellable) {
                    runCatching { judge?.join() }
                    runCatching { early?.join() }
                    runCatching { wordsCheck?.join() }
                }
                runCatching { turnModel?.close() }
                // A turn that was still being said goes nowhere: the hub drops its sound.
                runCatching { dev.pan.app.network.TurnStream.abandon() }
                runCatching { recorder.stop() }
                runCatching { recorder.release() }
                MusicDetector.get(context).stopRaw()
                runCatching { aec?.release() }
                runCatching { st.release() }
                runCatching { vad.release() }
                // The recognizer stays loaded for the next unmute (see recognizer()).
                if (destroyed) synchronized(recLock) { runCatching { rec.release() }; warmRec = null }
                isListening = false
                log("released")
            }
        }
    }

    override fun destroy() {
        destroyed = true
        val running = readJob ?: closingJob?.takeIf { it.isActive }
        stopListening()
        // No loop to free it: free it here. A running loop frees it on its way out.
        if (running == null) synchronized(recLock) { runCatching { warmRec?.release() }; warmRec = null }
        scope.cancel()
    }

    /**
     * Signals only. Frees nothing.
     *
     * Every native handle here is freed in the read loop's finally block, because
     * cancel() returns immediately and the loop may still be inside a JNI call.
     * Freeing from this side is what crashed the process with a Scudo
     * invalid-chunk-state abort inside Vad_compute.
     */
    override fun stopListening() {
        LiveWords.text.value = ""
        dev.pan.app.audio.VoiceStatus.micOff()
        isListening = false
        readJob?.cancel()
        readJob?.let { closingJob = it }
        readJob = null
        log("stopping")
    }
}
