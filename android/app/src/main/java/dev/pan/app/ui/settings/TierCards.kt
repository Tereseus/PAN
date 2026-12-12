package dev.pan.app.ui.settings

import android.content.Context
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

/*
 * How ΠAN works (task 1131, the owner Nov 28): three cards for the three steps a question climbs,
 * the smart model on top, then the hub, then the phone. Front: what the step does, how often it is
 * right (the bench of what runs there now) and how fast for him (his own average from his real turns, else our test, said as such).
 * Tap to turn it over. Back: one line per part, each saying what it does, with one arrow; a line
 * opens to show what runs there and what else can, each with its ΠAN bench score, and a tap changes
 * it. Every model is picked on these cards (the owner, Dec 6: the search box, the developer list and
 * the voice picker beside them were the same things again, mixed up): the smart model's back holds
 * the model search (ModelPicker.kt), the hub's back its jobs (Talks, Answers, Hearing, Pictures,
 * Services, Voice ID, Memory search) and a search for models to download, the phone's back its
 * hearing, voice and interpreting. A job running on another of his computers says so on its line
 * (GET /api/v1/compute). The hub reads the hub's lines live (GET /api/v1/setup/models/tiers,
 * service/src/tiers.js). Owner's devices only.
 * The design is docs/setup-mockups/tiers.js (ladder layout).
 */

private val PHONE_C = Color(0xFF6FA8DC)
private val HUB_C = Color(0xFF6FCF97)
private val SMART_C = Color(0xFFE8A95B)

/** One option on a line: its name, its bench line, whether it runs now. id set = it can be picked. */
private data class TierOpt(val name: String, val meta: String, val on: Boolean, val id: String? = null, val signIn: Boolean = false)
/**
 * One line on a card's back, or a group of lines (Services). about: what the job is, in plain words.
 * key: what a pick changes (a hub setting, or "phone_voice").
 */
private data class TierLine(val label: String, val now: String, val opts: List<TierOpt> = emptyList(), val group: List<TierLine> = emptyList(),
    val about: String = "", val key: String? = null)
private data class TierInfo(
    val key: String, val name: String, val color: Color, val score: String, val scoreNote: String, val line: String, val backLine: String,
    val speed: String, val speedNote: String, val lines: List<TierLine>,
)

/** "3.1 s" from milliseconds. */
private fun secs(ms: Long) = "%.1f s".format(ms / 1000.0)

/** The phone's own lines: read here, the phone knows them. Numbers only where ΠAN measured them. */
private fun phoneLines(ctx: Context): List<TierLine> {
    val voice = ctx.getSharedPreferences("pan_tts_prefs", Context.MODE_PRIVATE).getString("voice_quality", "android") ?: "android"
    val voiceName = when (voice) { "supertonic" -> "Supertonic Fast"; "supertonic3" -> "Supertonic 3"; else -> "Android voice" }
    return listOf(
        TierLine("Hearing", "Zipformer", listOf(TierOpt("Zipformer", "Sherpa speech, hears you with no hub", true)),
            about = "Writes down what you say as you say it, so ΠAN knows the moment you stop."),
        TierLine("Voice", voiceName, PHONE_VOICES.map { (id, name, meta) -> TierOpt(name, meta, id == voice, id = id) },
            about = "ΠAN's voice, made on this phone. Tap one to change it; a new one downloads first.", key = "phone_voice"),
        TierLine("Interpreting", "QuickMT", listOf(TierOpt("QuickMT", "no hub, no cloud · about 0.16 s a line", true)),
            about = "Turns what someone says into your language, live, on the phone."),
    )
}

/** The phone's voices: id (the voice_quality setting), name, what it is. */
private val PHONE_VOICES = listOf(
    Triple("android", "Android voice", "the phone's own, nothing to download"),
    Triple("supertonic", "Supertonic Fast", "81 MB download"),
    Triple("supertonic3", "Supertonic 3", "clearer · 129 MB download"),
)

