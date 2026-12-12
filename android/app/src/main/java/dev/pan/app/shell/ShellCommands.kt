package dev.pan.app.shell

import dev.pan.app.BuildConfig

/**
 * ΠAN's own shell on Android (board 1233): the named actions it will run, the same names and
 * patterns as the hub's service/src/android-shell.js. The server checks every request here too, so
 * the hub's list is not the only wall. An action becomes an argument list, never a command line:
 * nothing goes through a shell, so a value can never add a second command.
 */
object ShellCommands {
    sealed class Checked {
        data class Ok(val level: String, val argv: List<String>) : Checked()
        data class Bad(val why: String) : Checked()
        /** Done inside the server itself (reading a screen, typing, hidden screens), not by a program. */
        data class Here(val level: String, val action: String, val display: Int) : Checked()
    }

    private val PKG = Regex("^[a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z0-9_]+)+$")
    private val NS = setOf("system", "secure", "global")
    private val KEY = Regex("^[a-zA-Z0-9_.:-]{1,80}$")
    private val VALUE = Regex("^[A-Za-z0-9_.:,/ @+-]{0,200}$")
    private val PROP = Regex("^[a-z0-9_.]{1,80}$")
    private val APK = Regex("^/(data/local/tmp|sdcard/Download|storage/emulated/0/Download)/[A-Za-z0-9._-]{1,80}\\.apk$")
    private val DUMPSYS = setOf("battery", "usb", "connectivity", "tethering", "wifi", "meminfo", "cpuinfo", "power",
        "audio", "bluetooth_manager", "activity", "package")

    val ACTIONS = mapOf(
        "dumpsys" to "read", "settings_get" to "read", "getprop" to "read", "packages" to "read",
        "usb_tether" to "act", "force_stop" to "act", "install" to "act", "settings_put" to "act",
        "grant_secure_settings" to "act", "ping" to "read",
        // Using the phone through the shell (board 1332): read any screen, move and type on it, open
        // apps, and hidden screens of ΠAN's own. A tap or a key can do anything, so on the hub's
        // own shell route they are 'act' (his yes); his smart model's phone tools judge each tap
        // themselves and ask his yes before one that sends, buys or deletes.
        "ui_read" to "read", "screencap" to "read", "apps" to "read",
        "tap" to "act", "swipe" to "act", "scroll" to "act", "text" to "act", "key" to "act", "start" to "act",
        "hidden_open" to "read", "hidden_close" to "read", "hidden_list" to "read",
        // What he did on the phone (ShellTrail, board 1395), and ending this server so a newer one starts.
        "trail" to "read", "quit" to "read",
    )

    /** Keys that stay inside the app: never power, volume, the assistant, calls or the camera. */
    val KEYS = setOf(3, 4, 19, 20, 21, 22, 23, 61, 62, 66, 67, 111, 112, 122, 123, 84, 92, 93, 160)
    private val COMPONENT = Regex("^[a-zA-Z][a-zA-Z0-9_.]*/[a-zA-Z0-9_.$]+$")
    private val URI = Regex("^[a-zA-Z][a-zA-Z0-9+.-]{0,20}:[^\\s\"'`;|&<>]{1,400}$")
    private fun int(v: Any?): Int? = when (v) { is Number -> v.toInt(); is String -> v.toIntOrNull(); else -> null }
    private fun display(args: Map<String, Any?>): Int? = if (args["display"] == null) 0 else int(args["display"])?.takeIf { it in 0..10_000 }
    private fun xy(v: Any?): Int? = int(v)?.takeIf { it in 0..10_000 }

    private fun s(v: Any?): String = v?.toString() ?: ""

