package dev.pan.app.ui.settings

import androidx.compose.material3.SnackbarHostState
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
 * Settings > Privacy > Keep nothing of other people (board 1283, the owner Dec 8). Off by default: ΠAN
 * keeps everyone's lines, sound and words together, as he decided. On, for places whose recording
 * laws need it: a line in someone else's voice keeps neither its sound nor its words (the hub's
 * keep_others setting, routes/api.js). Owner only.
 */
@Composable
internal fun KeepOthersSwitch(viewModel: SettingsViewModel, snackbar: SnackbarHostState) {
    val scope = rememberCoroutineScope()
    var off by remember { mutableStateOf<Boolean?>(null) }   // true: keep nothing of other people
    LaunchedEffect(Unit) {
        if (!viewModel.ownersDevice()) return@LaunchedEffect
        val r = viewModel.hub("GET", "/api/v1/settings") ?: return@LaunchedEffect
        if (r.first == 200) off = r.second.optString("keep_others", "on").trim('"').lowercase() == "off"
    }
    val now = off ?: return
    SettingToggle(
        title = "Keep nothing of other people",
        description = if (now) "On. When someone else talks near ΠAN, neither their voice nor their words are kept. Your own lines are kept as always"
                      else "Off. ΠAN keeps what people around you say, their voice and their words together, like your own",
        checked = now,
        onToggle = { want ->
            scope.launch {
                val r = viewModel.hub("PUT", "/api/v1/settings", JSONObject().put("keep_others", if (want) "off" else "on"))
                if (r != null && r.first == 200) off = want
                else snackbar.showSnackbar("ΠAN could not change that right now.")
            }
        }
    )
}
