package dev.pan.app.ui.settings

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * Settings > Privacy > Data Dividend (task 1095, the owner Nov 27). Off until the person turns it
 * on; with it on a buyer may ASK, and every question waits in Memory > Data Dividend for two
 * yeses. The hub keeps the switch (dividend.js). Owner only: a person's device shows nothing.
 */
@Composable
internal fun DividendSwitch(viewModel: SettingsViewModel, snackbar: SnackbarHostState) {
    val scope = rememberCoroutineScope()
    var on by remember { mutableStateOf<Boolean?>(null) }
    // The hub did not answer: say so, never drop the row silently (Nov 28).
    var unreachable by remember { mutableStateOf(false) }
    var tries by remember { mutableIntStateOf(0) }

    LaunchedEffect(tries) {
        if (!viewModel.ownersDevice()) return@LaunchedEffect
        val r = viewModel.hub("GET", "/api/v1/dividend")
        if (r != null && r.first == 200) { on = r.second.optBoolean("on", false); unreachable = false }
        else unreachable = true
    }
    if (on == null && unreachable) {
        Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Column(modifier = Modifier.weight(1f)) {
                Text("Data Dividend", style = MaterialTheme.typography.bodyLarge)
                Text("Can't reach your hub. The switch shows when it answers.", style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            TextButton(onClick = { tries++ }) { Text("Try again") }
        }
        return
    }
    val now = on ?: return

    SettingToggle(
        title = "Data Dividend",
        description = if (now) "On. A buyer may ask a question. It waits in Memory, Data Dividend, and nothing runs or leaves without your yes, twice"
                      else "Off. Nothing is shared and no buyer can ask. Turn it on to be paid when you agree to answer",
        checked = now,
        onToggle = { want ->
            scope.launch {
                val r = viewModel.hub("PUT", "/api/v1/dividend", JSONObject().put("on", want))
                if (r != null && r.first == 200) on = r.second.optBoolean("on", want)
                else snackbar.showSnackbar("ΠAN could not change that right now.")
            }
        }
    )
    SignedLine(viewModel)
}

/**
 * What this phone has signed for the dividend (board 1245, security/DeviceProof.kt): whether the hub
 * found it a real, unmodified phone, and how many of its lines are signed. Only signed lines count.
 */
@Composable
private fun SignedLine(viewModel: SettingsViewModel) {
    var line by remember { mutableStateOf("") }
    LaunchedEffect(Unit) {
        val r = viewModel.hub("GET", "/api/v1/device-proof/stats") ?: return@LaunchedEffect
        if (r.first != 200) return@LaunchedEffect
        val k = r.second.optJSONObject("key")
        val n = r.second.optInt("signed_items")
        line = when {
            k == null || !k.optBoolean("have") -> "This phone has not made its signing key yet. It does by itself within a few minutes."
            !k.optBoolean("attest_ok") -> "This phone could not prove it is an unmodified phone (${k.optString("reason")}), so its lines count zero for the dividend. Everything else works."
            else -> "This phone signs what it sends, with a key in its ${if (k.optString("level") == "strongbox") "StrongBox security chip" else "secure hardware"}. $n of its lines are signed. Only signed lines can answer a buyer."
        }
    }
    if (line.isNotBlank()) Text(line, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}
