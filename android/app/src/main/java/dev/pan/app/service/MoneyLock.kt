package dev.pan.app.service

import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.net.Uri
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap

/**
 * The money lock (board 1389, the owner Dec 11 2026: "Like Charles Schwab or Chase, they should never
 * be able to be accessed ... we can just entirely block them through PAN"). ΠAN never opens, reads,
 * taps, types into or hands on the screen of a bank, broker, payment, crypto, wallet, password or
 * authenticator app, nor a money website in a browser. No setting turns it off; a person who changes
 * their own ΠAN's code changes it at their own risk.
 *
 * What kind of app it is, by the app's ID (its package name), in this order:
 *  1. the list shipped with the app (assets/money-lock.json, built from Wikidata and a hand list);
 *  2. an app that pays by tapping the phone (an NFC card service);
 *  3. its Play Store category: FINANCE is locked. Looked up once per app and kept;
 *  4. otherwise, when it cannot tell (no Play listing, no internet yet): reading or tapping it is
 *     locked, only opening it is allowed. Preinstalled apps without a listing (Settings, the
 *     launcher) count as plain.
 * A browser's page is judged by the address in its address bar, against the same list's websites.
 * A browser whose address cannot be seen is locked too. The phone's own notification shade
 * (System UI) is never read: other apps' messages, codes and balances sit there.
 *
 * Every way ΠAN reaches a screen calls [screen] or [app]: the accessibility service, ΠAN's shell
 * (ShellPhone, ShellClient), the app's own open_app, notifications (MessageListener) and the
 * assistant gesture (AssistScreen). The pure parts are tested in MoneyLockTest.
 */
object MoneyLock {
    private const val TAG = "PanMoneyLock"
    private const val PREFS = "money_lock"
    private const val KEEP_KNOWN_MS = 30L * 24 * 3600_000
    private const val KEEP_UNKNOWN_MS = 3L * 24 * 3600_000

    enum class Kind { MONEY, PLAIN, UNKNOWN }

    /** locked: ΠAN must not use it. why: the plain words ΠAN says. */
    data class Verdict(val locked: Boolean, val why: String = "")

    private val OPEN = Verdict(false)
    val SYSTEM_UI = setOf("com.android.systemui")
    /** The address bar of the common browsers, by its view id. */
    private val ADDRESS_IDS = listOf("url_bar", "mozac_browser_toolbar_url_view", "url_field", "location_bar_edit_text",
        "search_src_text", "url", "address_bar_edit_text", "omnibox_text", "toolbar_url", "location_bar")

    @Volatile private var lists: Pair<Set<String>, Set<String>>? = null   // packages, websites
    private val kinds = ConcurrentHashMap<String, Kind>()
    private val looking = ConcurrentHashMap.newKeySet<String>()

    // ── pure ────────────────────────────────────────────────────────────────

    /** The Play Store category in a listing page, as Google marks it ("FINANCE"), or null. */
    fun categoryOf(page: String): String? =
        Regex("\"applicationCategory\"\\s*:\\s*\"([A-Z_]+)\"").find(page)?.groupValues?.get(1)

    /** The site an address bar shows: "https://www.chase.com/x" or "chase.com" gives chase.com. */
    fun hostOf(shown: String): String? {
        val t = shown.trim().lowercase()
        if (t.isEmpty() || t.contains(' ')) return null
        val bare = t.substringAfter("://").substringBefore('/').substringBefore('?').substringBefore('#')
            .substringAfterLast('@').substringBefore(':').removePrefix("www.").trimEnd('.')
        return bare.takeIf { it.contains('.') && Regex("^[a-z0-9.-]+$").matches(it) }
    }

    /** Is this site on the list, itself or as a part of a listed site (secure.chase.com is chase.com)? */
    fun siteLocked(host: String?, sites: Set<String>): Boolean {
        var h = host?.lowercase()?.removePrefix("www.") ?: return false
        while (h.contains('.')) {
            if (h in sites) return true
            h = h.substringAfter('.')
        }
        return false
    }

