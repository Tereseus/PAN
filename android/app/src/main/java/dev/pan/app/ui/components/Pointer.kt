package dev.pan.app.ui.components

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow

/**
 * Show me how (board 1365, the owner Dec 10 and 11): when someone asks how to do something in ΠAN,
 * the hub answers from the guide and sends `show_screen` with one spot. The app goes to that spot's
 * tab and Settings page and rings the button. It only points: nothing is tapped or changed for them.
 *
 * The spots are data, the same list the hub's phone_show tool offers (service/src/show-me-how.js).
 * Each names the tab it is on and the Settings page ("" = the list of pages, null = not in Settings).
 */
object Pointer {
    data class Spot(val id: String, val tab: String, val page: String? = null)

    val SPOTS = listOf(
        Spot("tab_home", "home"), Spot("tab_people", "people"), Spot("tab_memory", "memory"), Spot("tab_settings", "settings"),
        Spot("mic", "home"),
        Spot("add_person", "people"), Spot("my_code", "people"), Spot("scan_code", "people"),
        Spot("memory_search", "memory"), Spot("memory_lock", "memory"),
        Spot("settings_pan", "settings", ""), Spot("settings_phone", "settings", ""), Spot("settings_privacy", "settings", ""),
        Spot("settings_mods", "settings", ""), Spot("settings_about", "settings", ""),
        Spot("guide", "settings", "about"),
    ).associateBy { it.id }

    /** The spot being pointed at now, or null. */
    val target = MutableStateFlow<String?>(null)

    /** Point at a spot; an unknown id is ignored (an older app than the hub's list). */
    fun show(id: String): Boolean {
        if (id !in SPOTS) return false
        target.value = id
        return true
    }

    const val SHOW_MS = 12_000L
}

/** A pulsing ring around this element while ΠAN points at [id]. Tapping anything does not clear it; it fades after 12 s. */
fun Modifier.pointedAt(id: String): Modifier = composed {
    val now by Pointer.target.collectAsState()
    if (now != id) return@composed this
    LaunchedEffect(id) {
        delay(Pointer.SHOW_MS)
        if (Pointer.target.value == id) Pointer.target.value = null
    }
    val pulse by rememberInfiniteTransition(label = "pointer").animateFloat(
        initialValue = 2f, targetValue = 6f,
        animationSpec = infiniteRepeatable(tween(650), RepeatMode.Reverse), label = "ring"
    )
    // Thickness moves, not only the colour, so it shows for colour blind eyes too.
    this.border(pulse.dp, MaterialTheme.colorScheme.tertiary, RoundedCornerShape(16.dp))
}
