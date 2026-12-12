package dev.pan.app.ui.people

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Badge
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

/**
 * People > From your apps (board 1368, the owner Dec 10): the people who write to him on Discord,
 * Instagram, Messenger, texts, email and his other apps (service/MessageListener.kt brings their
 * messages to the hub). Each new name an app shows ("Night Owl" on Discord) waits under "New on
 * your apps" until he says who it is (Alex); then it is one of Alex's accounts and one of the names Alex
 * goes by, and Alex's card shows his messages from every app. The card shows only what mattered (the
 * hub's own model judged it work, a friend or his life) unless he picks All messages.
 * Hub: service/src/known-people.js, GET /api/v1/people/known and the routes beside it. Owner only.
 */

internal data class KnownAccount(val id: Int, val app: String, val appName: String, val handle: String, val lastAt: Long, val count: Int,
                                 val lastText: String = "", val lastAbout: String = "")
internal data class KnownPerson(val id: Int, val name: String, val names: List<String>, val accounts: List<KnownAccount>,
                                val lastText: String, val lastAt: Long, val picksWeek: Int)
internal data class KnownMessage(val id: Int, val appName: String, val conversation: String, val sender: String, val text: String,
                                 val at: Long, val about: String, val why: String, val project: String)

private fun strings(a: JSONArray?) = (0 until (a?.length() ?: 0)).map { a!!.optString(it) }.filter { it.isNotBlank() }
private fun account(o: JSONObject) = KnownAccount(o.optInt("id"), o.optString("app"), o.optString("app_name"), o.optString("handle"),
    o.optLong("last_at"), o.optInt("count"), o.optString("last_text").takeIf { it != "null" }.orEmpty(), o.optString("last_about").takeIf { it != "null" }.orEmpty())
private fun person(o: JSONObject): KnownPerson {
    val accs = o.optJSONArray("accounts")
    val last = o.optJSONObject("last")
    return KnownPerson(o.optInt("id"), o.optString("name"), strings(o.optJSONArray("names")),
        (0 until (accs?.length() ?: 0)).map { account(accs!!.getJSONObject(it)) },
        last?.optString("text").orEmpty(), last?.optLong("at") ?: 0L, o.optInt("picks_week"))
}

/** "3 min", "2 h", "Tue", "Dec 4": how long ago, short. */
internal fun agoShort(at: Long, now: Long = System.currentTimeMillis()): String {
    if (at <= 0) return ""
    val s = (now - at) / 1000
    return when {
        s < 60 -> "now"
        s < 3600 -> "${s / 60} min"
        s < 86400 -> "${s / 3600} h"
        s < 6 * 86400 -> java.text.SimpleDateFormat("EEE", java.util.Locale.getDefault()).format(java.util.Date(at))
        else -> java.text.SimpleDateFormat("MMM d", java.util.Locale.getDefault()).format(java.util.Date(at))
    }
}

