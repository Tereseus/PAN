package dev.pan.app.ui.settings

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import dev.pan.app.ui.hub.HubViewModel
import dev.pan.app.ui.hub.ModelsPart
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Models (board 1222, the owner Dec 4: where models are picked was all over the place): the one
 * page where every model is picked. Owner's devices only; the card is not listed elsewhere.
 *   - The smart model (SmartModel.kt): his own Claude, Codex, Antigravity, OpenRouter or a big
 *     model at home. Was the Smart model card's back in Diagnostics > How ΠAN works, which now
 *     only shows what runs where.
 *   - With Developer options on: the hub's answer model and voice reader, the machines ΠAN may run
 *     models on, and this phone's hearing and voice pace (HubModels.kt, was the Hub screen's Models
 *     tab); and this phone's voice (was in Voice and sounds).
 * What goes to the smart model is not a model pick: it is the dropdown at the top of Privacy.
 */
@Composable
internal fun ModelsPage(viewModel: SettingsViewModel, snackbar: SnackbarHostState) {
    val developer by rememberDeveloperMode()
    // One place for the models (the owner Dec 5: the smart model was shown three times). The How ΠAN
    // works cards are the models: each says what runs there, how right and how fast, and a tap picks.
    TierCards(viewModel, snackbar)
    // Adding a smart model is on its card (each kind it could add, with what to do); adding a model to
    // the hub is here.
    AddHubModel(viewModel)
    if (developer) {
        HorizontalDivider()
        Text("Developer: every hub model and this phone's voice", style = MaterialTheme.typography.titleMedium)
        HubModelsPart(hubOnly = false)
        PhoneVoicePicker()
    }
}

/**
 * Add a model to the hub (board 1238): a name from Ollama's library, pulled by the hub
 * (service/src/model-pull.js). It then shows in the lists above by itself.
 */
@Composable
private fun AddHubModel(viewModel: SettingsViewModel) {
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    var open by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf("") }
    var line by remember { mutableStateOf("") }
    var pulling by remember { mutableStateOf(false) }
    suspend fun read(): Boolean {
        val r = viewModel.hub("GET", "/api/v1/setup/smart-model/hub-models/pull") ?: return false
        val p = r.second.optJSONObject("pull") ?: return false
        val n = p.optString("name")
        val total = p.optLong("total"); val done = p.optLong("completed")
        line = when (p.optString("status")) {
            // The percent is built outside the format: "% of" inside it read as a %o code and crashed the app (Dec 6).
            "pulling" -> if (total > 0) "Adding $n: ${done * 100 / total}% of ${String.format(java.util.Locale.US, "%.1f", total / 1e9)} GB" else "Adding $n…"
            "done" -> "$n is on your hub. ${p.optString("fit")}".trim()
            "failed" -> "Could not add $n: ${p.optString("error")}"
            else -> ""
        }
        return p.optString("status") == "pulling"
    }
    LaunchedEffect(pulling) {
        if (!pulling) { if (read()) pulling = true; return@LaunchedEffect }
        while (read()) kotlinx.coroutines.delay(2_000)
        pulling = false
    }
    if (!open) {
        androidx.compose.material3.OutlinedButton(onClick = { open = true }, modifier = Modifier.fillMaxWidth()) { Text("Add a model") }
    } else {
        Text("Type a model's name from Ollama's library (ollama.com/library), like qwen3:8b. Your hub downloads it.",
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        OutlinedTextField(value = name, onValueChange = { name = it.trim() }, singleLine = true, enabled = !pulling,
            label = { Text("Model name") }, modifier = Modifier.fillMaxWidth())
        androidx.compose.material3.Button(enabled = name.isNotBlank() && !pulling, modifier = Modifier.fillMaxWidth(), onClick = {
            scope.launch {
                val r = viewModel.hub("POST", "/api/v1/setup/smart-model/hub-models/pull", org.json.JSONObject().put("name", name))
                when {
                    r == null -> line = "ΠAN could not reach your hub."
                    r.first != 200 -> line = r.second.optString("error", "Your hub could not add it.")
                    else -> pulling = true
                }
            }
        }) { Text("Add it") }
    }
    if (line.isNotBlank()) Text(line, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

/** The hub's models, the machines and this phone's voice timing, from the Hub screen's old Models tab. */
@Composable
private fun HubModelsPart(hubOnly: Boolean = false, hub: HubViewModel = hiltViewModel()) {
    val picks by hub.picks.collectAsState()
    val noPicks by hub.noPicks.collectAsState()
    val device by hub.device.collectAsState()
    val machines by hub.machines.collectAsState()
    val timing by hub.timing.collectAsState()
    val trouble by hub.trouble.collectAsState()
    // Fresh while it is on screen, as on the Hub screen.
    val lifecycle = LocalLifecycleOwner.current
    LaunchedEffect(Unit) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) { hub.loadModels(); delay(15_000) }
        }
    }
    if (trouble.isNotEmpty()) Text(trouble, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    ModelsPart(picks, noPicks, device, hub::setHubModel, hub::setPace, machines, timing, hub::setAllowed, hub::testSpeed, hubOnly = hubOnly)
}

