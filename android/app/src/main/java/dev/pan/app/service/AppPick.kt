package dev.pan.app.service

/**
 * Board 1326, phone use by voice: which installed app a name means. The hub's smart model asks for an
 * app by the name a person uses ("Messenger", "maps", "com.google.android.apps.maps"); this finds it among
 * the apps the launcher shows. Pure, so it is tested without a phone.
 */
object AppPick {
    data class App(val label: String, val pkg: String)

    /** Order: the package itself; the label exactly; a label that starts with the name; a label that holds it. */
    fun pick(want: String, apps: List<App>): App? {
        val w = want.trim().lowercase()
        if (w.isEmpty()) return null
        apps.firstOrNull { it.pkg.lowercase() == w }?.let { return it }
        apps.firstOrNull { it.label.trim().lowercase() == w }?.let { return it }
        // Shortest first: "Maps" before "Maps Go" when he says "map".
        val sorted = apps.sortedBy { it.label.length }
        sorted.firstOrNull { it.label.trim().lowercase().startsWith(w) }?.let { return it }
        return sorted.firstOrNull { it.label.lowercase().contains(w) }
    }
}
