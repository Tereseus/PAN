package dev.pan.app.ui.memory

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.pan.app.ui.home.ReplyParts
import dev.pan.app.ui.settings.DiagText
import dev.pan.app.util.LastCrash
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.util.Locale

/** One turn kept with a report: what he said, what ΠAN said, and how it was answered. */
internal data class ReportTurn(val at: Long?, val heSaid: String, val panSaid: String,
                               val path: String?, val model: String?, val totalMs: Long?)

/**
 * A row of `GET /api/v1/reports`. Older hubs send only part, what, version, detail, last_at and
 * times; from Nov 28 rows also carry kind, his_words, turns, diagnosis, diagnosis_model, craft and
 * app_version. Anything missing is null or empty.
 */
internal data class ReportRow(
    val id: Long, val kind: String?, val part: String, val what: String, val version: String,
    val detail: String, val lastAt: Long?, val times: Int,
    val hisWords: String?, val diagnosis: String?, val diagnosisModel: String?,
    val craft: String?, val appVersion: String?, val turns: List<ReportTurn>,
) {
    /** A new style row, shown as a card. */
    val isCard get() = kind != null || hisWords != null || turns.isNotEmpty()
}

/** The words on a report, kept plain (pure, so the tests can read them). */
internal object ReportText {
    const val TEAM_REPO = "https://github.com/Tereseus/PAN"

    /** What goes to the ΠAN team (board 1276): the diagnosis, where and which build. Never his words or the turns. */
    fun teamReport(row: ReportRow): String = buildString {
        append("What went wrong")
        row.diagnosisModel?.let { append(" (worked out by $it)") }
        append(": ").append(row.diagnosis.orEmpty().trim())
        if (row.part.isNotBlank()) append("\nWhere: ").append(plainPart(row.part))
        val build = listOfNotNull(row.appVersion?.let { "app $it" }, row.craft?.let { "hub $it" }, row.version.takeIf { it.isNotBlank() })
        if (build.isNotEmpty()) append("\nBuild: ").append(build.joinToString(", "))
        append("\n\nSent by the person from Memory, Reports. Their own words and the talk stayed on their phone.")
    }

    /** The GitHub address that opens a new issue with the report filled in. */
    fun teamIssueUrl(row: ReportRow): String {
        val enc = { t: String -> java.net.URLEncoder.encode(t, "UTF-8").replace("+", "%20") }
        val title = "Report: " + (row.diagnosis.orEmpty().trim().take(70).ifBlank { plainPart(row.part) })
        return "$TEAM_REPO/issues/new?title=${enc(title)}&body=${enc(teamReport(row))}"
    }

    /** The card's title by kind (the owner Nov 28). Older or unknown kinds were noticed by the hub. */
    fun title(kind: String?): String = when (kind?.trim()?.lowercase(Locale.US)) {
        "his_report" -> "You reported"
        "complaint" -> "You said something was wrong"
        "app" -> "Sent from the app"
        else -> "The hub noticed"
    }

    /** A fault's own words made plainer: "every model failed (router)" said nothing to him. */
    fun plainWhat(what: String): String {
        val w = what.trim()
        Regex("^every model failed\\s*(?:\\((.*)\\))?$", RegexOption.IGNORE_CASE).find(w)?.let { m ->
            val who = m.groupValues.getOrNull(1)?.takeIf { it.isNotBlank() }
            return "No model could answer" + (who?.let { ", for the $it" } ?: "")
        }
        return w.replaceFirstChar { it.uppercase(Locale.US) }.ifEmpty { "Something went wrong" }
    }

    fun plainPart(part: String): String = when (part.trim().lowercase(Locale.US)) {
        "" -> "ΠAN"
        "models" -> "The models"
        "speed" -> "Speed"
        else -> part.replace('_', ' ').trim().replaceFirstChar { it.uppercase(Locale.US) }
    }

    private val PATHS = mapOf(
        "world" to "a question that needs knowledge", "self" to "a question about ΠAN or you",
        "reread" to "it read the talk again", "tool" to "live data", "think" to "the voice model handed it up",
        "kind" to "handed to the bigger model", "search" to "finding a word", "translate" to "translation",
        "project" to "a project question", "problem" to "a laid out problem",
    )