/** One hub line; where: the computer a job runs on when it is not the hub (by the line's label). */
private fun hubLine(o: JSONObject, where: Map<String, String> = emptyMap()): TierLine {
    val group = o.optJSONArray("group")
    val about = o.optString("about")
    if (group != null) {
        val g = (0 until group.length()).map { hubLine(group.getJSONObject(it), where) }
        return TierLine(o.optString("label"), "${g.size} running", group = g, about = about)
    }
    val name = o.optString("name")
    val model = o.optString("model")
    val label = o.optString("label")
    val now = where[label]?.let { "$name on $it" } ?: name
    val choices = o.optJSONArray("choices")
    val key = o.optString("key").takeIf { it.isNotBlank() && choices != null }
    val opts = if (choices == null || choices.length() == 0) listOf(TierOpt(name, o.optString("bench"), true))
        else (0 until choices.length()).map { choices.getJSONObject(it) }.map { c ->
            TierOpt(c.optString("name"), c.optString("bench"), c.optString("id") == model, id = c.optString("id"))
        }
    return TierLine(label, now, opts, about = about, key = key)
}

/** "86% right" or "20 of 20 right" in a bench line, as a percent, or null. */
private fun benchPercent(bench: String?): Int? {
    val b = bench ?: return null
    Regex("""(\d+)%""").find(b)?.let { return it.groupValues[1].toInt() }
    return Regex("""(\d+) of (\d+)""").find(b)?.let { m -> val n = m.groupValues[2].toInt(); if (n > 0) m.groupValues[1].toInt() * 100 / n else null }
}

/** "about 6.5 s" in our bench line for a smart model, as milliseconds, or null. */
private fun benchSeconds(bench: String): Long? =
    Regex("""about ([\d.]+) s""").find(bench)?.groupValues?.get(1)?.toDoubleOrNull()?.let { (it * 1000).toLong() }

