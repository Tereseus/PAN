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
}
