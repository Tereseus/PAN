package dev.pan.app.update

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * What an update is doing right now, for the line at the top of Home (the owner, Dec 3, in the
 * car: "I don't understand when it's installing or not... it should also say updating up there at
 * the top. Put a percentage up there.").
 *
 * Two roads set it:
 *   - the phone's own updater (UpdateChecker): the patch or the whole build downloading, the new
 *     build being made and checked, then the hand off to Android's installer;
 *   - a car head unit, where Termux's pan-update.sh does the update through the unit's own debug
 *     port and tells the app each step with the service action UPDATE_STATUS
 *     (--ei pct N, --ez installing true, --ez done true).
 *
 * A report older than [STALE_MS] is not shown: a script stopped halfway, or an installer the
 * person closed, must not leave "Updating" on the screen for good.
 */
object UpdateStatus {
    sealed class Stage {
        abstract val at: Long
        data class Updating(val percent: Int, override val at: Long) : Stage()
        data class Installing(override val at: Long) : Stage()
    }

    const val STALE_MS = 3 * 60_000L

    private val _stage = MutableStateFlow<Stage?>(null)
    val stage: StateFlow<Stage?> = _stage

    fun updating(percent: Int, now: Long = System.currentTimeMillis()) {
        val p = percent.coerceIn(0, 100)
        // Called for every piece of a download: a new value only when the number moves, or now
        // and then to keep the report fresh.
        val cur = _stage.value
        if (cur is Stage.Updating && cur.percent == p && now - cur.at < 10_000) return
        _stage.value = Stage.Updating(p, now)
    }

    fun installing(now: Long = System.currentTimeMillis()) {
        _stage.value = Stage.Installing(now)
    }

    fun done() {
        _stage.value = null
    }

    /** Pure: the words for the top line, or null when nothing is going on (or the report is old). */
    fun label(stage: Stage?, now: Long = System.currentTimeMillis()): String? = when {
        stage == null || now - stage.at > STALE_MS -> null
        stage is Stage.Installing -> "Installing"
        stage is Stage.Updating -> "Updating ${stage.percent}%"
        else -> null
    }

    /** Pure: a share of one step mapped onto the whole update's percent, from [from] to [to]. */
    fun span(fraction: Float, from: Int, to: Int): Int =
        (from + (to - from) * fraction.coerceIn(0f, 1f)).toInt().coerceIn(from, to)
}