    /** "Hub: pan-gemma, 2.3 s, a question that needs knowledge". */
    fun turnHow(path: String?, model: String?, totalMs: Long?): String? {
        val where = ReplyParts.tierWord(ReplyParts.tierOf(model))
        val name = model?.takeIf { it.isNotBlank() }?.substringAfter(':')?.removeSuffix(":latest")
        val bits = listOfNotNull(
            when { where != null && name != null -> "$where: $name"; name != null -> name; else -> null },
            totalMs?.let { ReplyParts.secs(it) },
            path?.takeIf { it.isNotBlank() }?.let { PATHS[it] ?: it.replace('_', ' ') },
        )
        return if (bits.isEmpty()) null else bits.joinToString(", ")
    }
}

private fun JSONObject.s(key: String): String? =
    if (!has(key) || isNull(key)) null else optString(key, "").takeIf { it.isNotBlank() }
private fun JSONObject.n(key: String): Long? =
    if (!has(key) || isNull(key)) null else optDouble(key, Double.NaN).takeIf { !it.isNaN() && it >= 0 }?.toLong()

internal fun reportRow(o: JSONObject): ReportRow {
    val turns = o.optJSONArray("turns")?.let { a ->
        (0 until a.length()).mapNotNull { i ->
            val t = a.optJSONObject(i) ?: return@mapNotNull null
            ReportTurn(DiagText.epochMs(t.opt("at")), t.s("he_said").orEmpty(), t.s("pan_said").orEmpty(),
                t.s("path"), t.s("model"), t.n("total_ms"))
        }
    }.orEmpty()
    val at = listOf("last_at", "at", "created_at").firstNotNullOfOrNull { k -> if (o.has(k)) DiagText.epochMs(o.opt(k)) else null }
    return ReportRow(
        id = o.optLong("id"), kind = o.s("kind"), part = o.s("part").orEmpty(), what = o.s("what").orEmpty(),
        version = o.s("version").orEmpty(), detail = o.s("detail").orEmpty(), lastAt = at, times = o.optInt("times", 1),
        hisWords = o.s("his_words"), diagnosis = o.s("diagnosis"), diagnosisModel = o.s("diagnosis_model"),
        craft = o.s("craft"), appVersion = o.s("app_version"), turns = turns,
    )
}

@Composable
private fun ReportNote(text: String) {
    Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
}

/**
 * Memory > Reports: what he reported (by voice or from Settings > Send a report), with the hub's
 * diagnosis and the turns it looked at, and faults ΠAN noticed in itself (fault-reports.js, task
 * 1092), and this phone's last crash. They stay on his hub.
 */
