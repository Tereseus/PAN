package dev.pan.app.service

import android.app.ActivityManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.PowerManager
import android.widget.RemoteViews
import dev.pan.app.MainActivity
import dev.pan.app.R
import dev.pan.app.network.PanServerClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.io.File
import java.util.Locale

/**
 * The load widget (board 1231, the owner Dec 5 2026, in the car: lag and crashes on the car unit,
 * "I need to see what is happening"): this device's CPU and RAM and the hub's, on the home screen.
 *
 * Android's own widget timer runs at most every 30 minutes, so the foreground service refreshes it
 * every 5 s while the screen is on and a widget is placed (LoadWidget.loop), and not at all otherwise.
 *
 * CPU of the whole device: /proc/stat when Android lets the app read it (it does not on most phones
 * since Android 8), else the load average from /proc/loadavg against the cores, else only ΠAN's own
 * share (/proc/self/stat). The line says which one it is. RAM from ActivityManager, which every app may
 * read, plus what ΠAN itself holds. The hub's numbers come from GET /api/v1/jobs/running/load.
 */
class LoadWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        render(context, lastDevice ?: "This unit: reading…", lastHub ?: "Hub: reading…")
    }

    companion object {
        private const val EVERY_MS = 5_000L
        @Volatile private var lastDevice: String? = null
        @Volatile private var lastHub: String? = null
        private var job: Job? = null

        // Readings kept between ticks for the deltas.
        private var prevStat: LongArray? = null
        private var prevSelf: Pair<Long, Long>? = null   // ΠAN's ticks, wall ms

        private fun ids(context: Context): IntArray = runCatching {
            AppWidgetManager.getInstance(context).getAppWidgetIds(ComponentName(context, LoadWidget::class.java))
        }.getOrDefault(IntArray(0))

        /** Started once by the service: refreshes every 5 s while the screen is on and a widget exists. */
        fun loop(context: Context, scope: CoroutineScope, server: PanServerClient) {
            if (job?.isActive == true) return
            val app = context.applicationContext
            val power = app.getSystemService(PowerManager::class.java)
            job = scope.launch {
                while (isActive) {
                    if (ids(app).isNotEmpty() && power?.isInteractive != false) {
                        runCatching { tick(app, server) }
                        delay(EVERY_MS)
                    } else {
                        // Nothing on show: drop the deltas so the next reading starts fresh.
                        prevStat = null; prevSelf = null
                        delay(15_000)
                    }
                }
            }
        }

        private suspend fun tick(context: Context, server: PanServerClient) {
            lastDevice = deviceLine(context)
            lastHub = runCatching {
                val r = server.hubJson("GET", "/api/v1/jobs/running/load")
                when {
                    r == null -> "Hub: not reachable"
                    r.first == 403 -> "Hub: shown on the owner's devices only"
                    r.first != 200 -> "Hub: no reading (${r.first})"
                    else -> hubLine(r.second)
                }
            }.getOrDefault("Hub: not reachable")
            render(context, lastDevice!!, lastHub!!)
        }

        private fun render(context: Context, device: String, hub: String) {
            val ids = ids(context)
            if (ids.isEmpty()) return
            val views = RemoteViews(context.packageName, R.layout.widget_load)
            views.setTextViewText(R.id.load_device, device)
            views.setTextViewText(R.id.load_hub, hub)
            val open = Intent(context, MainActivity::class.java)
                .putExtra(MainActivity.EXTRA_OPEN_PAGE, "diagnostics")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            views.setOnClickPendingIntent(R.id.load_root, PendingIntent.getActivity(context, 1231, open,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
            AppWidgetManager.getInstance(context).updateAppWidget(ids, views)
        }

        private fun deviceLine(context: Context): String {
            val am = context.getSystemService(ActivityManager::class.java)
            val mi = ActivityManager.MemoryInfo().also { am?.getMemoryInfo(it) }
            val ram = ramWords(mi.totalMem - mi.availMem, mi.totalMem)
            val cores = Runtime.getRuntime().availableProcessors()
            val cpu = deviceCpu(cores)
            val own = ownCpu(cores)
            val panMb = (Runtime.getRuntime().totalMemory() - Runtime.getRuntime().freeMemory()) / (1024 * 1024)
            val low = if (mi.lowMemory) " · LOW MEMORY" else ""
            val panPart = buildString {
                append(" · ΠAN")
                own?.let { append(" CPU $it%") }
                append(" heap $panMb MB")
            }
            return "This unit: ${cpu ?: "CPU not readable"} · RAM $ram$low$panPart"
        }

        /** The whole device's CPU, in words: from /proc/stat, else the load average. null when neither reads. */
        private fun deviceCpu(cores: Int): String? {
            runCatching { File("/proc/stat").useLines { it.firstOrNull() } }.getOrNull()?.let { line ->
                val now = parseCpuLine(line) ?: return@let
                val pct = prevStat?.let { cpuBusyPercent(it, now) }
                prevStat = now
                return pct?.let { "CPU $it%" } ?: "CPU reading…"
            }
            runCatching { File("/proc/loadavg").readText() }.getOrNull()?.let { text ->
                val load = text.trim().split(Regex("\\s+")).firstOrNull()?.toDoubleOrNull() ?: return@let
                return "load ${String.format(Locale.US, "%.1f", load)} on $cores cores (${loadPercent(load, cores)}%)"
            }
            return null
        }

        /** ΠAN's own share of all cores since the last tick, from /proc/self/stat. */
        private fun ownCpu(cores: Int): Int? = runCatching {
            val ticks = parseSelfTicks(File("/proc/self/stat").readText()) ?: return null
            val now = android.os.SystemClock.elapsedRealtime()
            val prev = prevSelf
            prevSelf = ticks to now
            if (prev == null) null else selfPercent(prev.first, ticks, now - prev.second, cores)
        }.getOrNull()

        private fun hubLine(j: org.json.JSONObject): String {
            val cpu = if (j.isNull("cpu")) "CPU reading…" else "CPU ${j.optInt("cpu")}%"
            val ram = String.format(Locale.US, "%.1f/%.0f GB", j.optDouble("ram_used_gb"), j.optDouble("ram_total_gb"))
            val top = j.optJSONArray("top")
            val busiest = if (top != null && top.length() > 0) top.optJSONObject(0)?.let { p ->
                val name = p.optString("name")
                if (name.isNotBlank() && p.optInt("cpu") >= 5) " · busiest: $name ${p.optInt("cpu")}%" else null
            } ?: "" else ""
            return "Hub: $cpu · RAM $ram$busiest"
        }

        // ── Pure parts, unit tested (LoadWidgetTest) ─────────────────────────

        /** The "cpu" line of /proc/stat as [busy, total] jiffies, or null. */
        fun parseCpuLine(line: String): LongArray? {
            val f = line.trim().split(Regex("\\s+"))
            if (f.firstOrNull() != "cpu" || f.size < 5) return null
            val v = f.drop(1).mapNotNull { it.toLongOrNull() }
            if (v.size < 4) return null
            val idle = v[3] + (v.getOrNull(4) ?: 0)          // idle + iowait
            val total = v.take(8).sum()                     // user..steal, not guest (already in user)
            return longArrayOf(total - idle, total)
        }

        /** Percent busy between two [busy, total] readings, or null when no time passed. */
        fun cpuBusyPercent(a: LongArray, b: LongArray): Int? {
            val total = b[1] - a[1]
            if (total <= 0) return null
            return ((b[0] - a[0]) * 100 / total).toInt().coerceIn(0, 100)
        }

        /** Load average as a percent of the cores, 0 to 100. */
        fun loadPercent(load: Double, cores: Int): Int = (load / cores.coerceAtLeast(1) * 100).toInt().coerceIn(0, 100)

        /** utime + stime from /proc/self/stat (fields 14 and 15, after the name in brackets). */
        fun parseSelfTicks(text: String): Long? {
            val after = text.substringAfterLast(')').trim().split(Regex("\\s+"))
            // after[0] is field 3 (state), so utime (14) is after[11] and stime (15) after[12].
            val u = after.getOrNull(11)?.toLongOrNull() ?: return null
            val s = after.getOrNull(12)?.toLongOrNull() ?: return null
            return u + s
        }

        /** A process's share of all cores: ticks (100 a second) over the wall time of every core. */
        fun selfPercent(prevTicks: Long, ticks: Long, wallMs: Long, cores: Int): Int? {
            if (wallMs <= 0) return null
            val cpuMs = (ticks - prevTicks) * 10
            return (cpuMs * 100 / (wallMs * cores.coerceAtLeast(1))).toInt().coerceIn(0, 100)
        }

        /** "2.1/3.6 GB" from bytes. */
        fun ramWords(used: Long, total: Long): String {
            val gb = 1024.0 * 1024 * 1024
            return String.format(Locale.US, "%.1f/%.1f GB", used / gb, total / gb)
        }
    }
}
