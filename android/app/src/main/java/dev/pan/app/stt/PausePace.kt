package dev.pan.app.stt

import android.content.Context
import kotlin.math.ceil

/**
 * How long this phone's speaker pauses inside his own lines (board 1342, the owner Dec 8 while
 * driving: the wait before ΠAN answers should not be one number for everyone; learn each person's
 * pauses and change in real time).
 *
 * The samples are his pauses where the line sounded unfinished and was held (SherpaStreamingStt),
 * the one decision this wait makes: how long he paused before he went on. A line that was sent when
 * the wait ran out counts as well when he speaks again within CEIL_MS before ΠAN starts, so a
 * shorter wait cannot hide the longer pauses it cuts. The wait for a line that sounds unfinished
 * would be a high percentile of them plus a margin, bounded, instead of the fixed
 * INCOMPLETE_MAX_WAIT_MS. Kept on the phone only (the last MAX samples), never sent.
 *
 * Step 1 (app 0.5.142) took every gap between two stretches of speech instead. Gaps between words
 * outnumber real pauses, so it said 0.9 s (the floor) while his held pauses ran to about 1.1 s; on
 * his real holds from Dec 7 to 10 (evals/sentencepause/pace.mjs) 0.9 s would have cut him off on 2
 * to 25 of 73 lines he went on with. Those samples are dropped (OLD_KEY).
 *
 * LIVE is false: for now it only learns and says, at each hold, what it would have waited
 * (VoiceEvents "pace"), and how long he paused when he went on ("pace_gap"), so it can be checked
 * against his real turns before it decides anything.
 */
object PausePace {
    const val LIVE = false
    const val MIN_GAP_MS = 150L        // shorter is one word running into the next
    const val MAX_GAP_MS = 4000L       // longer is not a pause inside a line
    const val MIN_SAMPLES = 30
    const val MAX = 300
    const val PCT = 0.9
    const val MARGIN_MS = 150L
    const val FLOOR_MS = 900L
    const val CEIL_MS = 2400L
    private const val PREFS = "pan_pace"
    private const val KEY = "hold_gaps"
    private const val OLD_KEY = "gaps"   // step 1: every gap between words; not the same thing

    private val gaps = ArrayDeque<Long>()
    @Volatile private var loaded = false
    private var prefs: android.content.SharedPreferences? = null

    fun init(context: Context) {
        if (loaded) return
        prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        prefs?.let { p -> if (p.contains(OLD_KEY)) p.edit().remove(OLD_KEY).apply() }
        synchronized(gaps) {
            prefs?.getString(KEY, "")?.split(',')?.mapNotNull { it.trim().toLongOrNull() }?.takeLast(MAX)?.forEach { gaps.addLast(it) }
        }
        loaded = true
    }

    /** Pure: is this a pause worth keeping (at most max long). */
    fun accepts(ms: Long, max: Long = MAX_GAP_MS): Boolean = ms in MIN_GAP_MS..minOf(max, MAX_GAP_MS)

    /** A pause at a hold he went on after. Saved at once: there are only a few dozen a day. */
    fun notePause(ms: Long, max: Long = MAX_GAP_MS): Boolean {
        if (!accepts(ms, max)) return false
        synchronized(gaps) {
            gaps.addLast(ms)
            while (gaps.size > MAX) gaps.removeFirst()
            prefs?.edit()?.putString(KEY, gaps.joinToString(","))?.apply()
        }
        return true
    }

    fun samples(): Int = synchronized(gaps) { gaps.size }

    /** The learnt wait for an unfinished line, or null until there are enough samples. */
    fun unfinishedWait(): Long? = synchronized(gaps) { waitFrom(gaps.toList()) }

    /** Pure: the wait from a list of pauses (tested on the JVM). */
    fun waitFrom(list: List<Long>): Long? {
        if (list.size < MIN_SAMPLES) return null
        val s = list.sorted()
        val i = (ceil(PCT * s.size).toInt() - 1).coerceIn(0, s.size - 1)
        return (s[i] + MARGIN_MS).coerceIn(FLOOR_MS, CEIL_MS)
    }
}
