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
    val sounds = listOf(if (beepOn) "sounds on" else "sounds off", if (vibrationOn) "vibration on" else "vibration off").joinToString(", ")
    val memoryLocked = remember { dev.pan.app.ui.memory.Fingerprint.lockOn(ctx) }
    val hubMs = SettingsCache.get(ctx, "tiers")?.optJSONObject("speeds")?.optJSONObject("hub")?.optLong("avg_ms")?.takeIf { it > 0 }
    val connected = accessories.filter { it.connected }

    return mapOf(
        "guide" to "What ΠAN does and how to use it, with pictures",
        "connection" to listOf(deviceName.ifBlank { "This phone" }, connection).joinToString(" · "),
        "voice" to "Answers to $panName · $sounds",
        "accessories" to when {
            connected.isEmpty() -> "None connected"
            connected.size == 1 -> "${connected[0].name} connected"
            else -> "${connected.size} connected: ${connected.take(2).joinToString(", ") { it.name }}"
        },
        // The smart model picked on the Models page, from the last copy of the hub's choices.
        "models" to (SettingsCache.get(ctx, "choices")?.let { c ->
            val cur = c.optString("current")
            val a = c.optJSONArray("choices")
            val name = a?.let { arr -> (0 until arr.length()).map { arr.getJSONObject(it) }.firstOrNull { it.optString("id") == cur }?.optString("name") }
            name?.let { "Smart model: $it" }
        } ?: "Pick your smart model"),
        "privacy" to listOf(if (memoryLocked) "Memory locked" else "Memory not locked", if (incognitoOn) "Incognito on" else "Incognito off").joinToString(" · "),
        "diagnostics" to (hubMs?.let { "Your hub: first word in ${secsWords(it)} on average" } ?: "How your hub is doing: speed, models, errors"),
        "about" to "Version ${dev.pan.app.BuildConfig.VERSION_NAME}",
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
    LaunchedEffect(Unit) {
        if (!viewModel.ownersDevice()) return@LaunchedEffect
        while (true) {
            viewModel.hub("GET", "/api/v1/client/machines")?.takeIf { it.first == 200 }?.let { r ->
                val a = r.second.optJSONArray("machines")
                machines = if (a == null) emptyList() else (0 until a.length()).map { a.getJSONObject(it) }
            }
            delay(30_000)
        }
    }
    val list = machines ?: return
    if (list.isEmpty()) return
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("Your machines", style = MaterialTheme.typography.titleMedium)
            list.forEach { m ->
                val problems = m.optJSONArray("problems")
                val n = problems?.length() ?: 0
                val online = m.optBoolean("online")
                Column {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(m.optString("name"), style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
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
        }
    }
}