    /** The verdict for an app of this kind. justOpen: only bringing it to the front, nothing read. */
    fun verdictFor(kind: Kind, label: String, justOpen: Boolean): Verdict = when (kind) {
        Kind.MONEY -> Verdict(true, "$label is a money app, and ΠAN never opens or uses money apps. You do that one yourself.")
        Kind.UNKNOWN -> if (justOpen) OPEN else Verdict(true, "ΠAN can't tell yet what kind of app $label is, so it doesn't read or touch it.")
        Kind.PLAIN -> OPEN
    }

    /** A screen read (the JSON the accessibility service or the shell returns): package and element ids. */
    fun addressOn(read: JSONObject): String? {
        val els = read.optJSONArray("elements") ?: JSONArray()
        for (i in 0 until els.length()) {
            val e = els.optJSONObject(i) ?: continue
            val id = e.optString("id").substringAfter(":id/", "")
            if (id.isNotEmpty() && ADDRESS_IDS.any { id == it }) hostOf(e.optString("text"))?.let { return it }
        }
        return null
    }

    // ── the phone ───────────────────────────────────────────────────────────

    private fun load(ctx: Context): Pair<Set<String>, Set<String>> {
        lists?.let { return it }
        val l = runCatching {
            val j = JSONObject(ctx.assets.open("money-lock.json").bufferedReader().use { it.readText() })
            fun set(k: String) = (j.optJSONArray(k) ?: JSONArray()).let { a -> (0 until a.length()).map { a.getString(it).lowercase() }.toSet() }
            set("packages") to set("websites")
        }.getOrElse { Log.w(TAG, "no list: ${it.message}"); emptySet<String>() to emptySet() }
        lists = l
        return l
    }

    fun label(ctx: Context, pkg: String): String = runCatching {
        ctx.packageManager.getApplicationLabel(ctx.packageManager.getApplicationInfo(pkg, 0)).toString()
    }.getOrDefault(pkg)

    private fun isSystem(ctx: Context, pkg: String) = runCatching {
        (ctx.packageManager.getApplicationInfo(pkg, 0).flags and (ApplicationInfo.FLAG_SYSTEM or ApplicationInfo.FLAG_UPDATED_SYSTEM_APP)) != 0
    }.getOrDefault(false)

    /** Pays by holding the phone to a reader: it has a card emulation service. */
    private fun paysByTap(ctx: Context, pkg: String) = runCatching {
        ctx.packageManager.queryIntentServices(Intent("android.nfc.cardemulation.action.HOST_APDU_SERVICE").setPackage(pkg), 0).isNotEmpty()
    }.getOrDefault(false)

    /** Is this package a web browser (it opens any https link)? */
    fun isBrowser(ctx: Context, pkg: String) = runCatching {
        ctx.packageManager.queryIntentActivities(Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com")).setPackage(pkg), 0).isNotEmpty()
    }.getOrDefault(false)

    /** What kind of app, from what is known now; null when it still needs the Play Store. Never blocks. */
    private fun known(ctx: Context, pkg: String): Kind? {
        if (pkg.isEmpty()) return Kind.UNKNOWN
        if (pkg == ctx.packageName) return Kind.PLAIN
        kinds[pkg]?.let { return it }
        if (pkg.lowercase() in load(ctx).first || paysByTap(ctx, pkg)) return Kind.MONEY.also { kinds[pkg] = it }
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val saved = p.getString(pkg, null)
        if (saved != null) {
            val (k, at) = saved.split('|').let { (it.getOrNull(0) ?: "") to (it.getOrNull(1)?.toLongOrNull() ?: 0L) }
            val kind = runCatching { Kind.valueOf(k) }.getOrNull()
            val keep = if (kind == Kind.UNKNOWN) KEEP_UNKNOWN_MS else KEEP_KNOWN_MS
            if (kind != null && System.currentTimeMillis() - at < keep) return kind.also { kinds[pkg] = it }
        }
        return null
    }

    /** The Play Store's word on this app. Network: never on the main thread. */
    private fun lookUp(ctx: Context, pkg: String): Kind {
        val kind = try {
            val c = URL("https://play.google.com/store/apps/details?id=${Uri.encode(pkg)}&hl=en").openConnection() as HttpURLConnection
            c.connectTimeout = 4000; c.readTimeout = 6000
            c.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14)")
            val code = c.responseCode
            val k = when (code) {
                200 -> when (categoryOf(c.inputStream.bufferedReader().use { it.readText() })) {
                    "FINANCE" -> Kind.MONEY
                    null -> Kind.UNKNOWN
                    else -> Kind.PLAIN
                }
                // No listing: a preinstalled part of the phone is plain; anything else stays unknown.
                404 -> if (isSystem(ctx, pkg)) Kind.PLAIN else Kind.UNKNOWN
                else -> null
            }
            c.disconnect()
            k
        } catch (e: Exception) { null }
        if (kind == null) return if (isSystem(ctx, pkg)) Kind.PLAIN else Kind.UNKNOWN   // offline: ask again next time
        kinds[pkg] = kind
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(pkg, "${kind.name}|${System.currentTimeMillis()}").apply()
        Log.i(TAG, "$pkg is ${kind.name.lowercase()}")
        return kind
    }

