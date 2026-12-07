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
    )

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
            else -> Checked.Bad("unknown action")
        }
    }
}
