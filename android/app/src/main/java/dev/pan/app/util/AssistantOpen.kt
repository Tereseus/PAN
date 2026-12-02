package dev.pan.app.util

import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context

/**
 * Is another voice assistant's app in front on this device? (board 1061, the owner Dec 2: in the car
 * he talks to the Claude app, and ΠAN answered what he said to it.) The app last moved to the front
 * in the last hour, from Android's usage events. Needs usage access (PACKAGE_USAGE_STATS), which a
 * person grants by hand (Settings > Usage access); without it this always says null and nothing
 * changes. Returns a short name for the hub ("claude", "chatgpt", "gemini") or null.
 */
object AssistantOpen {
    private val APPS = mapOf(
        "com.anthropic.claude" to "claude",
        "com.openai.chatgpt" to "chatgpt",
        "com.google.android.apps.bard" to "gemini",
    )
    private const val LOOK_BACK_MS = 60 * 60_000L
    @Volatile private var cached: Pair<Long, String?> = 0L to null

    fun inFront(ctx: Context): String? {
        val now = System.currentTimeMillis()
        cached.let { (at, v) -> if (now - at < 2_000) return v }
        val v = try { frontPackage(ctx, now)?.let { APPS[it] } } catch (_: Exception) { null }
        cached = now to v
        return v
    }

    private fun frontPackage(ctx: Context, now: Long): String? {
        val usm = ctx.getSystemService(Context.USAGE_STATS_SERVICE) as? UsageStatsManager ?: return null
        val events = usm.queryEvents(now - LOOK_BACK_MS, now) ?: return null
        val e = UsageEvents.Event()
        var last: String? = null
        while (events.hasNextEvent()) {
            events.getNextEvent(e)
            if (e.eventType == UsageEvents.Event.ACTIVITY_RESUMED) last = e.packageName
        }
        // ΠAN's own screens or a launcher in front count as "not another assistant".
        return last
    }
}
