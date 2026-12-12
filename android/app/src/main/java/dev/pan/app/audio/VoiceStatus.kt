package dev.pan.app.audio

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlin.math.log10

/**
 * What the top line of Home shows about the voice it hears (the owner, Dec 11: in real
 * time while someone talks, who it thinks is talking, so he can check it is right,
 * and the level in decibels. Asked where: always, beside Connected and Updating).
 *
 *  - [level]: the mic's loudness now, from the ear's own frames (SherpaStreamingStt), in dB below
 *    full scale; null while the mic is off.
 *  - [score]: the hub's voice ID for the last line (routes/api.js sends 'voice' with each line it
 *    scores): how much it sounds like him, and its call.
 */
object VoiceStatus {
    data class Score(val likeness: Float, val verdict: String, val at: Long)

    private val _level = MutableStateFlow<Int?>(null)
    val level: StateFlow<Int?> = _level
    private val _score = MutableStateFlow<Score?>(null)
    val score: StateFlow<Score?> = _score

    private var levelAt = 0L
    private var peak = 0f

    /** One frame's rms (0..1). Kept to about 5 updates a second, the loudest frame of each. */
    fun frame(rms: Float, now: Long = System.currentTimeMillis()) {
        if (rms > peak) peak = rms
        if (now - levelAt < 200) return
        _level.value = db(peak)
        peak = 0f
        levelAt = now
    }

    fun micOff() { _level.value = null; peak = 0f }

    fun scored(likeness: Float, verdict: String, now: Long = System.currentTimeMillis()) {
        _score.value = Score(likeness.coerceIn(0f, 1f), verdict, now)
    }

    /** Pure: rms (0..1) as whole dB below full scale, floored at -90. */
    fun db(rms: Float): Int = if (rms <= 0.0000316f) -90 else Math.round(20 * log10(rms.toDouble())).toInt().coerceIn(-90, 0)

    /** Pure: the words for a score: "You 89%", "Not sure 52%", "Someone else 21%"; "Voice" before any line. */
    fun label(s: Score?): String = when {
        s == null -> "Voice"
        s.verdict == "his" -> "You ${Math.round(s.likeness * 100)}%"
        s.verdict == "other" -> "Someone else ${Math.round(s.likeness * 100)}%"
        else -> "Not sure ${Math.round(s.likeness * 100)}%"
    }
}