@Composable
internal fun TierCards(viewModel: SettingsViewModel, snackbar: SnackbarHostState) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    // Drawn at once from the last copy (SettingsCache), then refreshed: the cards used to draw nothing
    // until two hub calls in a row had answered, and the page jumped when they came in (Dec 1).
    var tiers by remember { mutableStateOf<JSONObject?>(SettingsCache.get(ctx, "tiers")) }
    var choices by remember { mutableStateOf<JSONObject?>(SettingsCache.get(ctx, "choices")) }
    var hubTest by remember { mutableStateOf<JSONObject?>(null) }
    var smartTest by remember { mutableStateOf<JSONObject?>(null) }
    var phoneTest by remember { mutableStateOf(dev.pan.app.service.PhoneSpeed.lastTest(ctx)) }
    var phoneTesting by remember { mutableStateOf(false) }
    // A hub model change waits here for a yes: (line, option).
    var asked by remember { mutableStateOf<Pair<TierLine, TierOpt>?>(null) }
    // Talks and Answers are tried first on the hub's own turn path (board 1132, POST /tiers/try).
    var trying by remember { mutableStateOf<JSONObject?>(null) }
    var voiceNow by remember { mutableStateOf(0) }
    // Jobs running on another of his computers, by the hub line's label: "Answers" -> "Mint".
    var where by remember { mutableStateOf<Map<String, String>>(emptyMap()) }

    suspend fun load() {
        if (!viewModel.ownersDevice()) return
        kotlinx.coroutines.coroutineScope {
            // Both questions at once, not one after the other.
            val t = async { viewModel.hub("GET", "/api/v1/setup/models/tiers") }
            val c = async { viewModel.hub("GET", "/api/v1/setup/smart-model/choices") }
            t.await()?.takeIf { it.first == 200 }?.let {
                tiers = it.second
                hubTest = it.second.optJSONObject("test")
                SettingsCache.put(ctx, "tiers", it.second)
            }
            c.await()?.takeIf { it.first == 200 }?.let {
                choices = it.second
                smartTest = it.second.optJSONObject("test")?.takeIf { t -> !t.optBoolean("finished", true) }
                SettingsCache.put(ctx, "choices", it.second)
            }
        }
        viewModel.hub("GET", "/api/v1/compute")?.takeIf { it.first == 200 }?.second?.optJSONArray("machines")?.let { a ->
            val m = mutableMapOf<String, String>()
            for (i in 0 until a.length()) {
                val x = a.getJSONObject(i)
                if (x.optBoolean("hub")) continue
                val runs = x.optJSONArray("runs") ?: continue
                for (j in 0 until runs.length()) when (runs.getJSONObject(j).optString("what")) {
                    "Answer model" -> m["Answers"] = x.optString("name")
                    "Voice reader" -> m["Talks"] = x.optString("name")
                }
            }
            where = m
        }
    }

    // A pick on a card's line: a hub model asks first (it changes every device); the phone's voice
    // is this phone's own, downloaded first when it is not here yet.
    fun onPick(line: TierLine, o: TierOpt) {
        val id = o.id ?: return
        if (o.on) return
        if (line.key == "phone_voice") {
            fun save() = ctx.getSharedPreferences("pan_tts_prefs", Context.MODE_PRIVATE).edit()
                .putString("voice_quality", id).putBoolean("voice_picked", true).apply()
            if (id == "android") { save(); voiceNow++; scope.launch { snackbar.showSnackbar("ΠAN speaks with the Android voice from the next line.") }; return }
            scope.launch {
                snackbar.showSnackbar("Downloading ${o.name}…")
                val piper = dev.pan.app.tts.PiperTtsEngine(ctx)
                val ok = piper.isFullyReady(id) || piper.downloadVoice(id)
                if (ok) { save(); voiceNow++ }
                snackbar.showSnackbar(if (ok) "${o.name} is ready. ΠAN speaks with it from the next line." else "${o.name} did not download. Try again on Wi-Fi.")
            }
            return
        }
        if (line.key != null) { trying = null; asked = line to o }
    }
    // A Talks or Answers pick: the hub runs the same made-up lines on what runs now and on the pick
    // first, and the ask shows both (board 1132, the owner Nov 28: "picking one runs the bench first").
    LaunchedEffect(asked) {
        val (line, o) = asked ?: return@LaunchedEffect
        if (line.key !in TRY_KEYS || o.id == null) return@LaunchedEffect
        val r = viewModel.hub("POST", "/api/v1/setup/models/tiers/try", JSONObject().put("key", line.key).put("model", o.id))
        trying = r?.second?.optJSONObject("trial")?.takeIf { r.first == 200 }
            ?: JSONObject().put("error", if (r?.first == 409) "Another test is running on your hub. Try again in a few minutes." else "Your hub could not try it right now.")
        while (asked != null && trying?.optBoolean("running") == true) {
            delay(5_000)
            viewModel.hub("GET", "/api/v1/setup/models/tiers/try")?.takeIf { it.first == 200 }?.second?.optJSONObject("trial")?.let { trying = it }
        }
    }
    LaunchedEffect(Unit) { load() }
    // While the hub's test runs, read how far it is every 5 s.
    LaunchedEffect(hubTest?.optBoolean("running")) {
        while (hubTest?.optBoolean("running") == true) {
            delay(5_000)
            viewModel.hub("GET", "/api/v1/setup/models/tiers/test")?.takeIf { it.first == 200 }?.let { hubTest = it.second.optJSONObject("test") }
        }
    }
    // The smart model's test (smart-model-test.js) takes minutes: every 10 s, then read the choices again.
    LaunchedEffect(smartTest?.optString("id")) {
        while (smartTest != null) {
            delay(10_000)
            val r = viewModel.hub("GET", "/api/v1/setup/smart-model/test") ?: continue
            if (r.first != 200) continue
            val t = r.second.optJSONObject("test")
            if (t == null || t.optBoolean("finished", true)) { smartTest = null; load() } else smartTest = t
        }
    }

    val t = tiers ?: return
    val speeds = t.optJSONObject("speeds")
    fun speedOf(key: String) = speeds?.optJSONObject(key)

    // The smart model: what this hub can use, the pick, and the ones it has no sign in for.
    val ch = choices
    val arr = ch?.optJSONArray("choices")
    val current = ch?.optString("current").orEmpty()
    val smartOpts = mutableListOf<TierOpt>()
    if (arr != null) for (i in 0 until arr.length()) {
        val o = arr.getJSONObject(i)
        val meta = listOf(o.optString("note"), o.optString("bench"), o.optString("own")).filter { it.isNotBlank() }.joinToString(" · ")
        smartOpts += TierOpt(o.optString("name"), meta, o.optString("id") == current, id = o.optString("id"))
    }
    // What could still be added is in the model picker above (ModelPicker.kt, Dec 6): its "Add" lines
    // here could not be tapped, and "A big model at home" led nowhere.
    val pickedName = smartOpts.firstOrNull { it.on }?.name ?: "none"
    val smartSpeed = speedOf("smart")
    val pickedChoice = arr?.let { a -> (0 until a.length()).map { a.getJSONObject(it) }.firstOrNull { it.optString("id") == current } }
    val ourSmart = pickedChoice?.optString("bench")?.let(::benchSeconds)
    // His own test of the picked smart model on this hub (smart-model-test.js ownLine) beats ours.
    val ownSmart = pickedChoice?.optString("own")?.let(::benchSeconds)
    // The phone: his own turns the phone answered by itself, else the last Test of its voice.
    val phoneAvg = dev.pan.app.service.PhoneSpeed.average(ctx)

    val hubRows = t.optJSONObject("hub")?.optJSONArray("rows")
    val hubLines = if (hubRows == null) emptyList() else (0 until hubRows.length()).map { hubLine(hubRows.getJSONObject(it), where) }

    // How often each step is right, from the bench of what runs there now, so a better model shows
    // a better number (the owner, Nov 29: rising bars read like phone signal). The phone answers
    // only fixed jobs by itself, so it says which.
    val ownPct = benchPercent(pickedChoice?.optString("own"))
    val ourPct = benchPercent(pickedChoice?.optString("bench"))
    val hubPct = hubRows?.let { r -> (0 until r.length()).map { r.getJSONObject(it) }.firstOrNull { it.optString("label") == "Answers" } }
        ?.optString("bench")?.let(::benchPercent)

    val cards = listOf(
        TierInfo("smart", "Smart model", SMART_C, (ownPct ?: ourPct)?.let { "$it% right" } ?: "not tested yet",
            if (ownPct != null) "your test" else if (ourPct != null) "our test" else "", "Advice, writing, long explanations, hard problems.",
            "It sees only the question, with your names and places taken out. Nothing else about you.",
            smartSpeed?.let { secs(it.optLong("avg_ms")) } ?: ownSmart?.let { secs(it) } ?: ourSmart?.let { secs(it) } ?: "not timed yet",
            if (smartSpeed != null) "your average" else if (ownSmart != null) "your test" else if (ourSmart != null) "our test" else "",
            emptyList()),
        TierInfo("hub", "Your hub at home", HUB_C, hubPct?.let { "$it% right" } ?: "not tested yet", if (hubPct != null) "our test" else "", "Knows your voice, keeps your memory, answers most things.",
            "Everything about you stays here.",
            speedOf("hub")?.let { secs(it.optLong("avg_ms")) } ?: "not timed yet",
            if (speedOf("hub") != null) "your average" else "", hubLines),
        TierInfo("phone", "Your phone", PHONE_C, "timers, the time, interpreting", "", "Hears you and talks back, interprets languages live.",
            "Works on its own, even with no hub nearby: on the road, abroad, offline.",
            phoneAvg?.let { secs(it.first) } ?: phoneTest?.let { secs(it.first) } ?: "not timed yet",
            if (phoneAvg != null) "your average" else if (phoneTest != null) "voice test" else "", remember(voiceNow) { phoneLines(ctx) }),
    )

    Text("How ΠAN works", style = MaterialTheme.typography.titleMedium)
    Text("Harder questions go higher. Tap a card to see what runs there and change it.",
        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        cards.forEach { c ->
            TierCard(c, Modifier,
                extra = {
                    // The smart model's search (ModelPicker.kt), and on the hub a search for models to download.
                    when (c.key) {
                        "smart" -> {
                            // More than one Claude sign-in on the hub: their order, one tap to change it (board 1403).
                            ClaudeSignIns(viewModel, snackbar, onChanged = { scope.launch { load() } })
                            ModelPicker(viewModel, snackbar, onPicked = { scope.launch { load() } })
                        }
                        "hub" -> ModelPicker(viewModel, snackbar, forHub = true, onPicked = { scope.launch { load() } })
                    }
                },
                test = {
                    when (c.key) {
                        "hub" -> TestRow(c.color,
                            when {
                                hubTest?.optBoolean("waiting") == true -> "Testing, waits while you talk"
                                hubTest?.optBoolean("running") == true -> "Testing, ${hubTest?.optInt("done")} of ${hubTest?.optInt("of")}"
                                hubTest != null && !hubTest!!.isNull("avg_ms") -> "Just now: ${secs(hubTest!!.optLong("avg_ms"))} to the first word"
                                else -> "Speed comes from a short test on this machine"
                            }, enabled = hubTest?.optBoolean("running") != true) {
                            scope.launch {
                                val r = viewModel.hub("POST", "/api/v1/setup/models/tiers/test", JSONObject().put("tier", "hub"))
                                if (r == null || r.first !in listOf(200, 409)) snackbar.showSnackbar("ΠAN could not start the test right now.")
                                else hubTest = r.second.optJSONObject("test")
                            }
                        }
                        "smart" -> TestRow(c.color,
                            smartTest?.let { s -> if (s.optBoolean("waiting")) "Testing, waits while you talk (${s.optInt("done")} of ${s.optInt("of")})" else "Testing, ${s.optInt("done")} of ${s.optInt("of")}" }
                                ?: "Speed comes from a short test on this machine",
                            enabled = smartTest == null && current.isNotBlank()) {
                            scope.launch {
                                val r = viewModel.hub("POST", "/api/v1/setup/smart-model/test", JSONObject().put("id", current))
                                when {
                                    r == null -> snackbar.showSnackbar("ΠAN could not start the test right now.")
                                    r.first == 409 -> snackbar.showSnackbar("A test is already running.")
                                    r.first != 200 -> snackbar.showSnackbar("ΠAN could not start the test right now.")
                                    else -> smartTest = JSONObject().put("id", current).put("done", 0).put("of", r.second.optInt("of", 20))
                                }
                            }
                        }
                        // The phone: how long ΠAN's voice here takes to build a short answer (the
                        // service's PHONE_SPEED_TEST, nothing plays). His own phone turns are timed as
                        // they happen (PhoneSpeed) and replace it on the front once there are any.
                        else -> TestRow(c.color,
                            when {
                                phoneTesting -> "Testing"
                                phoneTest != null -> "Last test: ${secs(phoneTest!!.first)} to build a short answer"
                                else -> "Speed comes from a short test on this phone"
                            }, enabled = !phoneTesting) {
                            val before = phoneTest?.second ?: 0L
                            phoneTesting = true
                            ctx.startService(android.content.Intent(ctx, dev.pan.app.service.PanForegroundService::class.java)
                                .setAction(dev.pan.app.service.PanForegroundService.PHONE_SPEED_TEST))
                            scope.launch {
                                repeat(40) {
                                    delay(500)
                                    val now = dev.pan.app.service.PhoneSpeed.lastTest(ctx)
                                    if (now != null && now.second > before) { phoneTest = now; phoneTesting = false; return@launch }
                                }
                                phoneTesting = false
                                snackbar.showSnackbar("ΠAN's voice is not ready on this phone yet.")
                            }
                        }
                    }
                },
                onPick = ::onPick)
        }
    }
    HorizontalDivider()

    asked?.let { (line, o) ->
        androidx.compose.material3.AlertDialog(
            onDismissRequest = { asked = null },
            title = { Text("Use ${o.name} for ${line.label}?") },
            text = { Text("This changes it on your hub, for every device." +
                (if (o.meta.isBlank() || o.meta == "not benched yet") "\n\nΠAN has not tested it for this job yet." else "\n\nOur test: ${o.meta}") +
                (if (line.key in TRY_KEYS) "\n\n" + trialText(trying, line.opts.firstOrNull { it.on }?.name ?: "What runs now", o.name) else "")) },
            confirmButton = {
                val busy = line.key in TRY_KEYS && trying?.optBoolean("running") != false
                androidx.compose.material3.TextButton(enabled = !busy, onClick = {
                    asked = null
                    val before = line.opts.firstOrNull { it.on }
                    scope.launch {
                        val r = viewModel.hub("PUT", "/api/v1/settings", JSONObject().put(line.key!!, o.id))
                        if (r == null || r.first !in 200..299) { snackbar.showSnackbar("Your hub did not take it right now."); return@launch }
                        load()
                        // Undo puts back what ran before, the same way.
                        val back = before?.id ?: return@launch
                        val res = snackbar.showSnackbar("${line.label} uses ${o.name} now.", actionLabel = "Undo",
                            duration = androidx.compose.material3.SnackbarDuration.Long)
                        if (res == androidx.compose.material3.SnackbarResult.ActionPerformed) {
                            val u = viewModel.hub("PUT", "/api/v1/settings", JSONObject().put(line.key!!, back))
                            snackbar.showSnackbar(if (u != null && u.first in 200..299) "${line.label} uses ${before.name} again." else "Your hub did not take it right now.")
                            load()
                        }
                    }
                }) { Text("Change") }
            },
            dismissButton = { androidx.compose.material3.TextButton(onClick = { asked = null; trying = null }) { Text("Cancel") } },
        )
    }
}

