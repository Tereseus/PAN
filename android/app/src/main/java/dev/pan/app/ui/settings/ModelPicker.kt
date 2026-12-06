package dev.pan.app.ui.settings

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.util.Locale

/**
 * The model picker (boards 1274 and 1238, the owner Dec 6): one search box at the top of Models.
 * Before typing it shows what is already his (sign ins, the models on his hub) and the pick; typing
 * searches every model the hub knows (GET /api/v1/models/catalog, model-catalog.js, refreshed daily):
 * his sign ins, his hub's models, OpenRouter (and its Cerebras and Groq chips), and Ollama's library
 * for his hub to download. Each row says where it runs, its price or size, ΠAN's own numbers, and
 * what a tap does: use it, download it (then use it when it is big enough), connect OpenRouter
 * first, or, when it cannot be used, why. It replaced the free text "Add a model" field (he typed
 * "Qwen", the hub tried to pull a model called Qwen, and the app crashed) and the smart model card's
 * "big model at home" line, which went nowhere. Owner's devices only.
 *
 * It sits on the back of the cards (TierCards.kt, the owner Dec 6: it was a box of its own above
 * them): the smart model card's back has the whole search; the hub card's back (forHub) finds only
 * models the hub can download. onPicked: something changed, so the card reads its lines again.
 */
