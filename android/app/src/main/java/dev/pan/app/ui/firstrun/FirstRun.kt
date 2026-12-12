package dev.pan.app.ui.firstrun

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat

/**
 * First run (board 1306, install plan section 4): a welcome, then each permission on its own screen
 * with its reason, then the pairing scan. Before this, a new phone got every Android ask at once with
 * no word of why. Shown once, on a phone that has never given the microphone; a phone set up before
 * (his own) never sees it. A permission already given is skipped, and "Not now" is always there.
 */
object FirstRun {
    private const val PREFS = "pan_first_run"
    private const val DONE = "done"
    private const val FLOW = "shown"

    /** One permission screen: what Android asks for, a title, and why ΠAN wants it. */
    data class Ask(val perms: List<String>, val title: String, val why: String)

    /** Pure: the asks for this Android version, in order. */
    fun asks(sdk: Int): List<Ask> = buildList {
        add(Ask(listOf(Manifest.permission.RECORD_AUDIO), "Hear you",
            "So you can talk to ΠAN. What it hears goes to your own computer at home. If you pick a smart model, hard questions go to it too."))
        if (sdk >= Build.VERSION_CODES.TIRAMISU) add(Ask(listOf(Manifest.permission.POST_NOTIFICATIONS), "Tell you things",
            "So ΠAN can show that it is listening, and tell you when something you asked for is done."))
        add(Ask(listOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION), "Know where you are",
            "For the weather, the way somewhere, and reminders by place. Where you are stays on your computer."))
        if (sdk >= Build.VERSION_CODES.S) add(Ask(listOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT), "Nearby devices",
            "So ΠAN can find your Medallion, and know when you are in the car."))
        add(Ask(listOf(Manifest.permission.READ_CALENDAR), "Your calendar",
            "So ΠAN can tell you what is next today. It only reads it."))
    }

    private fun granted(ctx: Context, p: String) = ContextCompat.checkSelfPermission(ctx, p) == PackageManager.PERMISSION_GRANTED

    /** The asks still open on this phone. */
    fun open(ctx: Context): List<Ask> = asks(Build.VERSION.SDK_INT).filter { a -> a.perms.any { !granted(ctx, it) } }

    /** Show the first run? Never after it was done, and never on a phone that already gave the microphone. */
    fun needed(ctx: Context): Boolean {
        val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (prefs.getBoolean(DONE, false)) return false
        if (granted(ctx, Manifest.permission.RECORD_AUDIO)) { prefs.edit().putBoolean(DONE, true).apply(); return false }
        return true
    }

    /** True when this phone went through these screens: its "Not now" answers are then kept, not asked again at every start. */
    fun shownFlow(ctx: Context): Boolean = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(FLOW, false)

    fun markDone(ctx: Context) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(DONE, true).putBoolean(FLOW, true).apply()
    }
}

@Composable
fun FirstRunFlow(onDone: () -> Unit) {
    val context = LocalContext.current
    val asks = remember { FirstRun.open(context) }
    // 0 = welcome, 1..asks.size = the asks, then screen control (only when it is off), then pair.
    val screenStep = remember { !dev.pan.app.ui.settings.ScreenControl.isOn(context) }
    var step by rememberSaveable { mutableIntStateOf(0) }
    val next = { step += 1 }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { next() }

    Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(
            modifier = Modifier.fillMaxSize().safeDrawingPadding().padding(28.dp),
            verticalArrangement = Arrangement.Center,
        ) {
            when {
                step == 0 -> Page(
                    title = "Welcome to ΠAN",
                    body = "ΠAN remembers your life with you. It lives on your own computer at home, and this phone is its ears and voice.\n\nA few quick questions first, one at a time.",
                    yes = "Start", onYes = next, no = null, onNo = {},
                )
                step <= asks.size -> {
                    val a = asks[step - 1]
                    Page(
                        title = a.title, body = a.why,
                        yes = "Continue", onYes = { launcher.launch(a.perms.toTypedArray()) },
                        no = "Not now", onNo = next,
                        note = "Android asks next. You can change it any time in Android's settings.",
                    )
                }
                // Screen control (board 1323): Android lets only the person switch it on, so this
                // says what it is for and opens the exact switch. It moves on either way.
                screenStep && step == asks.size + 1 -> Page(
                    title = "Use this phone's screen",
                    body = dev.pan.app.ui.settings.ScreenControl.WHAT + "\n\nAndroid lets only you switch it on. The next screen is the switch: turn on ΠAN, then come back.",
                    yes = "Open the switch", onYes = { dev.pan.app.ui.settings.ScreenControl.open(context); next() },
                    no = "Not now", onNo = next,
                    note = dev.pan.app.ui.settings.ScreenControl.RESTRICTED + " It is also in Settings, This phone.",
                )
                else -> Page(
                    title = "Pair with your computer",
                    body = "On the computer that runs ΠAN, open its Pair a phone page. Then scan the code it shows.",
                    yes = "Scan the code", onYes = {
                        context.startActivity(Intent(context, dev.pan.app.vpn.ScanPairActivity::class.java))
                        onDone()
                    },
                    no = "Later", onNo = onDone,
                )
            }
        }
    }
}

@Composable
private fun Page(title: String, body: String, yes: String, onYes: () -> Unit, no: String?, onNo: () -> Unit, note: String? = null) {
    Text(title, style = MaterialTheme.typography.headlineMedium)
    Spacer(Modifier.height(16.dp))
    Text(body, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
    if (note != null) {
        Spacer(Modifier.height(12.dp))
        Text(note, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
    Spacer(Modifier.height(32.dp))
    Button(onClick = onYes, modifier = Modifier.fillMaxWidth()) { Text(yes) }
    if (no != null) TextButton(onClick = onNo, modifier = Modifier.fillMaxWidth()) { Text(no) }
}
