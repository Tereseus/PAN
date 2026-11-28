package dev.pan.app.ui.settings

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

/**
 * Settings > Updates and about > Send a report (app 0.5.71). Before, it only opened Android's share
 * sheet and nothing reached the hub (the owner, Nov 28). Now his words go to his own hub
 * (`POST /api/v1/reports`, `{ text, source: 'app', app_version, device }` -> `{ ok, id }`), which
 * looks at his last few turns and writes what it finds into Memory > Reports. Sharing the phone's
 * details (PanReport) stays as a second choice.
 */
internal object ReportSend {
    const val SENT = "Sent to your hub. It will look at your last few turns."

    /** The device id the hub already knows this phone by (the X-Device-Id header, NetworkModule). */
    fun deviceId(model: String): String = model.lowercase().replace(" ", "-")

    /** What to say after a send: null status means the hub could not be reached. */
    fun result(status: Int?, ok: Boolean): String = when {
        status == null -> "Not sent. Your hub could not be reached. Try again when ΠAN is connected."
        status in 200..299 && ok -> SENT
        status == 404 -> "Not sent. Your hub is older and cannot take reports yet. Update the hub, or share the report instead."
        else -> "Not sent. Your hub said no (error $status). Try again, or share the report instead."
    }
}

@Composable
internal fun SendReportSection(viewModel: SettingsViewModel) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var text by rememberSaveable { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var result by remember { mutableStateOf<String?>(null) }
    var preview by remember { mutableStateOf<String?>(null) }

    Text("Send a report", style = MaterialTheme.typography.titleMedium)
    OutlinedTextField(
        value = text,
        onValueChange = { text = it; result = null },
        label = { Text("What went wrong?") },
        modifier = Modifier.fillMaxWidth(),
        minLines = 2,
        maxLines = 6,
    )
    Button(
        onClick = {
            sending = true
            result = null
            scope.launch {
                val body = org.json.JSONObject()
                    .put("text", text.trim())
                    .put("source", "app")
                    .put("app_version", dev.pan.app.BuildConfig.VERSION_NAME)
                    .put("device", ReportSend.deviceId(android.os.Build.MODEL))
                val r = viewModel.hub("POST", "/api/v1/reports", body)
                val ok = r != null && r.second.optBoolean("ok", false)
                result = ReportSend.result(r?.first, ok)
                if (ok) text = ""
                sending = false
            }
        },
        enabled = text.isNotBlank() && !sending,
        modifier = Modifier.fillMaxWidth(),
    ) { Text(if (sending) "Sending…" else "Send") }
    result?.let {
        Text(it, style = MaterialTheme.typography.bodyMedium,
            color = if (it == ReportSend.SENT) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error)
    }
    Text("Your words go to your own hub, nowhere else. It reads your last few turns with them and puts what it finds in Memory, Reports.",
        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    // The older way, kept as a second choice: the phone's details through Android's share sheet.
    TextButton(onClick = { preview = PanReport.build(context) }) { Text("Share the phone's details instead") }
    preview?.let { report ->
        AlertDialog(
            onDismissRequest = { preview = null },
            title = { Text("The phone's details") },
            text = {
                Text(report, style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.heightIn(max = 420.dp).verticalScroll(rememberScrollState()))
            },
            confirmButton = {
                TextButton(onClick = {
                    val ok = runCatching { PanReport.share(context, report) }.isSuccess
                    preview = null
                    if (!ok) result = "Could not open the share sheet."
                }) { Text("Share") }
            },
            dismissButton = { TextButton(onClick = { preview = null }) { Text("Cancel") } },
        )
    }
}
