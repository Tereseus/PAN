package dev.pan.app.ui.settings

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * Settings > Diagnostics (app 0.5.71, the owner Nov 28: "Diagnostics has no screen"). For everyone,
 * not behind Developer options. Reads `GET /api/v1/diagnostics` and shows it in plain sections:
 * Hub, Models loaded now, Speed today, Steps over their time, Voice ID, Your saved voice turns,
 * Errors in the last hour, Open reports. Any section may be missing (older hubs send a few fields
 * only): a missing one is left out, and fields the app does not know show under "Also from the hub".
 */
internal object DiagText {
    fun secs(ms: Double): String = String.format(Locale.US, "%.1f s", ms / 1000.0)
    fun gb(v: Double): String = String.format(Locale.US, "%.1f GB", v)

    /** "3 days, 4 hours", "5 hours, 12 minutes", "40 minutes", "under a minute". */
    fun uptime(seconds: Long): String {
        val m = seconds / 60; val h = m / 60; val d = h / 24
        fun n(v: Long, one: String) = "$v $one" + if (v == 1L) "" else "s"
        return when {
            d > 0 -> n(d, "day") + if (h % 24 > 0) ", " + n(h % 24, "hour") else ""
            h > 0 -> n(h, "hour") + if (m % 60 > 0) ", " + n(m % 60, "minute") else ""
            m > 0 -> n(m, "minute")
            else -> "under a minute"
        }
    }

    /** A step's name in words: "voice_model_first_words" -> "Voice model first words". */
    fun plainStep(step: String): String =
        step.replace('_', ' ').replace('-', ' ').trim().replaceFirstChar { it.uppercase(Locale.US) }

    /** "Answers start in 1.2 s, finish in 3.4 s, slowest 9.0 s (slowest part: voice model)". */
    fun speedLine(startP50: Double?, wholeP50: Double?, slowest: Double?, slowestPart: String?): String {
        val bits = listOfNotNull(
            startP50?.let { "start in " + secs(it) },
            wholeP50?.let { "finish in " + secs(it) },
            slowest?.let { "slowest " + secs(it) + (slowestPart?.takeIf { p -> p.isNotBlank() }?.let { p -> " (slowest part: " + plainStep(p).lowercase(Locale.US) + ")" } ?: "") },
        )
        return if (bits.isEmpty()) "No times yet" else "Answers " + bits.joinToString(", ")
    }

    fun turnsLine(turns: Int?, startP90: Double?): String? {
        val bits = listOfNotNull(
            turns?.let { if (it == 1) "1 turn today" else "$it turns today" },
            startP90?.let { "9 in 10 start within " + secs(it) },
        )
        return if (bits.isEmpty()) null else bits.joinToString(". ")
    }

    fun overBudget(step: String, count: Int?, worstMs: Double?): String =
        plainStep(step) + listOfNotNull(
            count?.let { if (it == 1) "once" else "$it times" },
            worstMs?.let { "the worst " + secs(it) },
        ).joinToString(", ").let { if (it.isEmpty()) "" else ": $it" }

    fun voiceId(device: String, lines: Int?, ready: Boolean?): String =
        device + ": " + listOfNotNull(
            lines?.let { if (it == 1) "1 line of your voice" else "$it lines of your voice" },
            when (ready) { true -> "ready"; false -> "still learning your voice"; null -> null },
        ).joinToString(", ").ifEmpty { "nothing yet" }

    fun savedTurns(keptToday: Int?, files: Int?, totalGb: Double?): String? {
        val bits = listOfNotNull(
            keptToday?.let { "$it kept today" },
            files?.let { "$it in all" + (totalGb?.let { g -> ", " + gb(g) } ?: "") } ?: totalGb?.let { gb(it) + " in all" },
        )
        return if (bits.isEmpty()) null else bits.joinToString(". ")
    }

    /** A time the hub sent as epoch seconds or ms, ISO text, or SQLite "yyyy-MM-dd HH:mm:ss" (UTC). */
    fun epochMs(v: Any?): Long? = when (v) {
        null -> null
        is Number -> v.toLong().takeIf { it > 0 }?.let { if (it < 100_000_000_000L) it * 1000 else it }
        is String -> {
            val s = v.trim()
            s.toLongOrNull()?.let { epochMs(it) }
                ?: runCatching { Instant.parse(s).toEpochMilli() }.getOrNull()
                ?: runCatching { OffsetDateTime.parse(s).toInstant().toEpochMilli() }.getOrNull()
                ?: runCatching { LocalDateTime.parse(s.replace(' ', 'T')).toInstant(ZoneOffset.UTC).toEpochMilli() }.getOrNull()
        }
        else -> null
    }