    /** The kind of an app, asking the Play Store if needed (blocking: call from a background thread). */
    fun kindOf(ctx: Context, pkg: String): Kind = known(ctx, pkg) ?: lookUp(ctx, pkg)

    /** The kind from what is known now, never waiting; an unknown app is looked up in the background. */
    fun kindNow(ctx: Context, pkg: String): Kind = known(ctx, pkg) ?: run {
        if (looking.add(pkg)) Thread { try { lookUp(ctx.applicationContext, pkg) } finally { looking.remove(pkg) } }.apply { isDaemon = true }.start()
        Kind.UNKNOWN
    }

    /** May ΠAN use this app? justOpen: only bring it to the front. Blocking: background threads only. */
    fun app(ctx: Context, pkg: String, justOpen: Boolean = false): Verdict {
        if (pkg in SYSTEM_UI) return if (justOpen) OPEN else Verdict(true, "ΠAN doesn't read the notification shade: other apps' messages and codes are there.")
        return verdictFor(kindOf(ctx, pkg), label(ctx, pkg), justOpen).also { if (it.locked) Log.i(TAG, "locked: $pkg") }
    }

    /**
     * May ΠAN read or act on this screen? read: what the accessibility service or the shell read
     * (package and elements). other: packages of any other app windows on the same screen.
     */
    fun screen(ctx: Context, read: JSONObject, other: Collection<String> = emptyList()): Verdict {
        val pkg = read.optString("package")
        for (p in (listOf(pkg) + other).distinct().filter { it.isNotEmpty() }) {
            val v = app(ctx, p)
            if (v.locked) return v
        }
        if (pkg.isNotEmpty() && isBrowser(ctx, pkg)) {
            val host = addressOn(read) ?: return Verdict(true, "ΠAN can't see which website ${label(ctx, pkg)} is showing, so it doesn't read or touch it.")
            if (siteLocked(host, load(ctx).second)) return Verdict(true, "$host is a money website, and ΠAN never uses those. You do that one yourself.")
        }
        return OPEN
    }

    /** Is this web address (a host or a whole link) a money website? */
    fun site(ctx: Context, address: String): Boolean = siteLocked(hostOf(address), load(ctx).second)

    /** A link ΠAN would open: a money website, or an app that takes it which is a money app. */
    fun link(ctx: Context, uri: String, pkg: String = ""): Verdict {
        val u = runCatching { Uri.parse(uri) }.getOrNull() ?: return Verdict(true, "That link can't be read.")
        u.host?.let { h -> if (siteLocked(hostOf(h), load(ctx).second)) return Verdict(true, "$h is a money website, and ΠAN never uses those.") }
        val takers = runCatching {
            ctx.packageManager.queryIntentActivities(Intent(Intent.ACTION_VIEW, u).apply { if (pkg.isNotEmpty()) setPackage(pkg) }, 0)
                .map { it.activityInfo.packageName }.distinct()
        }.getOrDefault(emptyList())
        for (p in takers) { val v = app(ctx, p, justOpen = true); if (v.locked) return v }
        return OPEN
    }

    /** The error a command returns when the lock says no; the same shape every screen command uses. */
    fun refusal(v: Verdict): JSONObject = JSONObject().put("ok", false).put("locked", true).put("error", v.why)
}
