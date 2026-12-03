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
 * Tap to turn it over. Back: one line per part with one arrow; a line opens to show what runs
 * there with its ΠAN bench score. Regular people pick only the smart model; the phone and hub
 * lines are what runs there (switching them is developer work, task 1132). The hub reads the
 * hub's lines live (GET /api/v1/setup/models/tiers, service/src/tiers.js). Owner's devices only.
 * The design is docs/setup-mockups/tiers.js (ladder layout).
 */

private val PHONE_C = Color(0xFF6FA8DC)
private val HUB_C = Color(0xFF6FCF97)
private val SMART_C = Color(0xFFE8A95B)

/** One option on a line: its name, its bench line, whether it runs now. id set = it can be picked. */
private data class TierOpt(val name: String, val meta: String, val on: Boolean, val id: String? = null, val signIn: Boolean = false)
/** One line on a card's back, or a group of lines (Services). */
private data class TierLine(val label: String, val now: String, val opts: List<TierOpt> = emptyList(), val group: List<TierLine> = emptyList())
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
        TierLine("Hearing", "On the phone", listOf(TierOpt("On the phone", "Sherpa speech, hears you with no hub", true))),
        TierLine("Voice", voiceName, listOf(TierOpt(voiceName, "made on the phone", true))),
        TierLine("Interpreting", "On the phone", listOf(TierOpt("On the phone", "QuickMT, no hub, no cloud · about 0.16 s a line", true))),
    )
}

private fun hubLine(o: JSONObject): TierLine {
    val group = o.optJSONArray("group")
    if (group != null) {
        val g = (0 until group.length()).map { hubLine(group.getJSONObject(it)) }
        return TierLine(o.optString("label"), "${g.size} running", group = g)
    }
    val name = o.optString("name")
    return TierLine(o.optString("label"), name, listOf(TierOpt(name, o.optString("bench"), true)))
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
    var busy by remember { mutableStateOf(false) }
    var phoneTest by remember { mutableStateOf(dev.pan.app.service.PhoneSpeed.lastTest(ctx)) }
    var phoneTesting by remember { mutableStateOf(false) }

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
    val ids = smartOpts.mapNotNull { it.id }
    if (ids.none { it.startsWith("cli:codex") }) smartOpts += TierOpt("ChatGPT", "Sign in on your hub", false, signIn = true)
    if (ids.none { it.startsWith("cli:agy") }) smartOpts += TierOpt("Google", "Sign in on your hub", false, signIn = true)
    val pickedName = smartOpts.firstOrNull { it.on }?.name ?: "none"
    val smartSpeed = speedOf("smart")
    val pickedChoice = arr?.let { a -> (0 until a.length()).map { a.getJSONObject(it) }.firstOrNull { it.optString("id") == current } }
    val ourSmart = pickedChoice?.optString("bench")?.let(::benchSeconds)
    // His own test of the picked smart model on this hub (smart-model-test.js ownLine) beats ours.
    val ownSmart = pickedChoice?.optString("own")?.let(::benchSeconds)
    // The phone: his own turns the phone answered by itself, else the last Test of its voice.
    val phoneAvg = dev.pan.app.service.PhoneSpeed.average(ctx)

    val hubRows = t.optJSONObject("hub")?.optJSONArray("rows")
    val hubLines = if (hubRows == null) emptyList() else (0 until hubRows.length()).map { hubLine(hubRows.getJSONObject(it)) }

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
            listOf(TierLine("Using", pickedName, smartOpts))),
        TierInfo("hub", "Your hub at home", HUB_C, hubPct?.let { "$it% right" } ?: "not tested yet", if (hubPct != null) "our test" else "", "Knows your voice, keeps your memory, answers most things.",
            "Everything about you stays here.",
            speedOf("hub")?.let { secs(it.optLong("avg_ms")) } ?: "not timed yet",
            if (speedOf("hub") != null) "your average" else "", hubLines),
        TierInfo("phone", "Your phone", PHONE_C, "timers, the time, interpreting", "", "Hears you and talks back, interprets languages live.",
            "Works on its own, even with no hub nearby: on the road, abroad, offline.",
            phoneAvg?.let { secs(it.first) } ?: phoneTest?.let { secs(it.first) } ?: "not timed yet",
            if (phoneAvg != null) "your average" else if (phoneTest != null) "voice test" else "", phoneLines(ctx)),
    )

    Text("How ΠAN works", style = MaterialTheme.typography.titleMedium)
    Text("Harder questions go higher. Tap a step to see what runs there.",
        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        cards.forEach { c ->
            TierCard(c, Modifier,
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
                onPick = if (c.key != "smart") null else { opt ->
                    if (opt.id != null && !opt.on && !busy) scope.launch {
                        busy = true
                        val r = viewModel.hub("PUT", "/api/v1/setup/smart-model", JSONObject().put("id", opt.id))
                        busy = false
                        if (r == null || r.first != 200) snackbar.showSnackbar("ΠAN could not change that right now.") else load()
                    }
                })
        }
    }
    // The smart model's switches (SmartModelSwitches.kt): use it more, keep it ready, what is taken out.
    SmartModelSwitches(viewModel, snackbar)
    HorizontalDivider()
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
private fun TierCard(c: TierInfo, modifier: Modifier, test: @Composable () -> Unit, onPick: ((TierOpt) -> Unit)?) {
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
            if (rot <= 90f) Front(c) else Box(Modifier.graphicsLayer { rotationY = 180f }) { Back(c, test, onPick) }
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
private fun Back(c: TierInfo, test: @Composable () -> Unit, onPick: ((TierOpt) -> Unit)?) {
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
        test()
        Text("tap to turn back", Modifier.align(Alignment.End).padding(top = 6.dp), fontSize = 11.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun LineRow(l: TierLine, color: Color, isOpen: Boolean, onToggle: () -> Unit, onPick: ((TierOpt) -> Unit)?) {
    Column {
        Row(Modifier.fillMaxWidth().clickable(onClick = onToggle).padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(l.label, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.weight(1f))
            Text(l.now, Modifier.padding(start = 8.dp), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text("›", Modifier.padding(start = 8.dp).rotate(if (isOpen) 90f else 0f), color = color, fontSize = 18.sp)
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
                        .then(if (onPick != null && o.id != null) Modifier.clickable { onPick(o) } else Modifier)
                        .padding(horizontal = 10.dp, vertical = 6.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(o.name + if (o.on) " ✓" else "", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                            if (o.signIn) {
                                Spacer(Modifier.weight(1f))
                                Text("Sign in on your hub", fontSize = 11.sp, color = color)
                            }
                        }
                        if (o.meta.isNotBlank() && !o.signIn) Text(o.meta, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
    }
}
