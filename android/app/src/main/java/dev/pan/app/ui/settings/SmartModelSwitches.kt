package dev.pan.app.ui.settings

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * What may leave the home, on the Privacy page, owner's devices only: "Use the smart model more"
 * (service/src/smart-more.js) and, with Developer options on, "Anonymity" (scrub-level.js: full,
 * names or off). They were on the old Smart model section, not shown since the cards replaced it in
 * 0.5.74 (the owner, Dec 3: "where even is that?"). Keeping the smart model ready (smart-ready.js)
 * has no switch: it is always on (the owner, Dec 3).
 */
@Composable
internal fun SmartModelSwitches(viewModel: SettingsViewModel, snackbar: SnackbarHostState) {
    val scope = rememberCoroutineScope()
    var loaded by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var more by remember { mutableStateOf(false) }
    var scrub by remember { mutableStateOf("full") }
    val developer by rememberDeveloperMode()

    fun read(o: JSONObject) {
        more = o.optBoolean("more")
        scrub = o.optString("scrub", "full")
        loaded = true
    }
    LaunchedEffect(Unit) {
        if (!viewModel.ownersDevice()) return@LaunchedEffect
        val r = viewModel.hub("GET", "/api/v1/setup/smart-model/choices") ?: return@LaunchedEffect
        if (r.first == 200) read(r.second)
    }
    suspend fun put(path: String, body: JSONObject, apply: (JSONObject) -> Unit) {
        busy = true
        val r = viewModel.hub("PUT", path, body)
        busy = false
        if (r == null || r.first != 200) snackbar.showSnackbar("ΠAN could not change that right now.") else apply(r.second)
    }
    if (!loaded) return

    Column(Modifier.fillMaxWidth().padding(top = 8.dp)) {
        SwitchRow("Use the smart model more",
            "Questions that need real thought or knowledge go to your smart model, not the small models on your computer. Better answers, a little slower to start.",
            more, !busy) { on -> scope.launch { put("/api/v1/setup/smart-model/more", JSONObject().put("on", on)) { more = it.optBoolean("more", on) } } }
        if (developer) {
            Text("Anonymity", style = MaterialTheme.typography.bodyLarge, modifier = Modifier.padding(top = 8.dp))
            Text("What is taken out of a question before it goes to a model outside your home. Developer option.",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            for ((level, label) in SCRUB_CHOICES) {
                Row(
                    Modifier.fillMaxWidth().clickable(enabled = !busy) { scope.launch { put("/api/v1/setup/smart-model/scrub", JSONObject().put("level", level)) { scrub = it.optString("scrub", level) } } }.padding(vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    RadioButton(selected = scrub == level, enabled = !busy,
                        onClick = { scope.launch { put("/api/v1/setup/smart-model/scrub", JSONObject().put("level", level)) { scrub = it.optString("scrub", level) } } })
                    Text(label, style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
    }
}

@Composable
private fun SwitchRow(title: String, note: String, checked: Boolean, enabled: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable(enabled = enabled) { onChange(!checked) }.padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge)
            Text(note, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Switch(checked = checked, enabled = enabled, onCheckedChange = onChange)
    }
}
