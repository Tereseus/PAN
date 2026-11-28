package dev.pan.app.ui.memory

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import dev.pan.app.ui.settings.rememberDeveloperMode
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/*
 * Memory > Data Dividend (tasks 1093 and 1095; the run, review, send and ledger Nov 28). The hub
 * does the work (service/src/dividend.js, routes/dividend.js); this shows each buyer question with
 * the buyer, the pay, what of his data it reads, the draft answer and the exact JSON that would
 * leave, and his two yeses: may it run on the hub, may the answer leave. Nothing moves without a yes.
 * The totals are numbers only: owed, not paid. No money moves anywhere.
 */

private data class DividendAsk(
    val id: Long, val buyer: String, val question: String, val step: String, val test: Boolean,
    val pay: Double, val currency: String, val expiresAt: Long, val runSummary: String, val runError: String,
    val lines: List<Pair<String, String>>, val linesRead: Boolean, val answer: String, val answerJson: String,
    val hisShare: Double, val projectShare: Double, val sendError: String,
)

private data class DividendTotal(val currency: String, val test: Boolean, val answers: Int, val owed: Double, val project: Double)

private fun JSONObject.str(key: String) = if (isNull(key)) "" else optString(key, "")

private fun asks(arr: JSONArray?): List<DividendAsk> = (0 until (arr?.length() ?: 0)).map { i ->
    val o = arr!!.getJSONObject(i)
    val used = o.optJSONArray("data_used")
    DividendAsk(
        id = o.optLong("id"), buyer = o.str("buyer"), question = o.str("question"), step = o.str("step"),
        test = o.optBoolean("test"), pay = o.optDouble("pay", 0.0), currency = o.optString("currency", "USD"),
        expiresAt = o.optLong("expires_at", 0L), runSummary = o.str("run_summary"), runError = o.str("run_error"),
        lines = (0 until (used?.length() ?: 0)).map { j -> used!!.getJSONObject(j).let { it.str("when") to it.str("text") } },
        linesRead = o.optString("data_used_is") == "read", answer = o.str("answer"), answerJson = o.str("answer_json"),
        hisShare = o.optDouble("his_share", 0.0), projectShare = o.optDouble("project_share", 0.0), sendError = o.str("send_error"),
    )
}

private fun totals(arr: JSONArray?): List<DividendTotal> = (0 until (arr?.length() ?: 0)).map { i ->
    val o = arr!!.getJSONObject(i)
    DividendTotal(o.optString("currency", "USD"), o.optBoolean("test"), o.optInt("answers"),
        o.optDouble("owed_to_you", 0.0), o.optDouble("to_project", 0.0))
}

private fun money(v: Double, currency: String): String {
    val n = String.format(Locale.US, if (v != 0.0 && v < 0.01) "%.4f" else "%.2f", v)
    return if (currency == "USD") "$$n" else "$n $currency"
}

private val ENDS = DateTimeFormatter.ofPattern("MMM d, h:mm a")
private fun endsText(ms: Long) = if (ms <= 0) "" else Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault()).format(ENDS)

private fun stepLine(a: DividendAsk, endpointSet: Boolean) = when (a.step) {
    "waiting_run" -> "Waiting for your first yes: may it run on your hub?"
    "running" -> "Running on your hub, with your hub's own model"
    "waiting_send" -> "Waiting for your second yes: may this answer leave?"
    "ready_to_send" -> if (endpointSet) "Ready to send. The buyer could not be reached yet; nothing has left."
                       else "Ready to send. No buyer address is set, so nothing has left."
    "sent" -> "Sent. You are owed ${money(a.hisShare, a.currency)}. Not paid yet."
    "test_kept" -> "Test: you said yes and it stayed on your hub. Nothing left."
    "declined" -> "You said no. Nothing left."
    "expired" -> "The offer ended. Nothing left."
    "nothing_found" -> "Nothing in your memory answers this. Nothing left."
    else -> a.step
}

private fun runErrorLine(e: String) = when {
    e.isBlank() -> ""
    e == "no_local_model" -> "Your hub has no local model for this, so it did not run."
    e == "interrupted" -> "Your hub stopped while it ran. Say yes again to run it."
    e == "empty_answer" -> "The model gave no answer. You can run it again."
    else -> "It could not run on your hub (${e.removePrefix("run_failed: ")})."
}

@Composable
private fun DividendNote(text: String) {
    Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
}