@Composable
internal fun KnownPart(viewModel: PeopleViewModel) {
    val scope = rememberCoroutineScope()
    var people by remember { mutableStateOf<List<KnownPerson>?>(null) }
    var loose by remember { mutableStateOf<List<KnownAccount>>(emptyList()) }
    var failed by remember { mutableStateOf(false) }
    var openId by rememberSaveable { mutableStateOf(0) }
    var whoIs by remember { mutableStateOf<KnownAccount?>(null) }
    var tick by remember { mutableStateOf(0) }
    suspend fun load() {
        val r = viewModel.hub("GET", "/api/v1/people/known")
        if (r == null || r.first != 200) { failed = true; return }
        failed = false
        val p = r.second.optJSONArray("people")
        people = (0 until (p?.length() ?: 0)).map { person(p!!.getJSONObject(it)) }
        val u = r.second.optJSONArray("unlinked")
        loose = (0 until (u?.length() ?: 0)).map { account(u!!.getJSONObject(it)) }
    }
    LaunchedEffect(tick) { while (true) { load(); delay(15_000) } }

    val open = people?.firstOrNull { it.id == openId }
    if (openId != 0 && open != null) {
        KnownCard(viewModel, open, people.orEmpty(), onBack = { openId = 0 }, onChanged = { tick++ })
        return
    }

    LazyColumn(modifier = Modifier.fillMaxSize()) {
        item {
            Text("The people who write to you on Discord, Instagram, Messenger, texts, email and your other apps. Say who each new name is, and their messages from every app show under them.",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
        }
        val list = people
        if (list == null) {
            item {
                Text(if (failed) "ΠAN could not be reached. They show here when it can." else "Loading…",
                    style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
            }
            return@LazyColumn
        }
        if (list.isEmpty() && loose.isEmpty()) item {
            Text("Nobody yet. Turn on Settings, Privacy, Messages from your apps, and the people who write to you show here.",
                style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
        }
        if (loose.isNotEmpty()) {
            item { SectionTitle("New on your apps") }
            items(loose, key = { "a${it.id}" }) { a ->
                Row(modifier = Modifier.fillMaxWidth().padding(start = 20.dp, end = 12.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("${a.handle} on ${a.appName}", style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        if (a.lastText.isNotBlank()) Text(a.lastText, style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    TextButton(onClick = { whoIs = a }) { Text("Who is this?") }
                }
                HorizontalDivider(modifier = Modifier.padding(start = 20.dp))
            }
        }
        if (list.isNotEmpty()) {
            item { SectionTitle("People") }
            items(list, key = { "p${it.id}" }) { p ->
                Row(modifier = Modifier.fillMaxWidth().clickable { openId = p.id }.padding(start = 20.dp, end = 16.dp, top = 10.dp, bottom = 10.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Column(modifier = Modifier.weight(1f)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(p.name, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold)
                            Text("  " + p.accounts.map { it.appName }.distinct().joinToString(", "), style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        if (p.lastText.isNotBlank()) Text(p.lastText, style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    Column(horizontalAlignment = Alignment.End) {
                        Text(agoShort(p.lastAt), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        // How many of their messages this week mattered: a number, not a colour only.
                        if (p.picksWeek > 0) Badge { Text("${p.picksWeek}") }
                    }
                }
                HorizontalDivider(modifier = Modifier.padding(start = 20.dp))
            }
        }
    }

    whoIs?.let { a ->
        WhoIsDialog(a, people.orEmpty(), onDismiss = { whoIs = null }) { body ->
            scope.launch {
                val r = viewModel.hub("PUT", "/api/v1/people/accounts/${a.id}", body)
                whoIs = null
                if (r?.first == 200) load()
            }
        }
    }
}

@Composable
private fun SectionTitle(text: String) {
    Text(text, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold,
        modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = 14.dp, bottom = 4.dp))
}

/** Who an account is: someone already in the list, or a new person by the name he types. */
@Composable
private fun WhoIsDialog(a: KnownAccount, people: List<KnownPerson>, onDismiss: () -> Unit, onPick: (JSONObject) -> Unit) {
    var name by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Who is ${a.handle}?") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text("On ${a.appName}. Pick the person, or type their name.", style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                OutlinedTextField(value = name, onValueChange = { name = it.take(80) }, singleLine = true,
                    label = { Text("Name you use for them") }, modifier = Modifier.fillMaxWidth())
                val matches = people.filter { name.isBlank() || it.name.contains(name.trim(), ignoreCase = true) }.take(6)
                matches.forEach { p ->
                    TextButton(onClick = { onPick(JSONObject().put("person", p.id)) }) { Text(p.name) }
                }
            }
        },
        confirmButton = {
            TextButton(enabled = name.isNotBlank() && people.none { it.name.equals(name.trim(), ignoreCase = true) },
                onClick = { onPick(JSONObject().put("name", name.trim())) }) { Text("New person") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } }
    )
}

/** One person: the names they go by, their accounts, their messages from every app. */
@Composable
private fun KnownCard(viewModel: PeopleViewModel, p: KnownPerson, everyone: List<KnownPerson>, onBack: () -> Unit, onChanged: () -> Unit) {
    BackHandler { onBack() }
    val scope = rememberCoroutineScope()
    var all by rememberSaveable { mutableStateOf(false) }
    var messages by remember { mutableStateOf<List<KnownMessage>?>(null) }
    var hidden by remember { mutableStateOf(0) }
    var editing by remember { mutableStateOf(false) }
    var removing by remember { mutableStateOf(false) }
    LaunchedEffect(p.id, all) {
        while (true) {
            val r = viewModel.hub("GET", "/api/v1/people/known/${p.id}/messages" + if (all) "?all=1" else "")
            if (r?.first == 200) {
                val m = r.second.optJSONArray("messages")
                messages = (0 until (m?.length() ?: 0)).map {
                    val o = m!!.getJSONObject(it)
                    KnownMessage(o.optInt("id"), o.optString("app_name"), o.optString("conversation"), o.optString("sender"), o.optString("text"),
                        o.optLong("at"), o.optString("about").takeIf { a -> a != "null" }.orEmpty(), o.optString("why").takeIf { w -> w != "null" }.orEmpty(),
                        o.optString("project").takeIf { w -> w != "null" }.orEmpty())
                }
                hidden = r.second.optInt("hidden")
            }
            delay(15_000)
        }
    }
    Column(modifier = Modifier.fillMaxSize()) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(horizontal = 4.dp)) {
            IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") }
            Text(p.name, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            TextButton(onClick = { editing = true }) { Text("Names") }
        }
        if (p.names.isNotEmpty()) Text("Also called: ${p.names.joinToString(", ")}", style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 20.dp))
        p.accounts.forEach { a ->
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(start = 20.dp, end = 8.dp)) {
                Text("${a.appName}: ${a.handle}", style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                TextButton(onClick = {
                    scope.launch { viewModel.hub("PUT", "/api/v1/people/accounts/${a.id}", JSONObject().put("person", JSONObject.NULL)); onChanged() }
                }) { Text("Not them") }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(horizontal = 20.dp, vertical = 6.dp)) {
            FilterChip(selected = !all, onClick = { all = false; messages = null }, label = { Text("What matters") })
            FilterChip(selected = all, onClick = { all = true; messages = null }, label = { Text("All messages") })
        }
        HorizontalDivider()
        LazyColumn(modifier = Modifier.weight(1f).fillMaxWidth()) {
            val list = messages
            if (list == null) item {
                Text("Loading…", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(20.dp))
            } else {
                if (list.isEmpty()) item {
                    Text(if (all) "No messages from ${p.name} yet." else "Nothing from ${p.name} that mattered yet.",
                        style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(20.dp))
                }
                items(list, key = { it.id }) { m ->
                    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp)) {
                        val where = if (m.conversation.isNotBlank() && m.conversation != m.sender) " · ${m.conversation}" else ""
                        Text("${m.appName}$where · ${agoShort(m.at)}", style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(m.text, style = MaterialTheme.typography.bodyMedium)
                        val kind = when (m.about) { "work" -> if (m.project.isNotBlank()) "Work, ${m.project}" else "Work"; "friend" -> "Friend"; "life" -> "Your life"; else -> "" }
                        if (kind.isNotBlank()) Text(if (m.why.isNotBlank()) "$kind: ${m.why}" else kind, style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.primary)
                    }
                    HorizontalDivider(modifier = Modifier.padding(start = 20.dp))
                }
                if (!all && hidden > 0) item {
                    TextButton(onClick = { all = true; messages = null }, modifier = Modifier.padding(horizontal = 12.dp)) {
                        Text("$hidden more that did not matter or are not sorted yet")
                    }
                }
                item {
                    TextButton(onClick = { removing = true }, modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                        Text("Remove ${p.name}")
                    }
                }
            }
        }
    }
    if (editing) NamesDialog(p, onDismiss = { editing = false }) { name, names ->
        scope.launch {
            viewModel.hub("PUT", "/api/v1/people/known/${p.id}", JSONObject().put("name", name).put("names", JSONArray(names)))
            editing = false
            onChanged()
        }
    }
    if (removing) AlertDialog(
        onDismissRequest = { removing = false },
        title = { Text("Remove ${p.name}?") },
        text = { Text("Their accounts go back under New on your apps. Their messages stay.") },
        confirmButton = { TextButton(onClick = {
            scope.launch { viewModel.hub("DELETE", "/api/v1/people/known/${p.id}"); removing = false; onBack(); onChanged() }
        }) { Text("Remove") } },
        dismissButton = { TextButton(onClick = { removing = false }) { Text("Cancel") } }
    )
}

/** The name he uses for them and the other names they go by, one a line. */
@Composable
private fun NamesDialog(p: KnownPerson, onDismiss: () -> Unit, onSave: (String, List<String>) -> Unit) {
    var name by remember { mutableStateOf(p.name) }
    var others by remember { mutableStateOf(p.names.joinToString("\n")) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Names") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(value = name, onValueChange = { name = it.take(80) }, singleLine = true, label = { Text("Name you use") },
                    modifier = Modifier.fillMaxWidth())
                OutlinedTextField(value = others, onValueChange = { others = it.take(800) }, label = { Text("Also called, one a line") },
                    modifier = Modifier.fillMaxWidth())
            }
        },
        confirmButton = { TextButton(enabled = name.isNotBlank(), onClick = {
            onSave(name.trim(), others.lines().map { it.trim() }.filter { it.isNotBlank() })
        }) { Text("Save") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } }
    )
}
