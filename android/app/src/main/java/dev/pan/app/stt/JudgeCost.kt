package dev.pan.app.stt

/**
 * How long Smart Turn takes on THIS device, so the wait for its verdict fits the device (board 1342).
 *
 * The fixed 800 ms limit was set on the owner's Pixel 10, where a look takes 120 to 230 ms. The car
 * unit takes about 600 ms, and over 800 on about 1 pause in 10 (Dec 8 and 11 logs: p90 740 to 890 ms),
 * so there the verdict was dropped and the words alone decided: a line that read as complete went out
 * while he was still mid-thought. Now the limit is this device's own 90th percentile look plus a
 * margin, never under the old 800 ms and never over 1.6 s, once 15 looks are in. Looks are kept in
 * memory only (the last 60); a restart learns again within a few lines.
 */
class JudgeCost(private val keep: Int = 60) {
    companion object {
        const val FLOOR_MS = 800L
        const val CEIL_MS = 1600L
        const val MARGIN_MS = 200L
        const val MIN_LOOKS = 15
    }

    private val looks = ArrayDeque<Long>()

    @Synchronized fun add(ms: Long) {
        if (ms <= 0) return
        looks.addLast(ms)
        while (looks.size > keep) looks.removeFirst()
    }

    /** The longest wait for a verdict on this device right now. */
    @Synchronized fun timeoutMs(): Long {
        if (looks.size < MIN_LOOKS) return FLOOR_MS
        val sorted = looks.sorted()
        val p90 = sorted[minOf(sorted.size - 1, (sorted.size * 9) / 10)]
        return (p90 + MARGIN_MS).coerceIn(FLOOR_MS, CEIL_MS)
    }

    @Synchronized fun size(): Int = looks.size
}