@Composable
internal fun DividendPart(viewModel: MemoryViewModel) {
    val developer by rememberDeveloperMode()
    val scope = rememberCoroutineScope()
    var on by remember { mutableStateOf<Boolean?>(null) }
    var failed by remember { mutableStateOf(false) }
    var endpointSet by remember { mutableStateOf(false) }
    var list by remember { mutableStateOf<List<DividendAsk>>(emptyList()) }
    var sums by remember { mutableStateOf<List<DividendTotal>>(emptyList()) }
    var message by remember { mutableStateOf<String?>(null) }
    var waitingOn by remember { mutableStateOf<Long?>(null) }
    var editing by remember { mutableStateOf<DividendAsk?>(null) }
    var adding by remember { mutableStateOf(false) }
    var reload by remember { mutableIntStateOf(0) }

    suspend fun load() {
        val r = viewModel.hub("GET", "/api/v1/dividend")
        if (r == null || r.first != 200) { failed = true; return }
        failed = false
        on = r.second.optBoolean("on", false)
        endpointSet = r.second.optBoolean("endpoint_set", false)
        list = asks(r.second.optJSONArray("questions"))
        sums = totals(r.second.optJSONArray("totals"))
    }
    LaunchedEffect(reload) { load() }
    // While one runs on the hub (a minute or so on its own model), look again every 5 s.
    LaunchedEffect(list) { if (list.any { it.step == "running" }) { delay(5_000); load() } }

    fun act(a: DividendAsk, method: String, path: String, body: JSONObject?) {
        scope.launch {
            waitingOn = a.id
            val r = viewModel.hub(method, "/api/v1/dividend/questions/${a.id}$path", body)
            waitingOn = null
            message = when {
                r == null -> "Can't reach your hub."
                r.first != 200 -> r.second.optString("error").ifBlank { "Your hub said no (${r.first})." }
                else -> r.second.optString("note").ifBlank { null }
            }
            load()
        }
    }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        val state = on
        if (state == null) {
            if (failed) {
                DividendNote("Can't reach your hub. Your questions and totals show here when it answers.")
                OutlinedButton(onClick = { reload++ }, modifier = Modifier.padding(horizontal = 20.dp)) { Text("Try again") }
            } else LinearProgressIndicator(Modifier.fillMaxWidth().padding(horizontal = 20.dp))
        } else {
        if (failed) DividendNote("Can't reach your hub right now. This is what it said last.")
        if (!state) DividendNote("Data Dividend is off, so nothing is shared and no buyer can ask. You can turn it on in Settings, Privacy.")

        // The totals: numbers only. Nothing is paid and no money moves.
        val real = sums.filter { !it.test }
        ElevatedCard(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)) {
            Column(Modifier.padding(16.dp)) {
                Text("What you are owed", style = MaterialTheme.typography.titleMedium)
                if (real.isEmpty()) Text("No answer has been sent, so nothing is owed yet.", style = MaterialTheme.typography.bodyMedium)
                real.forEach { t ->
                    Text("You: ${money(t.owed, t.currency)}. The ΠAN Foundation: ${money(t.project, t.currency)}. " +
                        "From ${t.answers} ${if (t.answers == 1) "answer" else "answers"}.", style = MaterialTheme.typography.bodyMedium)
                }
                Text("Owed, not paid: no money has moved. You get 99 of every 100 a buyer pays; 1 goes to the ΠAN Foundation.",
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (developer) sums.filter { it.test }.forEach { t ->
                    Text("Test answers, not owed: ${t.answers} (${money(t.owed, t.currency)} if they were real).",
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }

        message?.let { m ->
            Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                Text(m, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.primary, modifier = Modifier.weight(1f))
                TextButton(onClick = { message = null }) { Text("OK") }
            }
        }

        if (state && list.isEmpty()) DividendNote("No buyer has asked anything yet. A question shows here first, and nothing runs until you say yes.")
        list.forEach { a ->
            AskCard(a, endpointSet, busy = waitingOn == a.id,
                onRun = { act(a, "POST", "/run", JSONObject().put("yes", true)) },
                onSend = { act(a, "POST", "/send", JSONObject().put("yes", true)) },
                onNo = { act(a, "POST", "/no", null) },
                onEdit = { editing = a })
        }
        DividendNote("A buyer's question shows here with what of your data it would read. On your first yes it runs on your hub, with your hub's own model; your data does not leave. You then see the answer and exactly what would leave, and only your second yes lets it go, after ΠAN takes out anything that could point to you.")
        if (developer) {
            OutlinedButton(onClick = { adding = true }, modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) { Text("Add a test question") }
        }
        }
    }

    editing?.let { a ->
        var text by remember(a.id) { mutableStateOf(a.answer) }
        AlertDialog(
            onDismissRequest = { editing = null },
            title = { Text("Edit the answer") },
            text = {
                Column {
                    Text("Only this text would leave, after your yes.", style = MaterialTheme.typography.bodySmall)
                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(value = text, onValueChange = { text = it.take(800) }, modifier = Modifier.fillMaxWidth(), minLines = 3)
                }
            },
            confirmButton = {
                TextButton(enabled = text.isNotBlank(), onClick = {
                    editing = null
                    act(a, "PUT", "/answer", JSONObject().put("answer", text.trim()))
                }) { Text("Save") }
            },
            dismissButton = { TextButton(onClick = { editing = null }) { Text("Cancel") } },
        )
    }

    if (adding) AddTestQuestion(
        onDismiss = { adding = false },
        onAdd = { body ->
            adding = false
            scope.launch {
                val r = viewModel.hub("POST", "/api/v1/dividend/questions", body)
                message = when {
                    r == null -> "Can't reach your hub."
                    r.first != 200 -> r.second.optString("error").ifBlank { "Your hub said no (${r.first})." }
                    else -> "Test question added. It would read ${r.second.optInt("lines")} of your lines."
                }
                load()
            }
        },
    )
}

@Composable
private fun AskCard(a: DividendAsk, endpointSet: Boolean, busy: Boolean,
                    onRun: () -> Unit, onSend: () -> Unit, onNo: () -> Unit, onEdit: () -> Unit) {
    var showData by remember(a.id) { mutableStateOf(false) }
    ElevatedCard(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)) {
        Column(Modifier.padding(16.dp)) {
            Text(a.question, style = MaterialTheme.typography.titleMedium)
            Text("${a.buyer}. Pays ${money(a.pay, a.currency)} an answer: ${money(a.hisShare, a.currency)} to you, " +
                "${money(a.projectShare, a.currency)} to the ΠAN Foundation.", style = MaterialTheme.typography.bodySmall)
            if (a.expiresAt > 0) Text("Offer ends ${endsText(a.expiresAt)}", style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.height(6.dp))
            Text(stepLine(a, endpointSet), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)

            TextButton(onClick = { showData = !showData }, contentPadding = PaddingValues(0.dp)) {
                Text((if (a.linesRead) "What of your data it used" else "What of your data it would read") +
                    " (${a.lines.size} ${if (a.lines.size == 1) "line" else "lines"})")
            }
            if (showData) {
                if (a.runSummary.isNotBlank()) Text(a.runSummary, style = MaterialTheme.typography.bodySmall)
                a.lines.forEach { (w, t) ->
                    Text("$w  $t", style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 4.dp))
                }
            }

            if (a.answer.isNotBlank() && a.step in setOf("waiting_send", "ready_to_send", "sent", "test_kept")) {
                Spacer(Modifier.height(8.dp))
                Text("The answer", style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
                Text(a.answer, style = MaterialTheme.typography.bodyMedium)
                Spacer(Modifier.height(6.dp))
                Text(if (a.step == "sent") "Exactly what left:" else "Exactly what would leave:", style = MaterialTheme.typography.bodySmall)
                Text(a.answerJson, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
            }
            val err = runErrorLine(a.runError)
            if (err.isNotBlank() && a.step == "waiting_run") Text(err, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            if (a.sendError.isNotBlank() && a.step == "ready_to_send") Text("Last try: ${a.sendError}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)

            Spacer(Modifier.height(8.dp))
            when (a.step) {
                "waiting_run" -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = onRun, enabled = !busy) { Text("Yes, run it on my hub") }
                    OutlinedButton(onClick = onNo, enabled = !busy) { Text("No") }
                }
                "running" -> LinearProgressIndicator(Modifier.fillMaxWidth())
                "waiting_send" -> Column {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(onClick = onSend, enabled = !busy) { Text("Yes, send it") }
                        OutlinedButton(onClick = onNo, enabled = !busy) { Text("No") }
                    }
                    TextButton(onClick = onEdit, enabled = !busy, contentPadding = PaddingValues(0.dp)) { Text("Edit the answer") }
                }
                "ready_to_send" -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (endpointSet) Button(onClick = onSend, enabled = !busy) { Text("Send now") }
                    OutlinedButton(onClick = onNo, enabled = !busy) { Text("No, don't send it") }
                }
                "nothing_found" -> OutlinedButton(onClick = onNo, enabled = !busy) { Text("Remove") }
                else -> {}
            }
        }
    }
}

