package dev.pan.app.ui.settings

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ModelCatalogTest {
    private fun row(id: String, name: String, source: String, maker: String? = null, pin: Double? = null, pout: Double? = null, ctx: Int? = null) =
        CatalogRow(id, name, source, maker, pin, pout, ctx, "Not tested by ΠAN yet.", null, null, true, null, "")

    private val rows = listOf(
        row("openrouter:x-ai/grok-4.7", "Grok 4.7", "openrouter", "x-ai", 3.0, 15.0, 256000),
        row("openrouter:meta/llama-5-70b@groq", "Llama 5 70B on Groq", "groq", "meta"),
        row("openrouter:meta/llama-5-70b@cerebras", "Llama 5 70B on Cerebras", "cerebras", "meta"),
        row("openrouter:deepseek/deepseek-v4.1-flash", "V4.1 Flash", "openrouter", "deepseek", 0.2, 0.8, 128000),
    )

    @Test fun searchNeedsEveryWordAnyCase() {
        assertEquals(listOf("Grok 4.7"), ModelCatalog.filter(rows, "GROK").map { it.name })
        assertEquals(listOf("Llama 5 70B on Groq"), ModelCatalog.filter(rows, "llama groq").map { it.name })
        assertEquals(2, ModelCatalog.filter(rows, "meta").size)
        assertTrue(ModelCatalog.filter(rows, "nothing here").isEmpty())
        assertEquals(rows, ModelCatalog.filter(rows, "  "))
    }

    @Test fun groupsInSourceOrder() {
        val g = ModelCatalog.grouped(rows)
        assertEquals(listOf("OpenRouter", "Cerebras, through OpenRouter", "Groq, through OpenRouter"), g.map { it.first })
        assertEquals(listOf("Grok 4.7", "V4.1 Flash"), g[0].second.map { it.name })
    }

    @Test fun detailLineSaysPriceAndContext() {
        assertEquals("$0.2 in, $0.8 out a million tokens · 128K context", ModelCatalog.detailLine(rows[3]))
        assertEquals("$3 in, $15 out a million tokens · 256K context", ModelCatalog.detailLine(rows[0]))
        assertEquals("", ModelCatalog.detailLine(rows[1]))
        assertEquals("Free", ModelCatalog.detailLine(row("a", "A", "openrouter", pin = 0.0, pout = 0.0)))
    }

    @Test fun readsTheHubRow() {
        val o = JSONObject("""{"id":"openrouter:x-ai/grok-4.7","name":"Grok 4.7","source":"openrouter","maker":"x-ai",
            "price_in":3,"price_out":15,"context":256000,"bench":{"right_pct":92,"whole_s":1.43},
            "bench_text":"Our test: 92% right, about 1.43 s an answer.","ready":false,"needs":"openrouter","note":"n"}""")
        val r = CatalogRow.from(o)
        assertEquals(92, r.rightPct)
        assertEquals(1.43, r.wholeS!!, 0.001)
        assertFalse(r.ready)
        assertEquals("openrouter", r.needs)
        val bare = CatalogRow.from(JSONObject("""{"id":"cli:codex","name":"Codex","source":"terminal","maker":null,"price_in":null,"price_out":null,"context":null,"bench":null,"ready":true}"""))
        assertNull(bare.maker)
        assertNull(bare.priceIn)
        assertNull(bare.rightPct)
        assertNull(bare.needs)
    }
}
