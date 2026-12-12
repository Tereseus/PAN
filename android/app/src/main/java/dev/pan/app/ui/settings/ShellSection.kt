package dev.pan.app.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import dev.pan.app.shell.ShellClient
import dev.pan.app.shell.ShellStarter
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * ΠAN's own shell (boards 1233, 1332): how ΠAN uses this phone's apps, on a hidden screen of its
 * own, with nothing to switch on in Accessibility. Started once with Wireless debugging and a
 * pairing code; after that ΠAN starts it again by itself at home.
 */
@Composable
fun ShellSection() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var up by remember { mutableStateOf(false) }
    var said by remember { mutableStateOf(ShellStarter.lastResult) }
    LaunchedEffect(Unit) {
        while (true) {
            up = withContext(Dispatchers.IO) { ShellClient.up() }
            said = ShellStarter.lastResult
            delay(2000)
        }
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text("ΠAN's shell: " + if (up) "running" else "not running", style = MaterialTheme.typography.titleSmall)
        Text("Lets ΠAN open your apps, read them and type in them on a hidden screen of its own, so your screen stays yours. It shows you what it will send and waits for your yes.",
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (!up) Text("Once: " + ShellStarter.ONE_LINE, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (said.isNotEmpty()) Text(said, style = MaterialTheme.typography.bodySmall)
        if (!up) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(onClick = { ShellStarter.beginPairing(context); ShellStarter.openDeveloperOptions(context) }) { Text("Start") }
            if (ShellStarter.canSwitchDebugging(context)) OutlinedButton(onClick = { scope.launch { said = ShellStarter.start(context) } }) { Text("Start again") }
        }
    }
}