/** Developer options only: a made-up question, marked test. It runs on his memory but never leaves. */
@Composable
private fun AddTestQuestion(onDismiss: () -> Unit, onAdd: (JSONObject) -> Unit) {
    var question by remember { mutableStateOf("What does this person want in their next car?") }
    var words by remember { mutableStateOf("car, cars") }
    var buyer by remember { mutableStateOf("A made up carmaker") }
    var pay by remember { mutableStateOf("0.25") }
    val reads = words.split(',').map { it.trim() }.filter { it.isNotEmpty() }
    val payN = pay.toDoubleOrNull()
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Add a test question") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text("A made up buyer and question, marked test. It reads your real memory on your hub when you say yes, and its answer never leaves, even after your second yes.",
                    style = MaterialTheme.typography.bodySmall)
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(value = question, onValueChange = { question = it.take(500) }, label = { Text("Question") }, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(value = words, onValueChange = { words = it.take(200) }, label = { Text("It may read lines about (comma between)") }, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(value = buyer, onValueChange = { buyer = it.take(60) }, label = { Text("Buyer") }, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(value = pay, onValueChange = { pay = it.take(10) }, label = { Text("Pays per answer (USD)") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal), modifier = Modifier.fillMaxWidth())
            }
        },
        confirmButton = {
            TextButton(enabled = question.trim().length >= 10 && reads.isNotEmpty() && payN != null && payN > 0, onClick = {
                onAdd(JSONObject().put("question", question.trim()).put("reads", JSONArray(reads))
                    .put("buyer", buyer.trim()).put("pay", payN ?: 0.0).put("days", 90))
            }) { Text("Add") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}
