package dev.pan.app.ui.settings

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

/** One mod as the hub lists it (service/src/mods.js). */
private data class ModRow(val id: String, val name: String, val about: String, val ready: Boolean, val switch: String,
    val builtin: Boolean = true, val memoryAsk: String = "none", val memoryAllowed: String = "none", val memoryNote: String = "",
    val tools: List<String> = emptyList(), val outside: List<String> = emptyList(), val gateProblem: String = "")

/**
 * Settings > Mods (board 1299, the owner Dec 7): add-ons he chooses to turn on. ΠAN itself is plain
 * open source; a mod is off until he turns it on. The list comes from the hub (GET /api/v1/mods);
 * the Data Dividend keeps its own switch (DividendSwitch.kt). A mod that is not ready shows as coming.
 */
@Composable
internal fun ModsPage(viewModel: SettingsViewModel, snackbar: SnackbarHostState) {
    var mods by remember { mutableStateOf<List<ModRow>?>(null) }
    var unreachable by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        val r = viewModel.hub("GET", "/api/v1/mods")
        if (r != null && r.first == 200) {
            val a = r.second.optJSONArray("mods")
            mods = (0 until (a?.length() ?: 0)).mapNotNull { i ->
                val o = a?.optJSONObject(i) ?: return@mapNotNull null
                val needs = o.optJSONObject("needs")
                fun list(k: String) = needs?.optJSONArray(k)?.let { a2 -> (0 until a2.length()).map { a2.optString(it) } } ?: emptyList()
                ModRow(o.optString("id"), o.optString("name"), o.optString("about"), o.optBoolean("ready"), o.optString("switch"),
                    builtin = o.optBoolean("builtin", false), memoryAsk = needs?.optString("memory", "none") ?: "none",
                    memoryAllowed = o.optString("memory_allowed", "none"), memoryNote = o.optString("memory_note", ""),
                    tools = list("tools"), outside = list("outside"),
                    gateProblem = o.optJSONObject("gate")?.takeIf { !it.optBoolean("ok", true) }?.optJSONArray("problems")?.optString(0).orEmpty())
            }
        } else unreachable = true
    }
    Text("Add-ons you choose. Each one is off until you turn it on, and you can turn it off again any time.",
        style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(vertical = 8.dp))
    val list = mods
    if (list == null) {
        if (unreachable) Text("Can't reach your hub. The mods show when it answers.", style = MaterialTheme.typography.bodySmall)
        return
    }
    if (list.isEmpty()) { Text("No mods on your hub yet.", style = MaterialTheme.typography.bodySmall); return }
    list.forEachIndexed { i, m ->
        if (i > 0) HorizontalDivider()
        Column(modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
            if (m.id == "data-dividend") {
                if (m.about.isNotBlank()) Text(m.about, style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(bottom = 4.dp))
                DividendSwitch(viewModel, snackbar)
            } else if (m.ready && m.switch.isNotBlank()) {
                ModSwitch(viewModel, snackbar, m)
            } else {
                Text(m.name, style = MaterialTheme.typography.bodyLarge)
                if (m.about.isNotBlank()) Text(m.about, style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (!m.ready) Text("Coming", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
            }
            ModNeeds(viewModel, snackbar, m)
        }
    }
}


/** A mod's own switch: GET and PUT its endpoint with { on }. The idea catcher shows its list under it. */
@Composable
private fun ModSwitch(viewModel: SettingsViewModel, snackbar: SnackbarHostState, m: ModRow) {
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    var on by remember(m.id) { mutableStateOf<Boolean?>(null) }
    LaunchedEffect(m.id) {
        val r = viewModel.hub("GET", m.switch)
        if (r != null && r.first == 200) on = r.second.optBoolean("on", false)
    }
    val now = on
    if (now == null) { Text(m.name, style = MaterialTheme.typography.bodyLarge); return }
    SettingToggle(title = m.name, description = m.about, checked = now, onToggle = { want ->
        scope.launch {
            val r = viewModel.hub("PUT", m.switch, org.json.JSONObject().put("on", want))
            if (r != null && r.first == 200) on = r.second.optBoolean("on", want)
            // The gate refused it (board 1133): say its first reason.
            else snackbar.showSnackbar(r?.second?.optString("error")?.takeIf { it.isNotBlank() } ?: "ΠAN could not change that right now.")
        }
    })
    // Its ideas wait in Memory, Reports (the owner, Dec 9).
    if (now && m.id == "idea-catcher") Text("Ideas it finds wait in Memory, Reports.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

/**
 * What a mod needs, under its switch (board 1133, the owner Dec 11): what it may read of memory, its
 * tools, who outside it talks to, and why the gate last refused it. For a mod from outside ΠAN the
 * person picks how much memory it may read; it starts at nothing, and it gets no more than it asked for.
 */
@Composable
private fun ModNeeds(viewModel: SettingsViewModel, snackbar: SnackbarHostState, m: ModRow) {
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    val small = MaterialTheme.typography.bodySmall
    val soft = MaterialTheme.colorScheme.onSurfaceVariant
    val words = mapOf("none" to "Nothing", "own" to "Only its own notes", "allowed" to "What you allow")
    if (m.builtin) {
        if (m.memoryNote.isNotBlank()) Text("Memory: ${m.memoryNote}", style = small, color = soft, modifier = Modifier.padding(top = 4.dp))
    } else if (m.memoryAsk != "none") {
        var allowed by remember(m.id) { mutableStateOf(m.memoryAllowed) }
        Text("May read of your memory:", style = small, color = soft, modifier = Modifier.padding(top = 6.dp))
        val levels = listOf("none", "own", "allowed").take(listOf("none", "own", "allowed").indexOf(m.memoryAsk) + 1)
        androidx.compose.foundation.layout.Row(horizontalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(8.dp)) {
            levels.forEach { lv ->
                androidx.compose.material3.FilterChip(selected = allowed == lv, label = { Text(words[lv] ?: lv) }, onClick = {
                    scope.launch {
                        val r = viewModel.hub("PUT", "/api/v1/mods/${m.id}/memory", org.json.JSONObject().put("level", lv))
                        if (r != null && r.first == 200) allowed = lv else snackbar.showSnackbar("ΠAN could not change that right now.")
                    }
                })
            }
        }
    } else Text("Reads none of your memory.", style = small, color = soft, modifier = Modifier.padding(top = 4.dp))
    if (!m.builtin && m.tools.isNotEmpty()) Text("Uses: ${m.tools.joinToString(", ")}", style = small, color = soft)
    if (m.outside.isNotEmpty()) Text("Talks to: ${m.outside.joinToString("; ")}", style = small, color = soft)
    if (m.gateProblem.isNotBlank()) Text("Not switched on: ${m.gateProblem}", style = small, color = MaterialTheme.colorScheme.error)
}
