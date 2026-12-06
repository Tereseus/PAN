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
 *   - The model picker (ModelPicker.kt, Dec 6): one search over his sign ins, his hub's models,
 *     the ones it can download, OpenRouter and its Cerebras and Groq chips. Then How ΠAN works
 *     (TierCards.kt), which only shows what runs where.
 *   - With Developer options on: the hub's answer model and voice reader, the machines ΠAN may run
 *     models on, and this phone's hearing and voice pace (HubModels.kt, was the Hub screen's Models
 *     tab); and this phone's voice (was in Voice and sounds).
 * What goes to the smart model is not a model pick: it is the dropdown at the top of Privacy.
 */
@Composable
internal fun ModelsPage(viewModel: SettingsViewModel, snackbar: SnackbarHostState) {
    val developer by rememberDeveloperMode()
    // One search box over every model, first (ModelPicker.kt, the owner Dec 6): it picks the smart
    // model, downloads one to the hub, or says why one cannot be used. It replaced the free text
    // "Add a model" field and the smart model card's dead "big model at home" line.
    ModelPicker(viewModel, snackbar)
    // How ΠAN works: what runs where now, how right and how fast, with a test for each step.
    TierCards(viewModel, snackbar)
    if (developer) {
        HorizontalDivider()
        Text("Developer: every hub model and this phone's voice", style = MaterialTheme.typography.titleMedium)
        HubModelsPart(hubOnly = false)
        PhoneVoicePicker()
    }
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
