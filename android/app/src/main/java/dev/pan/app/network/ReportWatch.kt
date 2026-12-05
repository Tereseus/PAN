package dev.pan.app.network

/**
 * The screen report (hub screen-report.js, board 1230, app 0.5.104): the hub may send a turn's full
 * details (a list, a table, steps) a few seconds after the spoken reply, as a note of type "report".
 * Notes are asked for every 5 s; for a short while after each reply they are asked for every second,
 * so the report shows soon after the words. Times are elapsedRealtime ms, passed in for the tests.
 */
object ReportWatch {
    /** How long after a reply the notes are asked for every second. */
    const val WATCH_MS = 20_000L
    const val FAST_POLL_MS = 1_000L

    @Volatile private var until = 0L

    /** A reply just ended: a report may follow. */
    fun expect(now: Long) { until = now + WATCH_MS }

    /** Whether the next ask for notes should come soon. */
    fun soon(now: Long): Boolean = now < until

    /** The report came: back to the usual pace. */
    fun seen() { until = 0L }

    /** The wait before the next ask for notes. */
    fun pollMs(now: Long, usual: Long): Long = if (soon(now)) minOf(usual, FAST_POLL_MS) else usual
}