/** The hub lines a pick is tried on first (routes/model-setup.js TRY_KEYS). */
private val TRY_KEYS = setOf("voice_world_model", "voice_student_model")

/** The try before a Talks or Answers change, in words: running, both results, or what went wrong. */
private fun trialText(t: JSONObject?, nowName: String, pickName: String): String {
    if (t == null) return "Trying it on your hub first…"
    t.optString("error").takeIf { it.isNotBlank() }?.let { return it }
    if (t.optBoolean("running")) {
        val wait = if (t.optBoolean("waiting")) " It waits while you talk." else ""
        return "Trying it on your hub first: ${t.optInt("done")} of ${t.optInt("of")} made-up lines.$wait"
    }
    fun one(name: String, r: JSONObject?): String {
        if (r == null) return "$name: not tried."
        val ms = if (r.isNull("avg_ms")) null else r.optLong("avg_ms")
        return "$name: ${r.optInt("answered")} of ${r.optInt("of")} answered" + (ms?.let { ", first word %.1f s".format(it / 1000.0) } ?: "") + "."
    }
    return "On the same made-up lines:\n" + one(nowName, t.optJSONObject("now")) + "\n" + one(pickName, t.optJSONObject("candidate"))
}

@Composable
private fun TestRow(color: Color, text: String, enabled: Boolean, onTest: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Button(onClick = onTest, enabled = enabled,
            colors = ButtonDefaults.buttonColors(containerColor = color, contentColor = Color(0xFF12161B))) { Text("Test") }
    }
}

