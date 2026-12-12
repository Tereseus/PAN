package dev.pan.app.ui.settings

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect

/**
 * Screen control (board 1323, the owner Dec 7: it should be on from the install and be a setting).
 * Android lets no app switch its own accessibility service on: only the person can, once, in
 * Android's Accessibility settings, and for an app not from the Play Store Android first wants
 * "Allow restricted settings" in the app's info. So ΠAN says what it is for, opens that exact
 * switch, and shows here whether it is on. Nothing is sent or bought without his yes.
 */
object ScreenControl {
    private fun component(ctx: Context) = ComponentName(ctx.packageName, "dev.pan.app.service.PanAccessibilityService")

    /** Pure: is the service in Android's list of switched on accessibility services? */
    fun onIn(enabled: String?, component: String, shortComponent: String): Boolean =
        enabled.orEmpty().split(':').any { it.equals(component, ignoreCase = true) || it.equals(shortComponent, ignoreCase = true) }

    fun isOn(ctx: Context): Boolean {
        val c = component(ctx)
        return onIn(Settings.Secure.getString(ctx.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES),
            c.flattenToString(), c.flattenToShortString())
    }

    /** ΠAN's own page in Accessibility where Android has one, else the Accessibility list. */
    fun open(ctx: Context) {
        val details = Intent("android.settings.ACCESSIBILITY_DETAILS_SETTINGS")
            .putExtra(Intent.EXTRA_COMPONENT_NAME, component(ctx).flattenToString())
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        runCatching { ctx.startActivity(details) }.onFailure {
            runCatching { ctx.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        }
    }

    /** The app's info page, where "Allow restricted settings" sits (the menu at the top). */
    fun appInfo(ctx: Context) {
        runCatching {
            ctx.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${ctx.packageName}"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
    }

    const val WHAT = "Lets ΠAN read and tap this phone's screen when you ask it to, like opening an app and writing a message. It shows you what it will send and waits for your yes."
    const val RESTRICTED = "If Android says the setting is restricted: open ΠAN's app info, tap the menu at the top, choose Allow restricted settings, then try again."
}

@Composable
fun ScreenControlSection() {
    val context = LocalContext.current
    var on by remember { mutableStateOf(ScreenControl.isOn(context)) }
    // Read again whenever he comes back from Android's settings.
    LifecycleResumeEffect(Unit) { on = ScreenControl.isOn(context); onPauseOrDispose { } }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text("Screen control: " + if (on) "on" else "off", style = MaterialTheme.typography.titleSmall)
        Text(ScreenControl.WHAT, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (!on) Text("Android lets only you switch it on, once. " + ScreenControl.RESTRICTED,
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(onClick = { ScreenControl.open(context) }) { Text(if (on) "Change" else "Turn on") }
            if (!on) OutlinedButton(onClick = { ScreenControl.appInfo(context) }) { Text("App info") }
        }
    }
}
