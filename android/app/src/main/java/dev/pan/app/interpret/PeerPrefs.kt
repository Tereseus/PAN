package dev.pan.app.interpret

import android.content.Context
import android.os.Build
import android.provider.Settings
import java.util.Locale

/**
 * What this phone tells a phone nearby (board 1202): the name the other person sees and the language
 * its owner speaks. Both are the owner's choice on the screen and kept on the phone only. The name
 * starts as the phone's own name ("Pixel 10 Pro"), never the owner's, and the language as the phone's.
 */
object PeerPrefs {
    private fun prefs(c: Context) = c.getSharedPreferences("peer_talk", Context.MODE_PRIVATE)

    fun name(c: Context): String = prefs(c).getString("name", null)
        ?: runCatching { Settings.Global.getString(c.contentResolver, Settings.Global.DEVICE_NAME) }.getOrNull()?.takeIf { it.isNotBlank() }
        ?: Build.MODEL

    fun language(c: Context): String = prefs(c).getString("lang", null)
        ?: Locale.getDefault().language.takeIf { it in languages(c) } ?: PeerPlan.ENGLISH

    fun save(c: Context, name: String, lang: String) {
        prefs(c).edit().putString("name", name.trim().take(40)).putString("lang", lang).apply()
    }

    /** English, and every language this phone has translation models for. */
    fun languages(c: Context): List<String> = listOf(PeerPlan.ENGLISH) +
        (c.getExternalFilesDir("interp")?.listFiles()?.mapNotNull { f -> f.name.removePrefix("quickmt-en-").takeIf { f.isDirectory && f.name.startsWith("quickmt-en-") } }
            ?.sorted().orEmpty())

    /** A language as its own speakers write it, and in English when that differs: "Ελληνικά (Greek)". */
    fun label(code: String): String {
        val l = Locale.forLanguageTag(code)
        val own = l.getDisplayLanguage(l).replaceFirstChar { it.titlecase(l) }
        val en = l.getDisplayLanguage(Locale.ENGLISH)
        return if (own.isBlank()) code else if (own == en) own else "$own ($en)"
    }
}