@Composable
private fun TierCard(c: TierInfo, modifier: Modifier, extra: @Composable () -> Unit, test: @Composable () -> Unit, onPick: ((TierLine, TierOpt) -> Unit)?) {
    var turned by remember { mutableStateOf(false) }
    val rot by animateFloatAsState(if (turned) 180f else 0f, tween(450), label = "turn")
    val density = LocalDensity.current.density
    val shape = RoundedCornerShape(14.dp)
    Box(
        modifier.fillMaxWidth()
            .graphicsLayer { rotationY = rot; cameraDistance = 14f * density }
            .clip(shape)
            .background(if (c.key == "smart") Color(0xFF211B12) else MaterialTheme.colorScheme.surfaceContainer)
            .border(if (c.key == "smart") 2.dp else 1.dp, if (c.key == "smart") c.color else MaterialTheme.colorScheme.outlineVariant, shape)
            .clickable { turned = !turned }
    ) {
        Column {
            Box(Modifier.fillMaxWidth().height(4.dp).background(c.color))
            // Past halfway the back shows, drawn mirrored back so it reads the right way round.
            if (rot <= 90f) Front(c) else Box(Modifier.graphicsLayer { rotationY = 180f }) { Back(c, extra, test, onPick) }
        }
    }
}

@Composable
private fun Front(c: TierInfo) {
    Column(Modifier.padding(16.dp)) {
        Text(c.name, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.height(10.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(if (c.key == "phone") "BY ITSELF" else "RIGHT", Modifier.width(72.dp), fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, letterSpacing = 1.sp)
            Text(c.score, style = MaterialTheme.typography.bodyMedium)
            if (c.scoreNote.isNotBlank()) Text("  ${c.scoreNote}", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Spacer(Modifier.height(8.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("SPEED", Modifier.width(72.dp), fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, letterSpacing = 1.sp)
            Text(c.speed, style = MaterialTheme.typography.bodyMedium)
            if (c.speedNote.isNotBlank()) Text("  ${c.speedNote}", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun Back(c: TierInfo, extra: @Composable () -> Unit, test: @Composable () -> Unit, onPick: ((TierLine, TierOpt) -> Unit)?) {
    var open by remember { mutableStateOf("") }
    Column(Modifier.padding(16.dp)) {
        Text(c.name, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
        Text(c.backLine, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.height(8.dp))
        HorizontalDivider()
        c.lines.forEach { l ->
            LineRow(l, c.color, open == l.label, { open = if (open == l.label) "" else l.label }, onPick)
            HorizontalDivider()
        }
        Column(Modifier.padding(top = 8.dp)) { extra() }
        test()
        Text("tap to turn back", Modifier.align(Alignment.End).padding(top = 6.dp), fontSize = 11.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun LineRow(l: TierLine, color: Color, isOpen: Boolean, onToggle: () -> Unit, onPick: ((TierLine, TierOpt) -> Unit)?) {
    Column {
        Column(Modifier.fillMaxWidth().clickable(onClick = onToggle).padding(vertical = 10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(l.label, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Spacer(Modifier.weight(1f))
                Text(l.now, Modifier.padding(start = 8.dp), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text("›", Modifier.padding(start = 8.dp).rotate(if (isOpen) 90f else 0f), color = color, fontSize = 18.sp)
            }
            // What the job is, always shown (the owner, Dec 6: Moondream sat there with nothing saying what it does).
            if (l.about.isNotBlank()) Text(l.about, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (isOpen) {
            if (l.group.isNotEmpty()) {
                var sub by remember { mutableStateOf("") }
                Column(Modifier.padding(start = 10.dp, bottom = 6.dp)) {
                    l.group.forEach { g -> LineRow(g, color, sub == g.label, { sub = if (sub == g.label) "" else g.label }, onPick) }
                }
            } else Column(Modifier.padding(bottom = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                l.opts.forEach { o ->
                    val shape = RoundedCornerShape(8.dp)
                    Column(Modifier.fillMaxWidth().clip(shape)
                        .border(1.dp, if (o.on) color else MaterialTheme.colorScheme.outlineVariant, shape)
                        .then(if (onPick != null && o.id != null && !o.on) Modifier.clickable { onPick(l, o) } else Modifier)
                        .padding(horizontal = 10.dp, vertical = 6.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(o.name + if (o.on) " ✓" else "", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                            if (o.signIn) {
                                Spacer(Modifier.weight(1f))
                                Text("Add", fontSize = 11.sp, color = color)
                            }
                        }
                        if (o.meta.isNotBlank()) Text(o.meta, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        if (onPick != null && o.id != null && !o.on) Text("Tap to use it", fontSize = 11.sp, color = color)
                    }
                }
            }
        }
    }
}