/**
 * This phone's voice (developers only; buyers get one voice). Saving it is what changes the voice:
 * TtsManager hears the setting and loads it before ΠAN's next line, no restart. A voice still to
 * download is saved once it is here, so the change never lands on missing files.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PhoneVoicePicker() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var voiceExpanded by remember { mutableStateOf(false) }
    var currentVoice by remember { mutableStateOf(
        context.getSharedPreferences("pan_tts_prefs", android.content.Context.MODE_PRIVATE)
            .getString("voice_quality", "android") ?: "android"
    ) }
    var voiceStatus by remember { mutableStateOf("") }
    val voiceOptions = listOf(
        "android" to "Default (Android)",
        "supertonic" to "Supertonic Fast (81MB)",
        "supertonic3" to "Supertonic 3 Clear (129MB)"
    )
    Column(Modifier.fillMaxWidth()) {
        Text("This phone's voice", style = MaterialTheme.typography.titleMedium)
        Text("Made on the phone. Developer option.", style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(bottom = 8.dp))
        ExposedDropdownMenuBox(
            expanded = voiceExpanded,
            onExpandedChange = { voiceExpanded = it }
        ) {
            OutlinedTextField(
                value = voiceOptions.firstOrNull { it.first == currentVoice }?.second ?: "Default",
                onValueChange = {},
                readOnly = true,
                label = { Text("Voice Quality") },
                trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = voiceExpanded) },
                modifier = Modifier.menuAnchor().fillMaxWidth()
            )
            ExposedDropdownMenu(
                expanded = voiceExpanded,
                onDismissRequest = { voiceExpanded = false }
            ) {
                voiceOptions.forEach { (id, label) ->
                    DropdownMenuItem(
                        text = { Text(label) },
                        onClick = {
                            currentVoice = id
                            voiceExpanded = false
                            fun save() = context.getSharedPreferences("pan_tts_prefs", android.content.Context.MODE_PRIVATE)
                                .edit().putString("voice_quality", id)
                                // Chosen here by hand: the service leaves an Android voice picked on purpose alone.
                                .putBoolean("voice_picked", true).apply()
                            if (id != "android") {
                                voiceStatus = "Downloading..."
                                scope.launch {
                                    val piper = dev.pan.app.tts.PiperTtsEngine(context)
                                    val ok = piper.isFullyReady(id) || piper.downloadVoice(id)
                                    if (ok) save()
                                    voiceStatus = if (ok) "Ready. ΠAN speaks with it from the next line." else "Download failed"
                                }
                            } else {
                                save()
                                voiceStatus = "ΠAN speaks with it from the next line."
                            }
                        }
                    )
                }
            }
        }
        if (voiceStatus.isNotEmpty()) {
            Text(voiceStatus, style = MaterialTheme.typography.bodySmall,
                color = if (voiceStatus.contains("next line")) MaterialTheme.colorScheme.primary
                       else MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
