package dev.pan.app.ui.settings

import android.content.Context
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

/**
 * Settings as cards (the owner, Dec 1: "make them all be cards"). Every group is a card in the same
 * style, with a live line under its title so the list says something before it is opened. Tapping
 * a card opens its page, as the rows did. The live lines are read on this phone, except the hub's
 * speed, which comes from the last copy the How ΠAN works cards kept (TierCards.kt, settings cache).
 */
@Composable
internal fun SettingsPageCard(title: String, line: String, icon: ImageVector, onClick: () -> Unit) {
    Card(onClick = onClick, modifier = Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(icon, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
            Spacer(Modifier.width(16.dp))
            Column(Modifier.weight(1f)) {
                Text(title, style = MaterialTheme.typography.titleMedium)
                Text(line, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** The settings cache: the last answers of the hub calls the cards make, so they draw at once. */
internal object SettingsCache {
    private fun prefs(ctx: Context) = ctx.getSharedPreferences("pan_settings_cache", Context.MODE_PRIVATE)
    fun get(ctx: Context, key: String): JSONObject? =
        prefs(ctx).getString(key, null)?.let { runCatching { JSONObject(it) }.getOrNull() }
    fun put(ctx: Context, key: String, value: JSONObject) { prefs(ctx).edit().putString(key, value.toString()).apply() }
}

private fun secsWords(ms: Long): String = if (ms < 10_000) "%.1f s".format(ms / 1000.0) else "${ms / 1000} s"

/** The live line under each card, by page key. Re-read every few seconds while the list shows. */
@Composable
internal fun rememberPageLines(
    viewModel: SettingsViewModel,
    deviceName: String,
    beepOn: Boolean,
    vibrationOn: Boolean,
    incognitoOn: Boolean,
): Map<String, String> {
    val ctx = LocalContext.current
    var connection by remember { mutableStateOf("Checking…") }
    val link = viewModel.remoteAccessManager.link
    LaunchedEffect(Unit) {
        while (true) {
            connection = withContext(Dispatchers.IO) {
                val proxy = runCatching { viewModel.getRemoteProxyUrl() }.getOrNull()
                when {
                    proxy != null && proxy == link.baseUrlIfConnected() -> "Connected through ΠAN Link"
                    proxy != null -> "Connected, by the backup route"
                    else -> "Not connected yet"
                }
            }
            delay(5_000)
        }
    }
    val accessories by viewModel.accessoryHub.accessories.collectAsState()
    LaunchedEffect(Unit) { runCatching { viewModel.accessoryHub.start(); viewModel.accessoryHub.refresh() } }

    val panName = dev.pan.app.util.PanName.name.ifBlank { "ΠAN" }
    val memoryLocked = remember { dev.pan.app.ui.memory.Fingerprint.lockOn(ctx) }
    val hubMs = SettingsCache.get(ctx, "tiers")?.optJSONObject("speeds")?.optJSONObject("hub")?.optLong("avg_ms")?.takeIf { it > 0 }
    val connected = accessories.filter { it.connected }

    val smart = SettingsCache.get(ctx, "choices")?.let { c ->
        val cur = c.optString("current")
        val a = c.optJSONArray("choices")
        a?.let { arr -> (0 until arr.length()).map { arr.getJSONObject(it) }.firstOrNull { it.optString("id") == cur }?.optString("name") }
    }
    val acc = when {
        connected.isEmpty() -> null
        connected.size == 1 -> "${connected[0].name} connected"
        else -> "${connected.size} connected"
    }
    // Five pages (board 1238, the owner Dec 5: nine pages were too many).
    return mapOf(
        // Everything ΠAN runs on: the smart model, the hub's models, the machines, what runs now.
        "pan" to listOfNotNull(smart?.let { "Smart model: $it" } ?: "Pick your smart model",
            hubMs?.let { "first word in ${secsWords(it)}" }).joinToString(" · "),
        "phone" to listOfNotNull(deviceName.ifBlank { "This phone" }, connection, "answers to $panName", acc).joinToString(" · "),
        "privacy" to listOf(if (memoryLocked) "Memory locked" else "Memory not locked", if (incognitoOn) "Incognito on" else "Incognito off").joinToString(" · "),
        "about" to "Version ${dev.pan.app.BuildConfig.VERSION_NAME} · how to use ΠAN · send a report",
        "developer" to "Services, the Hub screen, test switches",
    )
}

/**
 * What is running now on his computers and rented machines (the hub's GET /api/v1/jobs/running):
 * benches, training, the memory notes, tests. Owner's devices only, and only while something runs.
 */
@Composable
internal fun RunningNowCard(viewModel: SettingsViewModel) {
    var jobs by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    LaunchedEffect(Unit) {
        if (!viewModel.ownersDevice()) return@LaunchedEffect
        while (true) {
            viewModel.hub("GET", "/api/v1/jobs/running")?.takeIf { it.first == 200 }?.let { r ->
                val a = r.second.optJSONArray("jobs")
                jobs = if (a == null) emptyList() else (0 until a.length()).map { a.getJSONObject(it) }
            }
            delay(10_000)
        }
    }
    if (jobs.isEmpty()) return
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("Running now", style = MaterialTheme.typography.titleMedium)
            jobs.forEach { j ->
                val mins = j.optInt("minutes")
                val time = if (mins < 1) "just started" else if (mins < 90) "$mins min" else "${mins / 60} h ${mins % 60} min"
                Column {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(j.optString("title"), style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
                        Text(time, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    val parts = listOfNotNull(
                        j.optString("where").takeIf { it.isNotBlank() }?.let { "on ${if (it == "hub") "your hub" else it}" },
                        j.optString("detail").takeIf { it.isNotBlank() },
                    )
                    if (parts.isNotEmpty()) Text(parts.joinToString(" · "), style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (j.optBoolean("waiting")) Text("Waiting while you talk", style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.primary)
                    else if (j.optBoolean("waits_for_talk")) Text("Stops while you talk", style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
}

/**
 * His machines (board 1196): one row each, OK or its open problems in words, and whether it is
 * online. From the hub's GET /api/v1/client/machines. Owner's devices only. ProDesk 2 and 3 are
 * never listed (the hub leaves them out).
 */
@Composable
internal fun MachinesCard(viewModel: SettingsViewModel) {
    var machines by remember { mutableStateOf<List<JSONObject>?>(null) }
    // Which one is the hub (GET /api/v1/compute marks it): the owner, Dec 6, could not tell his hub
    // from its computer name.
    var hubId by remember { mutableStateOf("") }
    LaunchedEffect(Unit) {
        if (!viewModel.ownersDevice()) return@LaunchedEffect
        viewModel.hub("GET", "/api/v1/compute")?.takeIf { it.first == 200 }?.second?.optJSONArray("machines")?.let { a ->
            for (i in 0 until a.length()) a.getJSONObject(i).takeIf { it.optBoolean("hub") }?.let { hubId = it.optString("id") }
        }
        while (true) {
            viewModel.hub("GET", "/api/v1/client/machines")?.takeIf { it.first == 200 }?.let { r ->
                val a = r.second.optJSONArray("machines")
                machines = if (a == null) emptyList() else (0 until a.length()).map { a.getJSONObject(it) }
            }
            delay(30_000)
        }
    }
    val list = machines ?: return
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("Your machines", style = MaterialTheme.typography.titleMedium)
            list.forEach { m ->
                val problems = m.optJSONArray("problems")
                val n = problems?.length() ?: 0
                val online = m.optBoolean("online")
                Column {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(m.optString("name") + if (hubId.isNotEmpty() && m.optString("id") == hubId) " (your hub)" else "", style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
                        Text(
                            when { n > 0 -> if (n == 1) "1 problem" else "$n problems"; online -> "OK"; else -> "Offline" },
                            style = MaterialTheme.typography.bodySmall,
                            color = if (n > 0) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    if (!online) Text("Not heard from since ${m.optString("last_seen").take(16)}", style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                    for (i in 0 until n) {
                        Text("• " + problems!!.getJSONObject(i).optString("line"), style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
            AddComputer(viewModel)
        }
    }
}

/**
 * Add a computer (board 1238): a one time install link from the hub (GET /api/v1/client/invite,
 * good for 30 minutes), and the one line to run on the new computer. Copy it, or open the link there.
 */
@Composable
private fun AddComputer(viewModel: SettingsViewModel) {
    val scope = rememberCoroutineScope()
    val clip = androidx.compose.ui.platform.LocalClipboardManager.current
    var invite by remember { mutableStateOf<JSONObject?>(null) }
    var trouble by remember { mutableStateOf("") }
    if (invite == null) {
        OutlinedButton(onClick = {
            scope.launch {
                val r = viewModel.hub("GET", "/api/v1/client/invite?name=new-computer&ttl_minutes=30")
                if (r == null || r.first != 200) trouble = "Your hub could not make a link right now."
                else { invite = r.second.optJSONObject("install"); trouble = "" }
            }
        }, modifier = Modifier.fillMaxWidth()) { Text("Add a computer") }
        if (trouble.isNotBlank()) Text(trouble, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        return
    }
    val i = invite!!
    Text("On the new computer, open this link in a browser, or run the line below. It works once, for 30 minutes.",
        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    Text(i.optString("url"), style = MaterialTheme.typography.bodyMedium)
    Text("Windows (PowerShell): " + i.optString("windows"), style = MaterialTheme.typography.bodySmall)
    Text("Linux: " + i.optString("linux"), style = MaterialTheme.typography.bodySmall)
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        TextButton(onClick = { clip.setText(androidx.compose.ui.text.AnnotatedString(i.optString("url"))) }) { Text("Copy the link") }
        TextButton(onClick = { clip.setText(androidx.compose.ui.text.AnnotatedString(i.optString("windows"))) }) { Text("Copy the Windows line") }
    }
}
