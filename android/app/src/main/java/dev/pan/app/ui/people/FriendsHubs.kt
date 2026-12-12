package dev.pan.app.ui.people

import android.content.Intent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * Friends' ΠANs (board 1398, docs/PEOPLE-PLAN.md rule 5, the owner 2026-12-12). Owner only.
 *
 * Two people's hubs leave each other letters through a mail slot: a friend's hub reaches only
 * the letter box on this hub, never ΠAN. A friend is added with a one time link (Share), opened
 * on the other ΠAN (Add a friend's link). Both screens then show the same 6 digits; nothing is
 * sent until the owner says they match. Everything here calls the hub's /api/v1/link/friends
 * routes (service/src/routes/link.js, friends.js).
 */
data class FriendHub(val id: String, val name: String, val digits: String, val confirmed: Boolean, val canWrite: Boolean)
data class FriendLetter(val from: String, val text: String, val at: String)
/** A friend's ΠAN asking whether this computer can run a job for them (board 1396). Words only. */
data class FriendOffer(val friend: String, val offerId: String, val from: String, val what: String, val minutes: Int,
                       val gpu: Boolean, val expired: Boolean, val answer: Boolean?)

private fun offersOf(j: JSONObject?): List<FriendOffer> {
    val a = j?.optJSONArray("in") ?: return emptyList()
    return (0 until a.length()).mapNotNull { i ->
        val o = a.optJSONObject(i) ?: return@mapNotNull null
        val ans = o.optJSONObject("answer")
        FriendOffer(o.optString("friend"), o.optString("offer_id"), o.optString("friend_name").ifBlank { "A friend" },
            o.optString("what"), o.optInt("minutes"), o.optBoolean("gpu"), o.optBoolean("expired"),
            if (ans == null) null else ans.optBoolean("yes"))
    }
}

private fun friendsOf(j: JSONObject?): List<FriendHub> {
    val a = j?.optJSONArray("friends") ?: return emptyList()
    return (0 until a.length()).mapNotNull { i ->
        val o = a.optJSONObject(i) ?: return@mapNotNull null
        FriendHub(o.optString("id"), o.optString("name").ifBlank { "A friend" }, o.optString("digits"),
            o.optBoolean("confirmed"), o.optBoolean("can_write_to_me"))
    }
}

private fun lettersOf(j: JSONObject?): List<FriendLetter> {
    val a = j?.optJSONArray("letters") ?: return emptyList()
    return (0 until a.length()).mapNotNull { i ->
        val o = a.optJSONObject(i) ?: return@mapNotNull null
        FriendLetter(o.optString("from_name").ifBlank { "A friend" }, o.optString("text"), o.optString("received_at"))
    }
}

private fun errorOf(r: Pair<Int, JSONObject>?, otherwise: String) =
    r?.second?.optString("error")?.takeIf { it.isNotBlank() } ?: otherwise

@Composable
fun FriendsPart(viewModel: PeopleViewModel) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var friends by remember { mutableStateOf<List<FriendHub>>(emptyList()) }
    var letters by remember { mutableStateOf<List<FriendLetter>>(emptyList()) }
    var offers by remember { mutableStateOf<List<FriendOffer>>(emptyList()) }
    var paused by remember { mutableStateOf(0) }
    var link by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var comparing by remember { mutableStateOf<FriendHub?>(null) }
    var writing by remember { mutableStateOf<FriendHub?>(null) }
    var ending by remember { mutableStateOf<FriendHub?>(null) }
    var showing by remember { mutableStateOf("") }   // a friend link shown as a QR, in person

    suspend fun load() {
        val r = viewModel.hub("GET", "/api/v1/link/friends")
        if (r?.first == 200) {
            friends = friendsOf(r.second)
            paused = r.second.optJSONArray("paused")?.length() ?: 0
        }
        val l = viewModel.hub("GET", "/api/v1/link/friends/letters")
        if (l?.first == 200) letters = lettersOf(l.second)
        val o = viewModel.hub("GET", "/api/v1/link/friends/offers")
        if (o?.first == 200) offers = offersOf(o.second)
    }
    suspend fun accept(text: String) {
        busy = true
        // Only the link itself, from whatever message it came in.
        val only = Regex("https://thepanproject\\.com/add#[A-Za-z0-9_-]+").find(text)?.value ?: text.trim()
        val r = viewModel.hub("POST", "/api/v1/link/friends/accept", JSONObject().put("link", only))
        busy = false
        if (r?.first == 200) {
            link = ""
            comparing = FriendHub(r.second.optString("id"), r.second.optString("name").ifBlank { "your friend" },
                r.second.optString("digits"), confirmed = false, canWrite = false)
            load()
        } else viewModel.say(errorOf(r, "That link did not work. It works once, for a day."))
    }
    // In person: their code read with this phone's camera (ScanPairActivity, extra "friend").
    val scan = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult()) { result ->
        val code = result.data?.getStringExtra("code").orEmpty()
        if (code.isNotBlank()) scope.launch { accept(code) }
    }
    // The friend's side pairs back within a minute or so: look again while this is on screen.
    LaunchedEffect(Unit) { while (true) { load(); delay(10_000) } }

    LazyColumn(modifier = Modifier.fillMaxSize()) {
        item {
            Text("Friends with their own ΠAN can leave you letters. Their ΠAN reaches only your letter box, never your memory, your computers or your settings, and you can end a friendship at any time.",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
        }
        item {
            Row(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(enabled = !busy, onClick = {
                    scope.launch {
                        busy = true
                        val r = viewModel.hub("POST", "/api/v1/link/friends/invite")
                        busy = false
                        val shared = r?.takeIf { it.first == 200 }?.second?.optString("link").orEmpty()
                        if (shared.isBlank()) { viewModel.say(errorOf(r, "ΠAN could not make a link right now.")); return@launch }
                        val send = Intent(Intent.ACTION_SEND).apply {
                            type = "text/plain"
                            putExtra(Intent.EXTRA_TEXT, "Add me on ΠAN. Open this in your ΠAN app (it works once, for a day): $shared")
                        }
                        context.startActivity(Intent.createChooser(send, "Share a friend link"))
                    }
                }) { Text("Share a friend link") }
                OutlinedButton(enabled = !busy, onClick = {
                    scope.launch {
                        busy = true
                        val r = viewModel.hub("POST", "/api/v1/link/friends/invite")
                        busy = false
                        val shared = r?.takeIf { it.first == 200 }?.second?.optString("link").orEmpty()
                        if (shared.isBlank()) viewModel.say(errorOf(r, "ΠAN could not make a link right now.")) else showing = shared
                    }
                }) { Text("Show a code") }
            }
        }
        item {
            Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                OutlinedTextField(value = link, onValueChange = { link = it }, singleLine = true,
                    label = { Text("A friend's link") }, modifier = Modifier.fillMaxWidth())
                Row(modifier = Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(enabled = !busy && link.contains("thepanproject.com/add#"), onClick = { scope.launch { accept(link) } }) { Text("Add") }
                    OutlinedButton(enabled = !busy, onClick = {
                        scan.launch(Intent(context, dev.pan.app.vpn.ScanPairActivity::class.java).putExtra("friend", true))
                    }) { Text("Scan their code") }
                }
            }
        }
        if (paused > 0) item {
            Text("$paused friend${if (paused == 1) " was" else "s were"} paused for a day for sending too many letters.",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp))
        }
        if (friends.isEmpty()) item {
            Text("No friends yet.", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 12.dp))
        }
        items(friends, key = { it.id }) { f ->
            var menu by remember { mutableStateOf(false) }
            Row(modifier = Modifier.fillMaxWidth().padding(start = 20.dp, end = 4.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(f.name, style = MaterialTheme.typography.bodyLarge)
                    Text(when {
                        !f.confirmed -> "Compare the 6 digits before anything is sent"
                        !f.canWrite -> "Waiting for their ΠAN to finish"
                        else -> "Letters both ways"
                    }, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (!f.confirmed) TextButton(onClick = { comparing = f }) { Text("Compare") }
                Box {
                    IconButton(onClick = { menu = true }) { Icon(Icons.Default.MoreVert, contentDescription = "More for ${f.name}") }
                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        if (f.confirmed) DropdownMenuItem(text = { Text("Write a letter") }, onClick = { menu = false; writing = f })
                        DropdownMenuItem(text = { Text("End the friendship") }, onClick = { menu = false; ending = f })
                    }
                }
            }
            HorizontalDivider(modifier = Modifier.padding(start = 20.dp))
        }
        if (offers.isNotEmpty()) {
            item {
                Text("Jobs your friends ask for", style = MaterialTheme.typography.titleSmall,
                    modifier = Modifier.padding(start = 20.dp, top = 16.dp, bottom = 4.dp))
            }
            items(offers.take(20)) { o ->
                Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp)) {
                    Text(o.from, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
                    val time = if (o.minutes >= 90) "about ${(o.minutes + 30) / 60} hours" else "about ${o.minutes} minutes"
                    Text("${o.what}. $time${if (o.gpu) ", uses the graphics card" else ""}.", style = MaterialTheme.typography.bodyMedium)
                    when {
                        o.answer == true -> Text("You said yes. Nothing runs until the job runner is ready.", style = MaterialTheme.typography.bodySmall)
                        o.answer == false -> Text("You said no.", style = MaterialTheme.typography.bodySmall)
                        o.expired -> Text("This ask has run out.", style = MaterialTheme.typography.bodySmall)
                        else -> Row {
                            listOf(true to "Yes", false to "No").forEach { (yes, label) ->
                                TextButton(enabled = !busy, onClick = {
                                    scope.launch {
                                        busy = true
                                        val r = viewModel.hub("POST", "/api/v1/link/friends/${o.friend}/offers/${o.offerId}/answer", JSONObject().put("yes", yes))
                                        if (r?.first != 200) viewModel.say(errorOf(r, "Their ΠAN could not be reached. Try again later."))
                                        load(); busy = false
                                    }
                                }) { Text(label) }
                            }
                        }
                    }
                }
            }
        }
        if (letters.isNotEmpty()) {
            item {
                Text("Letters", style = MaterialTheme.typography.titleSmall,
                    modifier = Modifier.padding(start = 20.dp, top = 16.dp, bottom = 4.dp))
            }
            items(letters.take(30)) { l ->
                Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp)) {
                    Text(l.from, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
                    Text(l.text, style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
    }

    if (showing.isNotBlank()) {
        AlertDialog(
            onDismissRequest = { showing = "" },
            title = { Text("Your friend code") },
            text = {
                Column {
                    Text("Your friend opens Friends' ΠANs in their ΠAN app and taps Scan their code. It works once, for a day.")
                    val bmp = remember(showing) { dev.pan.app.ui.settings.qrBitmap(showing, 640) }
                    if (bmp != null) androidx.compose.foundation.Image(bitmap = bmp.asImageBitmap(), contentDescription = "Friend code",
                        modifier = Modifier.padding(top = 12.dp).size(240.dp))
                }
            },
            confirmButton = { TextButton(onClick = { showing = "" }) { Text("Done") } },
        )
    }

    comparing?.let { f ->
        AlertDialog(
            onDismissRequest = { comparing = null },
            title = { Text("Same 6 digits?") },
            text = {
                Column {
                    Text("Ask ${f.name} which digits their ΠAN shows. They should be these:")
                    Text(f.digits, fontSize = 34.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 12.dp))
                    Text("If they differ, someone else's ΠAN may be in the middle. End it and share a new link.",
                        style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 12.dp))
                }
            },
            confirmButton = {
                TextButton(onClick = {
                    comparing = null
                    scope.launch {
                        val r = viewModel.hub("POST", "/api/v1/link/friends/${f.id}/confirm")
                        if (r?.first == 200) viewModel.say("${f.name} added.") else viewModel.say(errorOf(r, "ΠAN could not save that."))
                        load()
                    }
                }) { Text("They match") }
            },
            dismissButton = {
                TextButton(onClick = { comparing = null; ending = f }) { Text("They differ") }
            },
        )
    }

    writing?.let { f ->
        var text by remember(f.id) { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { writing = null },
            title = { Text("A letter to ${f.name}") },
            text = { OutlinedTextField(value = text, onValueChange = { text = it.take(4000) }, minLines = 3, modifier = Modifier.fillMaxWidth()) },
            confirmButton = {
                TextButton(enabled = text.isNotBlank(), onClick = {
                    writing = null
                    scope.launch {
                        val r = viewModel.hub("POST", "/api/v1/link/friends/${f.id}/letter", JSONObject().put("text", text.trim()))
                        viewModel.say(if (r?.first == 200) "Sent to ${f.name}." else errorOf(r, "It did not reach ${f.name}'s ΠAN."))
                    }
                }) { Text("Send") }
            },
            dismissButton = { TextButton(onClick = { writing = null }) { Text("Cancel") } },
        )
    }

    ending?.let { f ->
        AlertDialog(
            onDismissRequest = { ending = null },
            title = { Text("End the friendship with ${f.name}?") },
            text = { Text("Their ΠAN can no longer leave you letters, and yours can no longer reach theirs. To be friends again, one of you shares a new link.") },
            confirmButton = {
                TextButton(onClick = {
                    ending = null
                    scope.launch {
                        val r = viewModel.hub("DELETE", "/api/v1/link/friends/${f.id}")
                        viewModel.say(if (r?.first == 200) "Ended." else errorOf(r, "ΠAN could not end it right now."))
                        load()
                    }
                }) { Text("End it") }
            },
            dismissButton = { TextButton(onClick = { ending = null }) { Text("Cancel") } },
        )
    }
}
