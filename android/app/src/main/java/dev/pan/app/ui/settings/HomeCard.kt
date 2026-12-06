package dev.pan.app.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * Your home (board 1278, the owner Dec 6): Home Assistant, which drives the plugs and lights. It
 * says whether ΠAN is connected and what it can switch, and connects it with one sign in: the
 * person's own Home Assistant name and password, sent once to their own hub, which hands them to
 * Home Assistant and keeps only a key of its own (service/src/ha-connect.js). Nothing to copy.
 * Devices that dropped off show here; ΠAN reconnects them in the background (ha-watch.js).
 * Owner's devices only.
 */
@Composable
internal fun HomeCard(viewModel: SettingsViewModel) {
    val scope = rememberCoroutineScope()
    var home by remember { mutableStateOf<JSONObject?>(null) }
    var refresh by remember { mutableIntStateOf(0) }
    var asking by remember { mutableStateOf(false) }
    LaunchedEffect(refresh) {
        if (!viewModel.ownersDevice() && !dev.pan.app.network.PanServerClient.ownerViewForTest) return@LaunchedEffect
        while (true) {
            val r = viewModel.hub("GET", "/api/v1/ha/home")
            if (r?.first == 200) home = r.second
            // Debug builds on a test phone paired for a person (TEST_OWNER_VIEW): the hub refuses, so
            // draw the not-connected card to try the sign in screens.
            else if (dev.pan.app.network.PanServerClient.ownerViewForTest) home = JSONObject().put("found", "http://127.0.0.1")
            delay(60_000)
        }
    }
    val h = home ?: return
    val connected = h.optBoolean("enabled")
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Your home", style = MaterialTheme.typography.titleMedium)
            when {
                connected -> {
                    val sw = h.optInt("switches"); val li = h.optInt("lights")
                    Text("Home Assistant is connected. ΠAN can switch ${plural(sw, "plug or switch", "plugs and switches")} and ${plural(li, "light", "lights")}.",
                        style = MaterialTheme.typography.bodyMedium)
                    val missing = h.optJSONArray("missing")
                    if (missing != null && missing.length() > 0) {
                        Text("Not answering now, ΠAN is reconnecting:", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                        for (i in 0 until missing.length()) Text("• " + missing.getJSONObject(i).optString("name"),
                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                h.optString("found").isNotBlank() -> {
                    Text("Home Assistant runs on your hub, but ΠAN is not connected to it yet, so it cannot switch your plugs or lights.",
                        style = MaterialTheme.typography.bodyMedium)
                    Button(onClick = { asking = true }) { Text("Connect Home Assistant") }
                }
                else -> Text("ΠAN did not find Home Assistant on your hub. It drives plugs, lights and the rest of your home.",
                    style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
    if (asking) HomeSignIn(viewModel, onDone = { ok -> asking = false; if (ok) refresh++ })
}

private fun plural(n: Int, one: String, many: String) = if (n == 1) "1 $one" else "$n $many"

/** The sign in: name and password, then a code when Home Assistant asks for one. */
@Composable
private fun HomeSignIn(viewModel: SettingsViewModel, onDone: (Boolean) -> Unit) {
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var flowId by remember { mutableStateOf<String?>(null) }
    var needCode by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var line by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = { if (!busy) onDone(false) },
        title = { Text("Connect Home Assistant") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(if (needCode) "Home Assistant asks for the code from your sign in app."
                    else "Sign in with your Home Assistant name and password, once. They go to your own hub, which keeps only a key of its own.",
                    style = MaterialTheme.typography.bodySmall)
                if (needCode) OutlinedTextField(code, { code = it }, label = { Text("Code") }, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.fillMaxWidth())
                else {
                    OutlinedTextField(name, { name = it }, label = { Text("Name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(password, { password = it }, label = { Text("Password") }, singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password), modifier = Modifier.fillMaxWidth())
                }
                if (line.isNotBlank()) Text(line, style = MaterialTheme.typography.bodySmall,
                    color = if (busy) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.error)
            }
        },
        confirmButton = {
            TextButton(enabled = !busy && (if (needCode) code.isNotBlank() else name.isNotBlank() && password.isNotEmpty()), onClick = {
                busy = true; line = "Connecting…"
                scope.launch {
                    val body = JSONObject()
                    if (needCode) body.put("flow_id", flowId).put("code", code.trim())
                    else { body.put("username", name.trim()).put("password", password); flowId?.let { body.put("flow_id", it) } }
                    val r = viewModel.hub("POST", "/api/v1/ha/sign-in", body)
                    busy = false
                    val j = r?.second
                    when {
                        r == null -> line = "ΠAN could not reach your hub."
                        j?.optBoolean("connected") == true -> { password = ""; onDone(true) }
                        j?.optString("need") == "code" -> { needCode = true; flowId = j.optString("flow_id"); line = j.optString("error") }
                        else -> { flowId = j?.optString("flow_id")?.takeIf { it.isNotBlank() }; line = j?.optString("error").orEmpty().ifBlank { "That did not work." } }
                    }
                }
            }) { Text("Connect") }
        },
        dismissButton = { TextButton(enabled = !busy, onClick = { onDone(false) }) { Text("Cancel") } },
    )
}