@Composable
internal fun ReportsPart(viewModel: MemoryViewModel) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var rows by remember { mutableStateOf<List<ReportRow>?>(null) }
    var failed by remember { mutableStateOf(false) }
    var showing by remember { mutableStateOf<ReportRow?>(null) }
    val crash = remember { LastCrash.read(context)?.lineSequence()?.firstOrNull { it.isNotBlank() }?.take(160) }

    LaunchedEffect(Unit) {
        val r = viewModel.hub("GET", "/api/v1/reports")
        if (r == null || r.first != 200) { failed = true; return@LaunchedEffect }
        val arr = r.second.optJSONArray("reports")
        rows = (0 until (arr?.length() ?: 0)).mapNotNull { i -> arr!!.optJSONObject(i)?.let { runCatching { reportRow(it) }.getOrNull() } }
    }
    fun remove(row: ReportRow) = scope.launch {
        val r = viewModel.hub("DELETE", "/api/v1/reports/${row.id}")
        if (r != null && r.first == 200) rows = rows?.filterNot { it.id == row.id }
    }

    Column(Modifier.fillMaxSize()) {
        ReportNote("What you reported, and what ΠAN noticed in itself. They stay on your hub. Nothing is sent anywhere else.")
        // Ideas from his talks (the idea catcher mod, board 1251): here with the reports, the owner Dec 9.
        IdeasWaiting(viewModel)
        if (crash != null) {
            ListItem(headlineContent = { Text("The app stopped on this phone") },
                supportingContent = { Text(crash, style = MaterialTheme.typography.bodySmall) })
            HorizontalDivider()
        }
        val list = rows
        when {
            list == null && failed -> ReportNote("Your hub could not be reached. Its reports show here when it can.")
            list == null -> LinearProgressIndicator(Modifier.fillMaxWidth().padding(horizontal = 20.dp))
            list.isEmpty() && crash == null -> ReportNote("No reports. Nothing has gone wrong that ΠAN knows of.")
            else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 16.dp)) {
                items(list, key = { it.id }) { row ->
                    if (row.isCard) ReportCard(row, onRemove = { remove(row) })
                    else {
                        ListItem(
                            modifier = Modifier.clickable { showing = row },
                            headlineContent = { Text(ReportText.plainWhat(row.what)) },
                            supportingContent = {
                                Text(ReportText.plainPart(row.part) + (if (row.version.isNotBlank()) ", version ${row.version}" else "") + ". " +
                                    (if (row.times > 1) "${row.times} times" + (row.lastAt?.let { ", last ${DiagText.at(it)}" } ?: "")
                                     else row.lastAt?.let { DiagText.at(it) } ?: ""),
                                    style = MaterialTheme.typography.bodySmall)
                            },
                            trailingContent = {
                                IconButton(onClick = { remove(row) }) { Icon(Icons.Default.Delete, contentDescription = "Remove this report") }
                            },
                        )
                        HorizontalDivider()
                    }
                }
            }
        }
    }

    showing?.let { f ->
        AlertDialog(
            onDismissRequest = { showing = null },
            title = { Text(ReportText.plainWhat(f.what)) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("Where: " + ReportText.plainPart(f.part), style = MaterialTheme.typography.bodySmall)
                    if (f.version.isNotBlank()) Text("Version: ${f.version}", style = MaterialTheme.typography.bodySmall)
                    Text(if (f.times > 1) "${f.times} times" else "Once", style = MaterialTheme.typography.bodySmall)
                    f.lastAt?.let { Text("Last: " + DiagText.at(it), style = MaterialTheme.typography.bodySmall) }
                    if (f.detail.isNotBlank()) {
                        Spacer(Modifier.height(4.dp))
                        Text("What the hub kept:", style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold)
                        Text(f.detail, style = MaterialTheme.typography.bodySmall)
                    }
                }
            },
            confirmButton = { TextButton(onClick = { showing = null }) { Text("Close") } },
        )
    }
}