    private val AT = DateTimeFormatter.ofPattern("MMM d, h:mm a", Locale.US)
    fun at(ms: Long, zone: ZoneId = ZoneId.systemDefault()): String = Instant.ofEpochMilli(ms).atZone(zone).format(AT)

    /** A time if it reads as one, else the hub's own words. */
    fun timeOrText(v: Any?, zone: ZoneId = ZoneId.systemDefault()): String? =
        epochMs(v)?.let { at(it, zone) } ?: (v as? String)?.takeIf { it.isNotBlank() && it != "null" }
}

// The keys the screen reads; anything else the hub sends shows under "Also from the hub".
private val KNOWN = setOf(
    "ok", "craft", "app_feed", "uptime_s", "disk_free_gb", "models_loaded", "voice_picks", "speed_today",
    "over_budget_today", "voice_id", "turn_audio", "errors_last_hour", "recent_errors", "reports_open",
    // Older hubs: read for the Hub section.
    "uptime", "uptime_ms", "craft_id",
)

private fun JSONObject.num(key: String): Double? =
    if (!has(key) || isNull(key)) null else optDouble(key, Double.NaN).takeIf { !it.isNaN() }
private fun JSONObject.int(key: String): Int? = num(key)?.toInt()
private fun JSONObject.str(key: String): String? =
    if (!has(key) || isNull(key)) null else optString(key, "").takeIf { it.isNotBlank() }
private fun JSONObject.bool(key: String): Boolean? =
    if (!has(key) || isNull(key)) null else when (val v = opt(key)) { is Boolean -> v; is Number -> v.toInt() != 0; is String -> v == "true"; else -> null }
private fun JSONArray?.objects(): List<JSONObject> =
    if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }

@Composable
internal fun DiagnosticsSection(viewModel: SettingsViewModel) {
    val scope = rememberCoroutineScope()
    var data by remember { mutableStateOf<JSONObject?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(false) }
    var readAt by remember { mutableStateOf<Long?>(null) }

    suspend fun load() {
        loading = true
        val r = viewModel.hub("GET", "/api/v1/diagnostics")
        when {
            r == null -> problem = "Your hub could not be reached. Try again when ΠAN is connected."
            r.first == 404 -> problem = "This hub is older and has no diagnostics yet."
            r.first !in 200..299 -> problem = "Your hub said no (error ${r.first})."
            else -> { data = r.second; problem = null; readAt = System.currentTimeMillis() }
        }
        loading = false
    }
    LaunchedEffect(Unit) { load() }

    Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
        Text(readAt?.let { "Read at " + DiagText.at(it).substringAfter(", ") } ?: "How your hub is doing right now",
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.weight(1f))
        OutlinedButton(onClick = { scope.launch { load() } }, enabled = !loading) { Text(if (loading) "Reading…" else "Refresh") }
    }
    if (loading && data == null) LinearProgressIndicator(Modifier.fillMaxWidth())
    problem?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error) }
    data?.let { DiagnosticsBody(it) }
}

@Composable
private fun DiagSection(title: String, content: @Composable ColumnScope.() -> Unit) {
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            content()
        }
    }
}

@Composable
private fun Line(text: String, small: Boolean = false) {
    Text(text, style = if (small) MaterialTheme.typography.bodySmall else MaterialTheme.typography.bodyMedium,
        color = if (small) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface)
}