@Composable
internal fun ModelPicker(viewModel: SettingsViewModel, snackbar: SnackbarHostState, forHub: Boolean = false, onPicked: () -> Unit = {}) {
    val scope = rememberCoroutineScope()
    val ctx = LocalContext.current
    var owner by remember { mutableStateOf<Boolean?>(null) }
    var query by remember { mutableStateOf("") }
    var rows by remember { mutableStateOf<List<CatalogRow>>(emptyList()) }
    var current by remember { mutableStateOf("") }
    var currentName by remember { mutableStateOf("") }
    var loaded by remember { mutableStateOf(false) }
    var trouble by remember { mutableStateOf("") }
    var refresh by remember { mutableIntStateOf(0) }
    var confirm by remember { mutableStateOf<Pair<CatalogRow, RowAction.Download>?>(null) }
    var pulling by remember { mutableStateOf<RowAction.Download?>(null) }
    var pullLine by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }

    suspend fun pick(id: String, name: String) {
        busy = true
        val r = viewModel.hub("PUT", "/api/v1/setup/smart-model", JSONObject().put("id", id))
        busy = false
        if (r == null || r.first != 200) snackbar.showSnackbar("ΠAN could not change that right now.")
        else { current = r.second.optString("current", id); currentName = name; onPicked(); snackbar.showSnackbar("ΠAN now asks $name for hard questions.") }
    }

    LaunchedEffect(Unit) {
        owner = viewModel.ownersDevice() || dev.pan.app.network.PanServerClient.ownerViewForTest
        // A download already running (started before this page opened) keeps showing.
        viewModel.hub("GET", "/api/v1/setup/smart-model/hub-models/pull")?.second?.optJSONObject("pull")?.let { p ->
            if (p.optString("status") == "pulling") pulling = RowAction.Download(p.optString("name"), thenPick = false)
        }
    }
    LaunchedEffect(query, refresh, owner) {
        if (owner != true) return@LaunchedEffect
        // The hub's search lists nothing before typing: what is on the hub is the card's own lines.
        if (forHub && query.isBlank()) { rows = emptyList(); loaded = true; return@LaunchedEffect }
        if (query.isNotBlank()) delay(300)
        val q = java.net.URLEncoder.encode(query.trim(), "UTF-8")
        val path = if (query.isBlank()) "/api/v1/models/catalog?own=1&limit=40" else "/api/v1/models/catalog?q=$q&limit=150&per_source=15"
        val r = viewModel.hub("GET", path)
        loaded = true
        if (r == null || r.first != 200) { trouble = "ΠAN could not reach your hub to list the models."; return@LaunchedEffect }
        trouble = ""
        current = r.second.optString("current")
        val arr = r.second.optJSONArray("rows")
        rows = if (arr == null) emptyList() else (0 until arr.length()).map { CatalogRow.from(arr.getJSONObject(it)) }
            // The smart card lists only what can be the smart model (the owner, Dec 6: Moondream, a hub
            // model for pictures, showed on the smart card). Small hub models and small downloads belong
            // to the hub card, where its jobs are picked.
            .filter { if (forHub) it.source == "download" else it.source !in setOf("hub", "local", "download") || it.canSmart }
        rows.firstOrNull { it.id == current }?.let { currentName = it.name }
        if (currentName.isBlank()) currentName = current.substringAfter(':')
    }
    // A download's progress every 2 s; when it is done and big enough, it becomes the pick.
    LaunchedEffect(pulling) {
        val p = pulling ?: return@LaunchedEffect
        while (true) {
            delay(2_000)
            val o = viewModel.hub("GET", "/api/v1/setup/smart-model/hub-models/pull")?.second?.optJSONObject("pull") ?: continue
            val total = o.optLong("total"); val done = o.optLong("completed")
            when (o.optString("status")) {
                "pulling" -> pullLine = if (total > 0) "Downloading ${p.name} to your hub: ${done * 100 / total}% of ${gb(total)} GB" else "Downloading ${p.name} to your hub…"
                "done" -> {
                    pullLine = "${p.name} is on your hub."
                    pulling = null
                    if (p.thenPick) pick("ollama:${p.name}", p.name)
                    onPicked()
                    refresh++
                    return@LaunchedEffect
                }
                else -> {
                    pullLine = "Could not download ${p.name}: ${o.optString("error").ifBlank { "the hub stopped." }}"
                    pulling = null
                    return@LaunchedEffect
                }
            }
        }
    }

    if (owner != true) return

    fun tap(r: CatalogRow) {
        when (val a = ModelCatalog.action(r, current)) {
            is RowAction.Pick -> scope.launch { pick(r.id, r.name) }
            // From the hub card a download never becomes the smart model by itself.
            is RowAction.Download -> if (pulling != null) scope.launch { snackbar.showSnackbar("Your hub is already downloading ${pulling?.name}.") }
                else confirm = r to (if (forHub) a.copy(thenPick = false) else a)
            is RowAction.ConnectOpenRouter -> scope.launch {
                busy = true
                snackbar.showSnackbar("Sign in to OpenRouter in the browser, then come back here.")
                val line = OpenRouterPhoneConnect.connect(ctx, viewModel)
                busy = false
                snackbar.showSnackbar(line)
                refresh++
            }
            is RowAction.None -> scope.launch { snackbar.showSnackbar(a.why) }
        }
    }

    if (forHub) {
        Text("Add a model to your hub", style = MaterialTheme.typography.titleSmall)
        Text("Type a name to find one your hub can download. It asks before downloading.",
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    } else Text(
        if (currentName.isNotBlank()) "Hard questions go to $currentName now. Tap another to change it, or search." else "No smart model is picked yet. Pick one below, or search.",
        style = MaterialTheme.typography.bodyMedium,
    )
    OutlinedTextField(value = query, onValueChange = { query = it }, singleLine = true,
        label = { Text(if (forHub) "Find a model to download" else "Search models") }, modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp))
    if (pullLine.isNotBlank()) Text(pullLine, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
    if (trouble.isNotBlank()) Text(trouble, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
    if (query.isBlank() && !forHub) Text(ModelCatalog.EMPTY_HINT, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    else if (query.isNotBlank() && loaded && trouble.isBlank() && rows.isEmpty()) Text(
        "Nothing found for \"${query.trim()}\". Try part of the name, like qwen or llama.",
        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)

    ModelCatalog.grouped(rows).forEach { (title, list) ->
        Text(title, style = MaterialTheme.typography.labelLarge, modifier = Modifier.padding(top = 10.dp))
        list.forEach { r -> CatalogRowView(r, current, enabled = !busy) { tap(r) } }
    }

    confirm?.let { (r, a) ->
        AlertDialog(
            onDismissRequest = { confirm = null },
            title = { Text("Download ${r.name}?") },
            text = {
                Column {
                    if (r.fitLine.isNotBlank()) Text(r.fitLine)
                    Text(if (a.thenPick) "When it is done, ΠAN asks it your hard questions. Nothing leaves your home."
                        else "When it is done, pick it on the hub card, under Talks or Answers.",
                        modifier = Modifier.padding(top = 6.dp))
                }
            },
            confirmButton = {
                TextButton(onClick = {
                    confirm = null
                    scope.launch {
                        val res = viewModel.hub("POST", "/api/v1/setup/smart-model/hub-models/pull", JSONObject().put("name", a.name))
                        when {
                            res == null -> snackbar.showSnackbar("ΠAN could not reach your hub.")
                            res.first != 200 -> snackbar.showSnackbar(res.second.optString("error", "Your hub could not download it."))
                            else -> { pullLine = "Downloading ${a.name} to your hub…"; pulling = a }
                        }
                    }
                }) { Text("Download") }
            },
            dismissButton = { TextButton(onClick = { confirm = null }) { Text("Cancel") } },
        )
    }
}

@Composable
private fun CatalogRowView(r: CatalogRow, current: String, enabled: Boolean, onTap: () -> Unit) {
    val isNow = r.id == current
    val action = ModelCatalog.action(r, current)
    val canAct = action !is RowAction.None
    Column(Modifier.fillMaxWidth().clickable(enabled = enabled, onClick = onTap).padding(vertical = 6.dp)) {
        Text(r.name + if (isNow) "  ✓ in use" else "", style = MaterialTheme.typography.bodyLarge,
            fontWeight = if (isNow) FontWeight.SemiBold else FontWeight.Normal)
        val detail = ModelCatalog.detailLine(r)
        if (detail.isNotBlank()) Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (r.benchText.isNotBlank()) Text(r.benchText, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (r.about.isNotBlank()) Text(r.about, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2)
        // The hint only when it says something the lines above did not (a fit line said it already).
        val hint = ModelCatalog.hint(r, current)
        if (!isNow && hint != detail && hint != r.fitLine) Text(hint, style = MaterialTheme.typography.bodySmall,
            color = if (canAct) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

private fun gb(bytes: Long): String = String.format(Locale.ROOT, "%.1f", bytes / 1e9)
