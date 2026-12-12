package dev.pan.app.shell

import android.view.accessibility.AccessibilityEvent
import org.json.JSONArray
import org.json.JSONObject

/**
 * What he does on his phone, as it happens (board 1395, the owner Dec 11: "every click or change in
 * every application ... shouldn't that be known by you?"). Runs inside ΠAN's shell server, which
 * already holds a UiAutomation (ShellUi): its accessibility events are kept here, a few hundred at
 * most, and the app fetches the new ones every few seconds (action "trail") and sends them to his
 * hub. Nothing is written to the phone's storage.
 *
 * Kept: the screen or app that came up, a tap and what it was on, a long press, and what was typed
 * in a field (the field's last text, not every key). Never kept: a password field's text. Money apps
 * are dropped by the app before anything leaves the phone (MoneyLock), and ΠAN's own hidden screens
 * are marked, so the hub can tell his doings from ΠAN's.
 */
object ShellTrail {
    const val MAX = 400
    /** Typing in the same field within this long is one entry, with its last text. */
    const val TYPING_MS = 6000L
    private const val LABEL_MAX = 160

    data class Entry(val seq: Long, val at: Long, val pkg: String, val kind: String, val label: String, val display: Int) {
        fun json(): JSONObject = JSONObject().put("seq", seq).put("at", at).put("pkg", pkg).put("kind", kind).put("label", label)
            .apply { if (display != 0) put("display", display) }
    }

    private val ring = ArrayDeque<Entry>()
    private var seq = 0L
    @Volatile private var on = false

    /** Pure: the kind of entry an event type makes, or null for one that is not kept. */
    fun kindOf(type: Int): String? = when (type) {
        AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED -> "screen"
        AccessibilityEvent.TYPE_VIEW_CLICKED -> "tap"
        AccessibilityEvent.TYPE_VIEW_LONG_CLICKED -> "long_press"
        AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED -> "typed"
        else -> null
    }

    /** Pure: the words an event carries, short and on one line. A password field gives none. */
    fun labelOf(texts: List<CharSequence?>, description: CharSequence?, className: CharSequence?, password: Boolean, kind: String): String {
        if (password) return if (kind == "typed") "" else "a password field"
        val words = texts.filterNotNull().map { it.toString() }.filter { it.isNotBlank() }.joinToString(" ")
            .ifBlank { description?.toString().orEmpty() }
            .ifBlank { if (kind == "screen") className?.toString()?.substringAfterLast('.').orEmpty() else "" }
        return words.replace(Regex("\\s+"), " ").trim().take(LABEL_MAX)
    }

    /** Adds an entry; typing on top of the last typing in the same app replaces it. Returns the ring size. */
    @Synchronized
    fun add(at: Long, pkg: String, kind: String, label: String, display: Int): Int {
        if (pkg.isBlank()) return ring.size
        if (kind == "typed" && label.isBlank()) return ring.size
        val last = ring.lastOrNull()
        if (last != null && last.pkg == pkg && last.kind == kind && last.display == display &&
            ((kind == "typed" && at - last.at < TYPING_MS) || (kind == "screen" && last.label == label))) {
            ring.removeLast()
        }
        ring.addLast(Entry(++seq, at, pkg, kind, label, display))
        while (ring.size > MAX) ring.removeFirst()
        return ring.size
    }

    /** The entries after [since] (a seq), oldest first. */
    @Synchronized
    fun since(since: Long): JSONObject {
        val list = ring.filter { it.seq > since }
        return JSONObject().put("ok", true).put("on", on).put("last", seq).put("entries", JSONArray(list.map { it.json() }))
    }

    /** Starts listening, once. Called when the shell server comes up. */
    fun start() {
        if (on) return
        val u = ShellUi.get()
        u.setOnAccessibilityEventListener { e -> runCatching { take(e) } }
        on = true
    }

    /** ΠAN's own accessibility service, when it is on, feeds the same ring in the app (no shell needed). */
    fun fromService(e: AccessibilityEvent) { on = true; runCatching { take(e) } }

    private fun take(e: AccessibilityEvent) {
        val kind = kindOf(e.eventType) ?: return
        val display = runCatching { AccessibilityEvent::class.java.getMethod("getDisplayId").invoke(e) as Int }.getOrDefault(0)
        add(System.currentTimeMillis(), e.packageName?.toString().orEmpty(), kind,
            labelOf(e.text, e.contentDescription, e.className, e.isPassword, kind), display)
    }

    /** Tests. */
    @Synchronized
    fun reset() { ring.clear(); seq = 0; on = false }
}
