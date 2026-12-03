package dev.pan.app.ui.people

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import dev.pan.app.interpret.NearbyPeers
import dev.pan.app.interpret.PeerPrefs

private val PERMS = arrayOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_ADVERTISE,
    Manifest.permission.BLUETOOTH_CONNECT, Manifest.permission.ACCESS_FINE_LOCATION)

/**
 * "Translate with a phone nearby" (board 1202): talk with someone whose own ΠAN phone is next to
 * this one, each of you in your own language, without adding them to People. First the name the
 * other person will see and the language you speak, then the phones nearby.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PeerTalkEntry(modifier: Modifier = Modifier) {
    val context = LocalContext.current
    var setting by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf(PeerPrefs.name(context)) }
    var lang by remember { mutableStateOf(PeerPrefs.language(context)) }
    var refused by remember { mutableStateOf(false) }
    val go = {
        PeerPrefs.save(context, name, lang)
        NearbyPeers.start(context, name, lang)
    }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { got ->
        if (got.values.all { it }) go() else refused = true
    }
    TextButton(onClick = { setting = true }, modifier = modifier) { Text("Translate with a phone nearby") }

    if (setting) AlertDialog(
        onDismissRequest = { setting = false },
        title = { Text("Translate with a phone nearby") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("For someone with ΠAN on their own phone. Each of you speaks your own language, and each phone says the other person's words in yours. They do not need to be in People.",
                    style = MaterialTheme.typography.bodyMedium)
                OutlinedTextField(value = name, onValueChange = { name = it.take(40) }, singleLine = true,
                    label = { Text("The name they will see") }, modifier = Modifier.fillMaxWidth())
                Text("The language you speak", style = MaterialTheme.typography.labelLarge)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    PeerPrefs.languages(context).forEach { code ->
                        FilterChip(selected = lang == code, onClick = { lang = code }, label = { Text(PeerPrefs.label(code)) })
                    }
                }
                if (refused) Text("ΠAN needs Nearby devices (and location, which Android asks for with it) to find the other phone.",
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            }
        },
        confirmButton = {
            Button(onClick = {
                setting = false
                if (PERMS.all { ContextCompat.checkSelfPermission(context, it) == PackageManager.PERMISSION_GRANTED }) go() else ask.launch(PERMS)
            }) { Text("Find phones") }
        },
        dismissButton = { TextButton(onClick = { setting = false }) { Text("Cancel") } },
    )
}

/** What a talk with a phone nearby needs on screen, over every tab: the list, the code, the talk, its end. */
@Composable
fun PeerTalkPanel(modifier: Modifier = Modifier) {
    val st by NearbyPeers.state.collectAsState()
    when (val s = st) {
        NearbyPeers.State.Off -> {}
        is NearbyPeers.State.Looking -> AlertDialog(
            onDismissRequest = {},
            title = { Text("Phones nearby") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Ask the other person to open Translate with a phone nearby too. Nothing is shared until you both say yes.",
                        style = MaterialTheme.typography.bodyMedium)
                    s.note?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
                    if (s.nearby.isEmpty()) Text("Looking…", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    s.nearby.forEach { n ->
                        HorizontalDivider()
                        Column(Modifier.fillMaxWidth().clickable { NearbyPeers.ask(n) }.padding(vertical = 10.dp)) {
                            Text(n.name, style = MaterialTheme.typography.titleMedium)
                            Text("Speaks ${PeerPrefs.label(n.lang)}. Tap to ask.", style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            },
            confirmButton = { TextButton(onClick = { NearbyPeers.stop() }) { Text("Stop looking") } },
        )
        is NearbyPeers.State.Joining -> AlertDialog(
            onDismissRequest = {},
            title = { Text("Connecting") },
            text = { Text("Reaching ${s.name}…") },
            confirmButton = { TextButton(onClick = { NearbyPeers.stop("Cancelled.") }) { Text("Cancel") } },
        )
        is NearbyPeers.State.Confirm -> AlertDialog(
            onDismissRequest = {},
            title = { Text(if (s.asked) "${s.name} wants to talk" else "Talk with ${s.name}?") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("They speak ${PeerPrefs.label(s.lang)}. Both phones show this number:", style = MaterialTheme.typography.bodyMedium)
                    Text(s.code.chunked(3).joinToString(" "), style = MaterialTheme.typography.displaySmall, fontWeight = FontWeight.SemiBold)
                    Text(if (s.saidYes) "You said yes. Waiting for ${s.name} to say yes too."
                        else "Say yes only if their phone shows the same number.", style = MaterialTheme.typography.bodySmall)
                }
            },
            confirmButton = { if (!s.saidYes) Button(onClick = { NearbyPeers.answer(true) }) { Text("Yes") } },
            dismissButton = { TextButton(onClick = { NearbyPeers.answer(false) }) { Text(if (s.saidYes) "Cancel" else "No") } },
        )
        is NearbyPeers.State.Talking -> Surface(modifier = modifier, shape = MaterialTheme.shapes.large,
            color = MaterialTheme.colorScheme.secondaryContainer, tonalElevation = 3.dp) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(start = 14.dp, end = 4.dp)) {
                Text("Translating with ${s.name}", style = MaterialTheme.typography.labelLarge)
                TextButton(onClick = { NearbyPeers.stop("You ended it.") }) { Text("End") }
            }
        }
        is NearbyPeers.State.Ended -> AlertDialog(
            onDismissRequest = { NearbyPeers.dismiss() },
            title = { Text("Translate with a phone nearby") },
            text = { Text(s.why) },
            confirmButton = { TextButton(onClick = { NearbyPeers.dismiss() }) { Text("OK") } },
        )
    }
}
