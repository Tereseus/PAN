package dev.pan.app.ui.settings

import org.json.JSONObject
import java.util.Locale

/**
 * One row of the smart model catalog (hub model-catalog.js, board 1274): every model the picker can
 * offer, from the person's own sign ins and computers, OpenRouter, and the models OpenRouter runs on
 * Cerebras's and Groq's chips. Pure, so the list logic is tested off the phone (ModelCatalogTest).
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
) {
    companion object {
        fun from(o: JSONObject): CatalogRow {
            val b = o.optJSONObject("bench")
            fun num(k: String) = if (o.has(k) && !o.isNull(k)) o.optDouble(k) else null
            return CatalogRow(
                id = o.optString("id"),
                name = o.optString("name"),
                source = o.optString("source"),
                maker = o.optString("maker").takeIf { it.isNotBlank() && it != "null" },
                priceIn = num("price_in"),
                priceOut = num("price_out"),
                context = if (o.has("context") && !o.isNull("context")) o.optInt("context") else null,
                benchText = o.optString("bench_text"),
                rightPct = b?.let { if (it.has("right_pct")) it.optInt("right_pct") else null },
                wholeS = b?.let { if (it.has("whole_s") && !it.isNull("whole_s")) it.optDouble("whole_s") else null },
                ready = o.optBoolean("ready"),
                needs = o.optString("needs").takeIf { it.isNotBlank() && it != "null" },
                note = o.optString("note"),
            )
        }
    }
}

object ModelCatalog {
    /** The heading each source shows under, in the order they show. */
    val SOURCE_TITLES = linkedMapOf(
        "terminal" to "Your sign ins",
        "local" to "Your own computers",
        "openrouter" to "OpenRouter",
        "cerebras" to "Cerebras, through OpenRouter",
        "groq" to "Groq, through OpenRouter",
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

    /** "$0.20 in, $0.80 out a million tokens · 128K context", or what is known of it. */
    fun detailLine(r: CatalogRow): String {
        val parts = mutableListOf<String>()
        if (r.priceIn != null && r.priceOut != null) {
            parts += if (r.priceIn == 0.0 && r.priceOut == 0.0) "Free" else "$${money(r.priceIn)} in, $${money(r.priceOut)} out a million tokens"
        }
        r.context?.takeIf { it > 0 }?.let { parts += "${if (it >= 1000) "${it / 1000}K" else "$it"} context" }
        return parts.joinToString(" · ")
    }

    private fun money(v: Double): String = when {
        v >= 10 -> String.format(Locale.ROOT, "%.0f", v)
        v >= 1 -> String.format(Locale.ROOT, "%.2f", v).trimEnd('0').trimEnd('.')
        else -> String.format(Locale.ROOT, "%.3f", v).trimEnd('0').let { if (it.endsWith(".")) it + "0" else it }
    }
}
