package dev.pan.app.ui.settings

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import dev.pan.app.vpn.Edition
import dev.pan.app.vpn.LinkManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Settings > This phone: the HTTPS link switch (docs/FEATURES.md, "HTTPS link"). Off is the usual
 * link (WireGuard); on, the phone reaches its hub over HTTPS instead, for networks that block
 * WireGuard. The China edition has no WireGuard, so it shows only one line saying so.
 */
@Composable
internal fun LinkModeSwitch(link: LinkManager, snackbar: SnackbarHostState) {
    if (!Edition.tunnels.present) {
        Text("Link: HTTPS. This edition has no WireGuard.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        return
    }
    val scope = rememberCoroutineScope()
    var https by remember { mutableStateOf(link.mode == LinkManager.MODE_HTTPS) }
    var busy by remember { mutableStateOf(false) }
    SettingToggle(
        title = "HTTPS link",
        description = if (https) "On. This phone reaches your computer over HTTPS, for networks that block the usual link"
                      else "Off. This phone uses the usual link. Turn it on where that one is blocked",
        checked = https,
        onToggle = { want ->
            if (!busy) {
                busy = true
                scope.launch {
                    val why = withContext(Dispatchers.IO) {
                        link.setMode(if (want) LinkManager.MODE_HTTPS else LinkManager.MODE_WIREGUARD)
                    }
                    busy = false
                    if (why == null) https = want else snackbar.showSnackbar(why)
                }
            }
        }
    )
}