@Composable
private fun ReportCard(row: ReportRow, onRemove: () -> Unit) {
    var open by remember(row.id) { mutableStateOf(false) }
    Card(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)) {
        Column(Modifier.padding(start = 14.dp, end = 4.dp, top = 8.dp, bottom = 10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(ReportText.title(row.kind), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                    row.lastAt?.let { Text(DiagText.at(it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                }
                IconButton(onClick = onRemove) { Icon(Icons.Default.Delete, contentDescription = "Remove this report") }
            }
            Column(Modifier.padding(end = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                // His words; a fault the hub noticed has none, so its own words, made plain.
                val words = row.hisWords ?: row.what.takeIf { it.isNotBlank() }?.let { ReportText.plainWhat(it) }
                words?.let { Text(if (row.hisWords != null) "“$it”" else it, style = MaterialTheme.typography.bodyLarge) }
                if (row.diagnosis != null) {
                    Text(row.diagnosis, style = MaterialTheme.typography.bodyMedium)
                    row.diagnosisModel?.let {
                        Text("Worked out by $it", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                } else {
                    Text("Looking into it", style = MaterialTheme.typography.bodyMedium, fontStyle = FontStyle.Italic,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                val about = listOfNotNull(row.appVersion?.let { "App $it" }, row.craft?.let { "Craft $it" })
                if (about.isNotEmpty()) {
                    Text(about.joinToString(", "), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                // Board 1276 (the owner Dec 9): a fault in ΠAN itself can go to the ΠAN team, only on his
                // yes. ΠAN runs no server: this opens a filled-in GitHub issue that he reads, may edit and
                // sends himself. His words and the turns stay on his phone; only what is shown goes.
                if (row.diagnosis != null) {
                    var asking by remember(row.id) { mutableStateOf(false) }
                    val ctx = androidx.compose.ui.platform.LocalContext.current
                    TextButton(onClick = { asking = true }, contentPadding = PaddingValues(0.dp)) { Text("Send to the ΠAN team") }
                    if (asking) {
                        val body = ReportText.teamReport(row)
                        androidx.compose.material3.AlertDialog(
                            onDismissRequest = { asking = false },
                            title = { Text("Send this to the ΠAN team?") },
                            text = { Text("Only this goes, as a public GitHub issue you can still change before you send it. Your words and the talk stay on your phone.\n\n$body", style = MaterialTheme.typography.bodySmall) },
                            confirmButton = { TextButton(onClick = {
                                asking = false
                                runCatching { ctx.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(ReportText.teamIssueUrl(row))).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) }
                            }) { Text("Open it") } },
                            dismissButton = { TextButton(onClick = { asking = false }) { Text("Not now") } },
                        )
                    }
                }
                if (row.turns.isNotEmpty()) {
                    TextButton(onClick = { open = !open }, contentPadding = PaddingValues(0.dp)) {
                        Text(if (open) "Hide the turns" else if (row.turns.size == 1) "Show the turn" else "Show the ${row.turns.size} turns")
                    }
                    if (open) row.turns.forEach { t -> TurnLines(t) }
                }
            }
        }
    }
}

@Composable
private fun TurnLines(t: ReportTurn) {
    Column(Modifier.fillMaxWidth().padding(bottom = 6.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        HorizontalDivider()
        t.at?.let { Text(DiagText.at(it), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        if (t.heSaid.isNotBlank()) Text("You: " + t.heSaid, style = MaterialTheme.typography.bodySmall)
        if (t.panSaid.isNotBlank()) Text("ΠAN: " + t.panSaid, style = MaterialTheme.typography.bodySmall)
        ReportText.turnHow(t.path, t.model, t.totalMs)?.let {
            Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}


/**
 * Ideas the idea catcher found in his finished talks (board 1251; the owner Dec 9: they belong with the reports
 * in Memory, not in Settings). Keep sends one to his ΠAN thread to check against the board; Drop forgets it.
 * Shows nothing when the idea catcher is off or nothing is waiting.
 */
@Composable
private fun IdeasWaiting(viewModel: MemoryViewModel) {
    val scope = rememberCoroutineScope()
    var ideas by remember { mutableStateOf<List<Pair<Long, String>>>(emptyList()) }
    var tries by remember { androidx.compose.runtime.mutableIntStateOf(0) }
    LaunchedEffect(tries) {
        val r = viewModel.hub("GET", "/api/v1/ideas") ?: return@LaunchedEffect
        val a = r.second.optJSONArray("ideas")
        ideas = (0 until (a?.length() ?: 0)).mapNotNull { i -> a?.optJSONObject(i)?.let { it.optLong("id") to it.optString("idea") } }
    }
    if (ideas.isEmpty()) return
    Text("Ideas from your talks", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold,
        modifier = Modifier.padding(horizontal = 20.dp, vertical = 6.dp))
    ideas.forEach { (id, idea) ->
        Card(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp)) {
            Column(Modifier.padding(start = 14.dp, end = 8.dp, top = 8.dp, bottom = 4.dp)) {
                Text(idea, style = MaterialTheme.typography.bodyMedium)
                Row {
                    TextButton(onClick = { scope.launch { val r = viewModel.hub("PUT", "/api/v1/ideas/$id", org.json.JSONObject().put("status", "kept")); if (r?.first == 200) tries++ } }) { Text("Keep") }
                    TextButton(onClick = { scope.launch { val r = viewModel.hub("PUT", "/api/v1/ideas/$id", org.json.JSONObject().put("status", "dropped")); if (r?.first == 200) tries++ } }) { Text("Drop") }
                }
            }
        }
    }
    HorizontalDivider(Modifier.padding(top = 6.dp))
}
