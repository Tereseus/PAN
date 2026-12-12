package dev.pan.app.shell

import android.accessibilityservice.AccessibilityServiceInfo
import android.app.UiAutomation
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.os.HandlerThread
import android.os.Looper
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import org.json.JSONArray
import org.json.JSONObject

/**
 * Reading and writing any screen from ΠAN's shell server (board 1233), without the accessibility
 * service: the shell user may connect a UiAutomation, the same way the uiautomator tool does, and
 * read every window on every display (his screen and ΠAN's hidden ones). It connects with
 * "don't suppress accessibility services", so TalkBack or ΠAN's own service keep running.
 *
 * Runs inside the shell server process only (uid 2000). Hidden calls go through reflection.
 */
object ShellUi {
    private const val FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES = 1
    private val thread by lazy { HandlerThread("pan-ui").apply { start() } }
    @Volatile private var ui: UiAutomation? = null

    @Synchronized
    fun get(): UiAutomation {
        ui?.let { return it }
        val connClass = Class.forName("android.app.IUiAutomationConnection")
        val conn = Class.forName("android.app.UiAutomationConnection").getDeclaredConstructor().apply { isAccessible = true }.newInstance()
        val u = try {
            UiAutomation::class.java.getDeclaredConstructor(Looper::class.java, connClass).apply { isAccessible = true }
                .newInstance(thread.looper, conn)
        } catch (_: NoSuchMethodException) {
            UiAutomation::class.java.getDeclaredConstructor(android.content.Context::class.java, connClass).apply { isAccessible = true }
                .newInstance(ShellContext.create(), conn)
        }
        try {
            UiAutomation::class.java.getDeclaredMethod("connect", Int::class.javaPrimitiveType).apply { isAccessible = true }
                .invoke(u, FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES)
        } catch (_: NoSuchMethodException) {
            UiAutomation::class.java.getDeclaredMethod("connect").apply { isAccessible = true }.invoke(u)
        }
        u.serviceInfo = u.serviceInfo.apply {
            flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS or
                AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS or AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS
        }
        ui = u
        return u
    }

    /** The app window to read on a display: the active one, else the top application window. */
    fun root(display: Int): AccessibilityNodeInfo? {
        val u = get()
        // Nodes are cached between reads: without this a field just typed in still reads empty.
        runCatching { UiAutomation::class.java.getMethod("clearCache").invoke(u) }
        if (Build.VERSION.SDK_INT >= 30) {
            val ws = u.windowsOnAllDisplays.get(display) ?: emptyList()
            val apps = ws.filter { it.type == AccessibilityWindowInfo.TYPE_APPLICATION }
            val w = apps.firstOrNull { it.isActive } ?: apps.maxByOrNull { it.layer }
                ?: ws.firstOrNull { it.isActive } ?: ws.maxByOrNull { it.layer }
            w?.root?.let { return it }
        }
        return if (display == 0) u.rootInActiveWindow else null
    }

    /**
     * The screen as text and the elements a person can tap or type into, the same shape as the
     * accessibility service's read (PanAccessibilityService.readScreen), so the hub's phone tools
     * do not care which one read it.
     */
    fun read(display: Int): JSONObject {
        val root = (1..3).firstNotNullOfOrNull { attempt -> root(display) ?: run { Thread.sleep(300L * attempt); null } }
            ?: return JSONObject().put("ok", false).put("error", "Nothing readable is on that screen.")
        val elements = JSONArray()
        var count = 0
        val text = StringBuilder()
        fun walk(n: AccessibilityNodeInfo, depth: Int) {
            if (depth > 40) return
            val shown = (n.text?.toString() ?: "").ifEmpty { n.contentDescription?.toString() ?: "" }
            if (shown.isNotBlank() && text.length < 10_000) text.append(shown).append('\n')
            if (n.isClickable || n.isEditable || n.isCheckable) {
                count++
                if (elements.length() < 150) {
                    val r = Rect().also { n.getBoundsInScreen(it) }
                    elements.put(JSONObject().apply {
                        // A list row is often a clickable box whose words sit in its children: name it by them.
                        put("text", shown.ifEmpty { n.hintText?.toString()?.takeIf { it.isNotBlank() } ?: inner(n) })
                        put("type", (n.className?.toString() ?: "").substringAfterLast('.'))
                        put("clickable", n.isClickable)
                        put("editable", n.isEditable)
                        if (n.isCheckable) { put("checkable", true); put("checked", n.isChecked) }
                        put("x", r.centerX()); put("y", r.centerY())
                        put("id", n.viewIdResourceName ?: "")
                    })
                }
            }
            for (i in 0 until n.childCount) n.getChild(i)?.let { walk(it, depth + 1) }
        }
        walk(root, 0)
        return JSONObject().apply {
            put("ok", true)
            put("package", root.packageName?.toString() ?: "")
            put("display", display)
            put("text", text.toString().take(10_000))
            put("elements", elements)
            put("element_count", count)
        }
    }

    /** The words inside a node, first ones first, up to 80 characters. */
    private fun inner(n: AccessibilityNodeInfo): String {
        val parts = ArrayList<String>()
        fun walk(c: AccessibilityNodeInfo, depth: Int) {
            if (depth > 6 || parts.sumOf { it.length } > 80) return
            val t = (c.text?.toString() ?: "").ifEmpty { c.contentDescription?.toString() ?: "" }.trim()
            if (t.isNotEmpty() && c !== n) parts.add(t)
            for (i in 0 until c.childCount) c.getChild(i)?.let { walk(it, depth + 1) }
        }
        walk(n, 0)
        return parts.joinToString(" · ").take(80)
    }

    /**
     * Puts text into a field: the one named [target] (its text, hint or description), else the one
     * with input focus, else the only field there is. Any language, since nothing is typed key by key.
     */
    fun setText(display: Int, value: String, target: String): JSONObject {
        val root = root(display) ?: return JSONObject().put("ok", false).put("error", "Nothing readable is on that screen.")
        val fields = ArrayList<AccessibilityNodeInfo>()
        fun walk(n: AccessibilityNodeInfo, depth: Int) {
            if (depth > 40) return
            if (n.isEditable) fields.add(n)
            for (i in 0 until n.childCount) n.getChild(i)?.let { walk(it, depth + 1) }
        }
        walk(root, 0)
        val want = target.trim().lowercase()
        fun names(n: AccessibilityNodeInfo) = listOfNotNull(n.text, n.hintText, n.contentDescription, n.viewIdResourceName)
            .map { it.toString().lowercase() }
        val field = when {
            want.isNotEmpty() -> fields.firstOrNull { f -> names(f).any { it == want } } ?: fields.firstOrNull { f -> names(f).any { it.contains(want) } }
            else -> root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.takeIf { it.isEditable } ?: fields.singleOrNull() ?: fields.firstOrNull { it.isFocused }
        } ?: return JSONObject().put("ok", false).put("error",
            if (fields.isEmpty()) "There is no text field on that screen." else "More than one text field is there; name the one to type in.")
        if (!field.isFocused) field.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        val args = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value) }
        val ok = field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        return if (ok) JSONObject().put("ok", true).put("message", "Typed") else JSONObject().put("ok", false).put("error", "That field did not take the text.")
    }
}
