package dev.pan.app.ui.settings

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.SnackbarHostState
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.json.JSONObject

/** The dropdown's choices: the hub's smart_model_more value, its name, and what it means. */
private val SEND_CHOICES = listOf(
    Triple("off", "Off", "Your smart model answers only what the small models at home hand up to it."),
    Triple("on", "Hard questions, nothing private", "Questions that need real thought or knowledge go to your smart model. Anything private stays on your computer, and names, numbers and addresses are taken out first."),
    Triple("all", "Everything", "Everything that needs thought goes to your smart model, your photos and private questions too. Short replies, timers and the time still answer at home, because that is faster. Photos go as they are."),
)

/**
 * What may leave the home, at the top of the Privacy page, owner's devices only (board 1222, the
 * owner Dec 4: the two switches "Use the smart model more" and "Send everything to my smart model"
 * become one dropdown at the top). One setting on the hub, smart_model_more (service/src/smart-more.js):
 * off, on or all, set through PUT /api/v1/setup/smart-model/send. A hand-set 'bench' shows as its
 * own line and is only changed when he picks something. With Developer options on, "Anonymity"
 * (scrub-level.js: full, names or off) follows. Which smart model it is lives on the Models page.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SmartModelSwitches(viewModel: SettingsViewModel, snackbar: SnackbarHostState) {
    val scope = rememberCoroutineScope()
    val ctx = LocalContext.current
    // Drawn at once from the last copy the Models page or the cards kept, then read fresh.
    val cached = remember { SettingsCache.get(ctx, "choices") }
    var loaded by remember { mutableStateOf(cached != null) }
    var busy by remember { mutableStateOf(false) }
    var send by remember { mutableStateOf(cached?.let(::sendOf) ?: "off") }
    var scrub by remember { mutableStateOf(cached?.optString("scrub", "full") ?: "full") }
    var open by remember { mutableStateOf(false) }
    var owner by remember { mutableStateOf(false) }
    val developer by rememberDeveloperMode()

    LaunchedEffect(Unit) {
        if (!viewModel.ownersDevice()) return@LaunchedEffect
        owner = true
        val r = viewModel.hub("GET", "/api/v1/setup/smart-model/choices") ?: return@LaunchedEffect
        if (r.first != 200) return@LaunchedEffect
        SettingsCache.put(ctx, "choices", r.second)
        send = sendOf(r.second)
        scrub = r.second.optString("scrub", "full")
        loaded = true
    }
    suspend fun put(path: String, body: JSONObject, apply: (JSONObject) -> Unit) {
        busy = true
        val r = viewModel.hub("PUT", path, body)
        busy = false
        if (r == null || r.first != 200) snackbar.showSnackbar("ΠAN could not change that right now.") else apply(r.second)
    }
    if (!owner || !loaded) return

    val shown = SEND_CHOICES.firstOrNull { it.first == send }
    Column(Modifier.fillMaxWidth()) {
        Text("Your smart model", style = MaterialTheme.typography.titleMedium)
        Text("What goes to your smart model instead of the small models at home.",
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        ExposedDropdownMenuBox(expanded = open, onExpandedChange = { if (!busy) open = it },
            modifier = Modifier.padding(top = 8.dp)) {
            OutlinedTextField(
                value = shown?.second ?: "Test devices only",
                onValueChange = {},
                readOnly = true,
                enabled = !busy,
                label = { Text("Send to my smart model") },
                trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = open) },
                modifier = Modifier.menuAnchor().fillMaxWidth(),
            )
            ExposedDropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                SEND_CHOICES.forEach { (mode, name, _) ->
                    DropdownMenuItem(text = { Text(name) }, onClick = {
                        open = false
                        if (mode != send) scope.launch {
                            busy = true
                            var r = viewModel.hub("PUT", "/api/v1/setup/smart-model/send", JSONObject().put("mode", mode))
                            // A hub from before the dropdown has only the two switches.
                            if (r?.first == 404) r = when (mode) {
                                "off" -> viewModel.hub("PUT", "/api/v1/setup/smart-model/more", JSONObject().put("on", false))
                                else -> viewModel.hub("PUT", "/api/v1/setup/smart-model/all", JSONObject().put("on", mode == "all"))
                            }
                            busy = false
                            if (r == null || r.first != 200) snackbar.showSnackbar("ΠAN could not change that right now.") else send = mode
                        }
                    })
                }
            }
        }
        Text(shown?.third ?: "Set by hand on the hub: only test devices use the smart model more.",
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(top = 6.dp))
        if (developer) {
            Text("Anonymity", style = MaterialTheme.typography.bodyLarge, modifier = Modifier.padding(top = 12.dp))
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
        HorizontalDivider(Modifier.padding(top = 12.dp))
    }
}

/** The dropdown's value from the hub's choices: its `send`, else the two old flags (an older hub). */
private fun sendOf(o: JSONObject): String =
    o.optString("send").takeIf { it.isNotBlank() }
        ?: if (o.optBoolean("all")) "all" else if (o.optBoolean("more")) "on" else "off"
