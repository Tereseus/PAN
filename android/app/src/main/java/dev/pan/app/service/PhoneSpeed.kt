package dev.pan.app.service

import android.content.Context

/**
 * The phone card's speed (TierCards.kt, task 1131): his own turns that the phone answered by itself
 * (a flashlight or battery line, a line interpreted on the phone), from the moment he stopped talking
 * to the moment the voice started. The last 30 within 14 days, kept on the phone: those turns never
 * reach the hub. The card's Test (PhoneSpeedTest) is kept apart: it is a test, not his turns.
 */
object PhoneSpeed {
    private const val PREFS = "pan_phone_speed"
    private const val KEY = "turns"          // "at:ms,at:ms,..."
    const val TEST_MS = "test_ms"
    const val TEST_AT = "test_at"
    private const val KEEP = 30
    private const val DAYS_MS = 14 * 86_400_000L

    /** One of his phone answered turns. Waits over a minute are not a wait, they are a stall elsewhere. */
    fun record(ctx: Context, ms: Long, now: Long = System.currentTimeMillis()) {
        if (ms !in 1..60_000) return
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val kept = parse(p.getString(KEY, "") ?: "").filter { now - it.first <= DAYS_MS } + (now to ms)
        p.edit().putString(KEY, kept.takeLast(KEEP).joinToString(",") { "${it.first}:${it.second}" }).apply()
    }

    /** (average ms, turns) over the last 30 within 14 days, or null with none. */
    fun average(ctx: Context, now: Long = System.currentTimeMillis()): Pair<Long, Int>? =
        averageOf(ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "") ?: "", now)

    fun averageOf(stored: String, now: Long): Pair<Long, Int>? {
        val list = parse(stored).filter { now - it.first <= DAYS_MS }.takeLast(KEEP)
        if (list.isEmpty()) return null
        return list.sumOf { it.second } / list.size to list.size
    }

    fun parse(s: String): List<Pair<Long, Long>> = s.split(',').mapNotNull { e ->
        val i = e.indexOf(':'); if (i <= 0) return@mapNotNull null
        val at = e.substring(0, i).toLongOrNull(); val ms = e.substring(i + 1).toLongOrNull()
        if (at == null || ms == null) null else at to ms
    }

    fun saveTest(ctx: Context, ms: Long) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putLong(TEST_MS, ms).putLong(TEST_AT, System.currentTimeMillis()).apply()
    }

    /** (ms, when) of the last Test, or null. */
    fun lastTest(ctx: Context): Pair<Long, Long>? {
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val at = p.getLong(TEST_AT, 0L)
        return if (at > 0) p.getLong(TEST_MS, 0L) to at else null
    }
}