@Composable
private fun DiagnosticsBody(d: JSONObject) {
    // Hub: which Craft runs, since when, how long up, disk free, and the app it offers.
    val craft = d.optJSONObject("craft")
    val craftId = craft?.str("id") ?: d.str("craft_id")
    val commit = craft?.str("commit")?.take(7)
    val liveSince = DiagText.timeOrText(craft?.opt("live_since"))
    val upSecs = d.num("uptime_s")?.toLong() ?: d.num("uptime_ms")?.let { (it / 1000).toLong() }
    val upText = upSecs?.let { DiagText.uptime(it) } ?: d.str("uptime")
    val disk = d.num("disk_free_gb")
    val feed = d.optJSONObject("app_feed")
    val feedText = feed?.let { f -> f.str("versionName")?.let { v -> v + (f.int("versionCode")?.let { c -> " ($c)" } ?: "") } }
    if (craftId != null || upText != null || disk != null || feedText != null) DiagSection("Hub") {
        craftId?.let { Line("Craft $it" + (commit?.let { c -> ", code $c" } ?: "") + (liveSince?.let { s -> ", live since $s" } ?: "")) }
        upText?.let { Line("Up for $it") }
        disk?.let { Line(DiagText.gb(it) + " free on its disk") }
        feedText?.let { Line("App it offers: $it. This phone has ${dev.pan.app.BuildConfig.VERSION_NAME}.") }
    }

    // Models loaded now, and which model does what.
    val loaded = d.optJSONArray("models_loaded").objects()
    val picks = d.optJSONObject("voice_picks")
    if (d.has("models_loaded") || picks != null) DiagSection("Models loaded now") {
        if (d.has("models_loaded") && loaded.isEmpty()) Line("None loaded right now")
        loaded.forEach { m ->
            val name = m.str("name") ?: "A model"
            Line(name + (m.num("size_gb")?.let { ", " + DiagText.gb(it) } ?: "") +
                (DiagText.timeOrText(m.opt("until"))?.let { ", kept until $it" } ?: ""))
        }
        picks?.let { p ->
            listOf("voice" to "Talking", "backup" to "Backup", "bigger" to "Bigger questions", "smart" to "Smart model")
                .forEach { (k, label) -> p.str(k)?.let { Line("$label: $it", small = true) } }
        }
    }

    // Speed today, per device.
    if (d.has("speed_today")) DiagSection("Speed today") {
        val rows = d.optJSONArray("speed_today").objects()
        if (rows.isEmpty()) Line("No turns today yet")
        rows.forEach { s ->
            Text(s.str("device") ?: "A device", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
            Line(DiagText.speedLine(s.num("first_words_p50_ms"), s.num("whole_p50_ms"), s.num("slowest_ms"), s.str("slowest_part")))
            DiagText.turnsLine(s.int("turns"), s.num("first_words_p90_ms"))?.let { Line(it, small = true) }
        }
    }

    // Steps that went over their time today.
    if (d.has("over_budget_today")) DiagSection("Steps over their time today") {
        val rows = d.optJSONArray("over_budget_today").objects()
        if (rows.isEmpty()) Line("None. Every step kept to its time.")
        rows.forEach { s -> Line(DiagText.overBudget(s.str("step") ?: "A step", s.int("count"), s.num("worst_ms"))) }
    }

    // Voice ID, per device.
    d.optJSONObject("voice_id")?.let { v ->
        DiagSection("Voice ID") {
            val rows = v.optJSONArray("devices").objects()
            if (rows.isEmpty()) Line("No device has learned your voice yet")
            rows.forEach { r -> Line(DiagText.voiceId(r.str("device") ?: "A device", r.int("lines"), r.bool("ready"))) }
        }
    }

    // His saved voice turns.
    d.optJSONObject("turn_audio")?.let { a ->
        DiagSection("Your saved voice turns") {
            Line(DiagText.savedTurns(a.int("kept_today"), a.int("total_files"), a.num("total_gb")) ?: "None kept")
        }
    }

    // Errors in the last hour.
    if (d.has("errors_last_hour") || d.has("recent_errors")) DiagSection("Errors in the last hour") {
        val n = d.int("errors_last_hour")
        Line(when (n) { null -> "Not counted by this hub"; 0 -> "None"; 1 -> "1 error"; else -> "$n errors" })
        d.optJSONArray("recent_errors").objects().take(10).forEach { e ->
            val at = DiagText.timeOrText(e.opt("at"))
            Line((at?.let { "$it: " } ?: "") + (e.str("text") ?: "no words"), small = true)
        }
    }

    // Open reports.
    d.int("reports_open")?.let { n ->
        DiagSection("Open reports") {
            Line(when (n) { 0 -> "None"; 1 -> "1 report open. See it in Memory, Reports."; else -> "$n reports open. See them in Memory, Reports." })
        }
    }

    // Anything else the hub sent, shown as it came, so nothing new is hidden.
    val other = d.keys().asSequence().filter { it !in KNOWN }.toList()
    if (other.isNotEmpty()) DiagSection("Also from the hub") {
        other.forEach { k ->
            val v = d.opt(k)
            val text = when (v) {
                null, JSONObject.NULL -> "none"
                is JSONObject, is JSONArray -> v.toString().let { if (it.length > 200) it.take(200) + "…" else it }
                else -> v.toString()
            }
            Line(DiagText.plainStep(k) + ": " + text, small = true)
        }
    }
}
