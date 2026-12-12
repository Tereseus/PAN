package dev.pan.app.ui.settings

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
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
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** One Claude sign-in on the hub (GET /api/v1/setup/smart-model/logins, claude-logins.js). */
data class ClaudeSignIn(val id: String, val email: String, val plan: String, val inUse: Boolean, val limitedUntil: Long?) {
    companion object {
        fun listOf(arr: JSONArray?): List<ClaudeSignIn> = if (arr == null) emptyList() else (0 until arr.length()).map {
            val o = arr.getJSONObject(it)
            ClaudeSignIn(o.optString("id"), o.optString("email"), o.optString("plan"), o.optBoolean("inUse"),
                if (o.isNull("limitedUntil")) null else o.optLong("limitedUntil"))
        }
    }
}

/**
 * Claude sign-ins (board 1403, the owner Dec 12): when the hub has more than one, they are listed in
 * the order ΠAN tries them. One tap puts a sign-in first. When the one in use reaches its plan's
 * limit, the next takes over by itself and the first is used again once its limit resets. Only a tap
 * changes this, never a spoken line (voice ID let a video through). Each account shows masked.
 */
@Composable
internal fun ClaudeSignIns(viewModel: SettingsViewModel, snackbar: SnackbarHostState, onChanged: () -> Unit = {}) {
    val scope = rememberCoroutineScope()
    var logins by remember { mutableStateOf<List<ClaudeSignIn>>(emptyList()) }
    var busy by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        val r = viewModel.hub("GET", "/api/v1/setup/smart-model/logins")
        if (r != null && r.first == 200) logins = ClaudeSignIn.listOf(r.second.optJSONArray("logins"))
    }
    if (logins.size < 2) return

    Column(Modifier.fillMaxWidth().padding(bottom = 8.dp)) {
        Text("Claude sign-ins", style = MaterialTheme.typography.titleSmall)
        Text("ΠAN uses the first one with room left. Tap one to put it first.",
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        logins.forEachIndexed { i, l ->
            Column(Modifier.fillMaxWidth().clickable(enabled = !busy && i > 0) {
                scope.launch {
                    busy = true
                    val r = viewModel.hub("PUT", "/api/v1/setup/smart-model/logins", JSONObject().put("id", l.id))
                    busy = false
                    if (r == null || r.first != 200) snackbar.showSnackbar("ΠAN could not change that right now.")
                    else {
                        logins = ClaudeSignIn.listOf(r.second.optJSONArray("logins"))
                        onChanged()
                        snackbar.showSnackbar("ΠAN now tries ${signInName(l)} first.")
                    }
                }
            }.padding(vertical = 6.dp)) {
                Text("${i + 1}. ${signInName(l)}" + if (l.inUse) "  ✓ in use" else "", style = MaterialTheme.typography.bodyLarge,
                    fontWeight = if (l.inUse) FontWeight.SemiBold else FontWeight.Normal)
                val line = when {
                    l.limitedUntil != null -> "Used up until ${whenLine(l.limitedUntil)}"
                    i > 0 && !l.inUse -> "Tap to put it first"
                    else -> ""
                }
                if (line.isNotBlank()) Text(line, style = MaterialTheme.typography.bodySmall,
                    color = if (l.limitedUntil != null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
            }
        }
        HorizontalDivider(Modifier.padding(top = 4.dp))
    }
}

private fun signInName(l: ClaudeSignIn): String {
    val who = l.email.ifBlank { l.id.substringAfterLast('\\') }
    return if (l.plan.isNotBlank()) "$who (${l.plan})" else who
}

private fun whenLine(ms: Long): String = SimpleDateFormat("EEE h:mm a", Locale.getDefault()).format(Date(ms))
