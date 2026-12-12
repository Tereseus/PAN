package dev.pan.app.ui.settings

import android.content.Intent
import android.provider.Settings
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.layout.padding
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import dev.pan.app.service.MessageListener
import kotlinx.coroutines.launch

/**
 * Settings > Privacy > Messages from your apps (board 1367, the owner Dec 10). Off by default. On: new
 * messages from his other apps go to his hub as they arrive (MessageListener), so Intuition knows who is
 * writing and about what. Turning it on the first time opens Android's own page to allow ΠAN to see
 * notifications; the switch shows on only once both are true. Owner only.
 */
@Composable
internal fun MessagesSwitch(viewModel: SettingsViewModel, snackbar: SnackbarHostState) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var owner by remember { mutableStateOf(false) }
    var on by remember { mutableStateOf(MessageListener.on(ctx)) }
    var allowed by remember { mutableStateOf(MessageListener.allowed(ctx)) }
    LaunchedEffect(Unit) { owner = viewModel.ownersDevice() }
    // Back from Android's page: read again whether it was allowed.
    val life = LocalLifecycleOwner.current
    DisposableEffect(life) {
        val o = LifecycleEventObserver { _, e -> if (e == Lifecycle.Event.ON_RESUME) allowed = MessageListener.allowed(ctx) }
        life.lifecycle.addObserver(o)
        onDispose { life.lifecycle.removeObserver(o) }
    }
    if (!owner) return
    val shown = on && allowed
    SettingToggle(
        title = "Messages from your apps",
        description = when {
            shown -> "On. New messages from Discord, Instagram, Messenger, texts, email and your other apps go to your hub as they arrive, so ΠAN knows who is writing and about what. ΠAN only reads them: it answers nothing"
            on -> "Allow ΠAN to see notifications on the page that opens, then come back. If the switch there is greyed out: tap App info below, tap the three dots at the top, choose Allow restricted settings, then try again"
            else -> "Off. ΠAN does not read messages from your other apps"
        },
        checked = shown,
        onToggle = { want ->
            MessageListener.setOn(ctx, want)
            on = want
            if (want && !allowed) {
                runCatching { ctx.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                    .onFailure { scope.launch { snackbar.showSnackbar("Open the phone's Settings, Notifications, Device and app notifications, and allow ΠAN.") } }
            }
        }
    )
    // Android holds this permission back from an app that did not come from the Play Store, until its
    // owner allows restricted settings on the app's info page (the owner hit this Dec 10).
    if (on && !allowed) androidx.compose.material3.OutlinedButton(
        onClick = { ScreenControl.appInfo(ctx) },
        modifier = androidx.compose.ui.Modifier.padding(horizontal = 16.dp)
    ) { androidx.compose.material3.Text("App info") }
}