    fun check(action: String, args: Map<String, Any?>): Checked {
        val level = ACTIONS[action] ?: return Checked.Bad("unknown action")
        fun ok(vararg argv: String) = Checked.Ok(level, argv.toList())
        return when (action) {
            "ping" -> ok()
            "dumpsys" -> {
                val svc = s(args["service"])
                when {
                    svc !in DUMPSYS -> Checked.Bad("service not allowed")
                    svc == "package" -> if (PKG.matches(s(args["package"]))) ok("dumpsys", "package", s(args["package"])) else Checked.Bad("bad package")
                    svc == "activity" -> s(args["section"]).let { if (it == "top" || it == "activities") ok("dumpsys", "activity", it) else Checked.Bad("bad section") }
                    else -> ok("dumpsys", svc)
                }
            }
            "settings_get" -> if (s(args["namespace"]) in NS && KEY.matches(s(args["key"]))) ok("settings", "get", s(args["namespace"]), s(args["key"])) else Checked.Bad("bad setting")
            "getprop" -> if (PROP.matches(s(args["key"]))) ok("getprop", s(args["key"])) else Checked.Bad("bad property")
            "packages" -> ok("pm", "list", "packages")
            "usb_tether" -> when (val on = args["on"]) {
                true -> s(args["function"] ?: "ncm").let { f -> if (f == "ncm" || f == "rndis") ok("svc", "usb", "setFunctions", f) else Checked.Bad("bad function") }
                false -> ok("svc", "usb", "setFunctions")
                else -> Checked.Bad("on must be true or false (got $on)")
            }
            "force_stop" -> if (PKG.matches(s(args["package"]))) ok("am", "force-stop", s(args["package"])) else Checked.Bad("bad package")
            "install" -> if (APK.matches(s(args["path"]))) ok("pm", "install", "-r", s(args["path"])) else Checked.Bad("bad path")
            "settings_put" -> if (s(args["namespace"]) in NS && KEY.matches(s(args["key"])) && VALUE.matches(s(args["value"])))
                ok("settings", "put", s(args["namespace"]), s(args["key"]), s(args["value"])) else Checked.Bad("bad setting")
            // This app's own package: dev.pan.app on debug builds, com.thepanproject.pan on release.
            "grant_secure_settings" -> ok("pm", "grant", BuildConfig.APPLICATION_ID, "android.permission.WRITE_SECURE_SETTINGS")
            "apps" -> ok("cmd", "package", "query-activities", "--brief", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER")
            "ui_read", "screencap", "scroll", "text", "hidden_close" -> {
                val d = display(args) ?: return Checked.Bad("bad display")
                when {
                    action == "scroll" && s(args["direction"]) !in setOf("up", "down") -> Checked.Bad("direction must be up or down")
                    action == "text" && (s(args["text"]).isEmpty() || s(args["text"]).length > 2000) -> Checked.Bad("text must be 1 to 2000 characters")
                    action == "hidden_close" && d == 0 -> Checked.Bad("his own screen is never closed")
                    else -> Checked.Here(level, action, d)
                }
            }
            "hidden_open", "hidden_list", "trail", "quit" -> Checked.Here(level, action, 0)
            "tap" -> {
                val d = display(args); val x = xy(args["x"]); val y = xy(args["y"])
                if (d == null || x == null || y == null) Checked.Bad("tap needs x, y and a display") else ok("input", "-d", "$d", "tap", "$x", "$y")
            }
            "swipe" -> {
                val d = display(args); val p = listOf("x1", "y1", "x2", "y2").map { xy(args[it]) }; val ms = int(args["ms"] ?: 300)?.takeIf { it in 50..5000 }
                if (d == null || p.any { it == null } || ms == null) Checked.Bad("swipe needs x1, y1, x2, y2, ms and a display")
                else ok("input", "-d", "$d", "swipe", "${p[0]}", "${p[1]}", "${p[2]}", "${p[3]}", "$ms")
            }
            "key" -> {
                val d = display(args); val k = int(args["code"])
                if (d == null || k == null || k !in KEYS) Checked.Bad("that key is not allowed") else ok("input", "-d", "$d", "keyevent", "$k")
            }
            "start" -> {
                val d = display(args) ?: return Checked.Bad("bad display")
                val disp = if (d == 0) emptyArray() else arrayOf("--display", "$d")
                val pkg = s(args["package"]); val comp = s(args["component"]); val uri = s(args["uri"])
                when {
                    COMPONENT.matches(comp) -> ok("am", "start", *disp, "-f", "0x10200000", "-n", comp)
                    uri.isNotEmpty() -> if (URI.matches(uri) && (pkg.isEmpty() || PKG.matches(pkg)))
                        ok("am", "start", *disp, "-a", "android.intent.action.VIEW", "-d", uri, *(if (pkg.isEmpty()) emptyArray() else arrayOf(pkg)))
                        else Checked.Bad("bad link")
                    PKG.matches(pkg) -> Checked.Here(level, action, d)
                    else -> Checked.Bad("start needs a package, a component or a link")
                }
            }
            else -> Checked.Bad("unknown action")
        }
    }
}
