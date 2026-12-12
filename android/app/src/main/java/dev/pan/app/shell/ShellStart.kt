package dev.pan.app.shell

/**
 * The one line that starts ΠAN's shell server (board 1233), run over adb or wireless debugging
 * with the shell's rights, the way Shizuku's starter does. setsid keeps it running after adb
 * leaves. Pure, so the line can be checked in a test and shown to the person or sent to the hub.
 * apkPath: the app's base.apk (ApplicationInfo.sourceDir); uid: the app's user id, the only caller
 * the server answers.
 */
object ShellStart {
    private val SAFE_PATH = Regex("^/[A-Za-z0-9._/=+~-]+\\.apk$")

    fun command(apkPath: String, uid: Int): String {
        require(SAFE_PATH.matches(apkPath)) { "unexpected apk path" }
        require(uid in 10_000..19_999) { "not an app uid" }
        return "for p in \$(pgrep -f dev.pan.app.shell.ShellServer); do [ \$p != \$\$ ] && kill \$p; done; sleep 1; CLASSPATH=$apkPath setsid app_process /system/bin dev.pan.app.shell.ShellServer $uid " +
            "</dev/null >/data/local/tmp/pan-shell.log 2>&1 &"
    }
}
