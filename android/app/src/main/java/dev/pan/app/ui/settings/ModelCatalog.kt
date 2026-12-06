package dev.pan.app.ui.settings

import org.json.JSONObject
import java.util.Locale

/**
 * One row of the model picker (hub model-catalog.js, boards 1274 and 1238): every model the picker
 * can offer, from the person's own sign ins, the models on their hub and the ones it can download
 * from Ollama's library, OpenRouter, and the models OpenRouter runs on Cerebras's and Groq's chips.
 * Pure, so the list logic is tested off the phone (ModelCatalogTest).
 */
data class CatalogRow(
    val id: String,
    val name: String,
    val source: String,
    val maker: String?,
    val priceIn: Double?,
    val priceOut: Double?,
    val context: Int?,
    val benchText: String,
    val rightPct: Int?,
    val wholeS: Double?,
    val ready: Boolean,
    val needs: String?,
    val note: String,
    val sizeBytes: Long? = null,
    val fit: String? = null,
    val fitLine: String = "",
    val canSmart: Boolean = false,
    val pullName: String? = null,
    val about: String = "",
) {
    companion object {
        fun from(o: JSONObject): CatalogRow {
            val b = o.optJSONObject("bench")
            fun num(k: String) = if (o.has(k) && !o.isNull(k)) o.optDouble(k) else null
            fun str(k: String) = o.optString(k).takeIf { it.isNotBlank() && it != "null" }
            return CatalogRow(
                id = o.optString("id"),
                name = o.optString("name"),
                source = o.optString("source"),
                maker = str("maker"),
                priceIn = num("price_in"),
                priceOut = num("price_out"),
                context = if (o.has("context") && !o.isNull("context")) o.optInt("context") else null,
                benchText = o.optString("bench_text"),
                rightPct = b?.let { if (it.has("right_pct")) it.optInt("right_pct") else null },
                wholeS = b?.let { if (it.has("whole_s") && !it.isNull("whole_s")) it.optDouble("whole_s") else null },
                ready = o.optBoolean("ready"),
                needs = str("needs"),
                note = o.optString("note"),
                sizeBytes = if (o.has("size_bytes") && !o.isNull("size_bytes")) o.optLong("size_bytes") else null,
                fit = str("fit"),
                fitLine = o.optString("fit_line"),
                canSmart = o.optBoolean("can_smart"),
                pullName = str("pull_name"),
                about = o.optString("about"),
            )
        }
    }
}

/** What a tap on a row does. */
sealed class RowAction {
    /** Make it the smart model. */
    object Pick : RowAction()
    /** Download it to the hub (then pick it, when it is big enough to be the smart model). */
    data class Download(val name: String, val thenPick: Boolean) : RowAction()
    /** Connect OpenRouter first (from the phone, OpenRouterPhoneConnect). */
    object ConnectOpenRouter : RowAction()
    /** Nothing can be done from here; [why] says so in plain words. */
    data class None(val why: String) : RowAction()
}

object ModelCatalog {
    /** The heading each source shows under, in the order they show. */
    val SOURCE_TITLES = linkedMapOf(
        "terminal" to "Your sign ins",
        "local" to "Your own computers",
        "hub" to "On your hub",
        "openrouter" to "OpenRouter",
        "cerebras" to "Cerebras, through OpenRouter",
        "groq" to "Groq, through OpenRouter",
        "download" to "Download to your hub",
    )

    /** Rows where every word of [q] is in the name, id, maker or source (any case), in their order. */
    fun filter(rows: List<CatalogRow>, q: String): List<CatalogRow> {
        val words = q.lowercase().split(Regex("\\s+")).filter { it.isNotBlank() }
        if (words.isEmpty()) return rows
        return rows.filter { r ->
            val hay = "${r.name} ${r.id} ${r.maker.orEmpty()} ${r.source}".lowercase()
            words.all { hay.contains(it) }
        }
    }

    /** Rows under their source's heading, headings in SOURCE_TITLES order, unknown sources last. */
    fun grouped(rows: List<CatalogRow>): List<Pair<String, List<CatalogRow>>> {
        val by = rows.groupBy { it.source }
        val known = SOURCE_TITLES.mapNotNull { (k, title) -> by[k]?.let { title to it } }
        val other = by.filterKeys { it !in SOURCE_TITLES.keys }.map { (k, v) -> k to v }
        return known + other
    }

    /** What tapping [r] does, given the current pick. */
    fun action(r: CatalogRow, current: String): RowAction = when {
        r.id == current -> RowAction.None("This is your smart model now.")
        r.ready -> RowAction.Pick
        r.needs == "download" && r.pullName != null -> RowAction.Download(r.pullName, thenPick = r.canSmart)
        r.needs == "openrouter" -> RowAction.ConnectOpenRouter
        r.needs == "memory" || r.needs == "disk" -> RowAction.None(r.fitLine.ifBlank { "Your hub does not have room for it." })
        r.needs == "small" -> RowAction.None(r.note)
        r.needs == "signin" -> RowAction.None(r.note)
        else -> RowAction.None(r.note.ifBlank { "This one cannot be picked yet." })
    }

    /** The short line under a row that says what a tap will do, or why it cannot. */
    fun hint(r: CatalogRow, current: String): String = when (val a = action(r, current)) {
        is RowAction.Pick -> "Tap to use it"
        is RowAction.Download -> if (a.thenPick) "Tap to download it to your hub and use it" else "Tap to download it to your hub"
        is RowAction.ConnectOpenRouter -> "Tap to connect OpenRouter first"
        is RowAction.None -> a.why
    }

    /** "$0.20 in, $0.80 out a million tokens · 128K context", "About 5.2 GB. Fits your hub.", or what is known of it. */
    fun detailLine(r: CatalogRow): String {
        val parts = mutableListOf<String>()
        if (r.priceIn != null && r.priceOut != null) {
            parts += if (r.priceIn == 0.0 && r.priceOut == 0.0) "Free" else "$${money(r.priceIn)} in, $${money(r.priceOut)} out a million tokens"
        }
        r.context?.takeIf { it > 0 }?.let { parts += "${if (it >= 1000) "${it / 1000}K" else "$it"} context" }
        if (r.fitLine.isNotBlank() && r.source in setOf("hub", "download")) parts += r.fitLine
        return parts.joinToString(" · ")
    }

    /** The search box's empty line: what to type. */
    const val EMPTY_HINT = "Type a model's name or its maker, like Qwen, Llama, Grok, Groq, DeepSeek or Claude. " +
        "You get the ones you can use from your sign ins, the ones on your hub or that it can download, and the cloud ones."

    private fun money(v: Double): String = when {
        v >= 10 -> String.format(Locale.ROOT, "%.0f", v)
        v >= 1 -> String.format(Locale.ROOT, "%.2f", v).trimEnd('0').trimEnd('.')
        else -> String.format(Locale.ROOT, "%.3f", v).trimEnd('0').let { if (it.endsWith(".")) it + "0" else it }
    }
}
