package dev.pan.app.ui.settings

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The model picker's list logic (ModelCatalog.kt): groups, what a tap does, and the fit line. */
class ModelPickerTest {
    private fun row(json: String) = CatalogRow.from(JSONObject(json))

    private val sonnet = row("""{"id":"anthropic:claude-sonnet-5-5","name":"Claude Sonnet","source":"terminal","ready":true,"bench_text":"Our test: 20 of 20 right."}""")
    private val codexAdd = row("""{"id":"add:codex","name":"ChatGPT","source":"terminal","ready":false,"needs":"signin","note":"Install OpenAI's Codex on your hub computer and sign in."}""")
    private val hubSmall = row("""{"id":"ollama:qwen3:8b","name":"qwen3:8b","source":"hub","ready":false,"needs":"small","size_bytes":5200000000,"fit":"fits",
        "fit_line":"About 5.2 GB. Fits your hub.","can_smart":false,"note":"On your hub for its own jobs. The smart model needs one of 12 GB or more."}""")
    private val dl30 = row("""{"id":"pull:qwen3:30b","name":"qwen3:30b","source":"download","maker":"qwen3","ready":false,"needs":"download","size_bytes":19500000000,
        "fit":"slow","fit_line":"About 20 GB. It fits, but your hub will run it slowly.","can_smart":true,"pull_name":"qwen3:30b","about":"Qwen3 models."}""")
    private val dl8 = row("""{"id":"pull:llama3.1:8b","name":"llama3.1:8b","source":"download","ready":false,"needs":"download","fit":"fits",
        "fit_line":"About 5.2 GB. Fits your hub.","can_smart":false,"pull_name":"llama3.1:8b"}""")
    private val dl235 = row("""{"id":"pull:qwen3:235b","name":"qwen3:235b","source":"download","ready":false,"needs":"memory","fit":"too_big",
        "fit_line":"Not enough memory on your hub: it needs about 153 GB and the hub has 29 GB.","can_smart":true,"pull_name":"qwen3:235b"}""")
    private val grokCloud = row("""{"id":"openrouter:x-ai/grok-4.7","name":"Grok 4.7","source":"openrouter","ready":false,"needs":"openrouter","price_in":2,"price_out":6,"context":500000}""")
    private val groqChip = row("""{"id":"openrouter:meta/llama-5-70b@groq","name":"Llama 5 70B on Groq","source":"groq","ready":true}""")

    @Test fun groupsShowHisOwnFirstAndDownloadsLast() {
        val g = ModelCatalog.grouped(listOf(dl30, grokCloud, hubSmall, sonnet, groqChip))
        assertEquals(listOf("Your sign ins", "On your hub", "OpenRouter", "Groq, through OpenRouter", "Download to your hub"), g.map { it.first })
    }

    @Test fun aTapDoesWhatTheRowSays() {
        assertEquals(RowAction.Pick, ModelCatalog.action(groqChip, current = "anthropic:claude-sonnet-5-5"))
        assertEquals(RowAction.None("This is your smart model now."), ModelCatalog.action(sonnet, current = "anthropic:claude-sonnet-5-5"))
        // Big enough to be the smart model: download, then use it. Small: download only.
        assertEquals(RowAction.Download("qwen3:30b", thenPick = true), ModelCatalog.action(dl30, ""))
        assertEquals(RowAction.Download("llama3.1:8b", thenPick = false), ModelCatalog.action(dl8, ""))
        assertEquals(RowAction.ConnectOpenRouter, ModelCatalog.action(grokCloud, ""))
        // Cannot be used: why, in plain words, never a dead tap.
        val tooBig = ModelCatalog.action(dl235, "")
        assertTrue(tooBig is RowAction.None && tooBig.why.startsWith("Not enough memory on your hub"))
        assertEquals(RowAction.None(hubSmall.note), ModelCatalog.action(hubSmall, ""))
        assertEquals(RowAction.None(codexAdd.note), ModelCatalog.action(codexAdd, ""))
    }

    @Test fun eachRowSaysWhatATapWillDo() {
        assertEquals("Tap to download it to your hub and use it", ModelCatalog.hint(dl30, ""))
        assertEquals("Tap to download it to your hub", ModelCatalog.hint(dl8, ""))
        assertEquals("Tap to connect OpenRouter first", ModelCatalog.hint(grokCloud, ""))
        assertEquals("Tap to use it", ModelCatalog.hint(groqChip, ""))
    }

    @Test fun hubRowsSayTheirSizeAndFitCloudRowsTheirPrice() {
        assertEquals("About 20 GB. It fits, but your hub will run it slowly.", ModelCatalog.detailLine(dl30))
        assertEquals("$2 in, $6 out a million tokens · 500K context", ModelCatalog.detailLine(grokCloud))
        assertEquals("", ModelCatalog.detailLine(sonnet))
    }

    @Test fun searchFindsDownloadsByTheirMaker() {
        val all = listOf(sonnet, hubSmall, dl30, dl8, grokCloud)
        assertEquals(listOf("qwen3:8b", "qwen3:30b"), ModelCatalog.filter(all, "QWEN").map { it.name })
        assertEquals(listOf("qwen3:30b"), ModelCatalog.filter(all, "qwen 30b").map { it.name })
    }

    @Test fun readsTheNewFields() {
        assertEquals(19_500_000_000L, dl30.sizeBytes)
        assertEquals("slow", dl30.fit)
        assertTrue(dl30.canSmart)
        assertEquals("qwen3:30b", dl30.pullName)
        assertEquals("Qwen3 models.", dl30.about)
        assertEquals(null, sonnet.pullName)
    }

    @Test fun theConnectReadsTheCodeFromTheWayBack() {
        assertEquals("abc" to "n1", OpenRouterPhoneConnect.codeFrom("GET /api/v1/setup/smart-model/openrouter/callback?nonce=n1&code=abc HTTP/1.1"))
        assertEquals("a b" to "n2", OpenRouterPhoneConnect.codeFrom("GET /x?code=a%20b&nonce=n2 HTTP/1.1"))
        assertEquals(null, OpenRouterPhoneConnect.codeFrom("GET /favicon.ico HTTP/1.1"))
        assertEquals(null, OpenRouterPhoneConnect.codeFrom("GET /x?nonce=n1 HTTP/1.1"))
        assertEquals(null, OpenRouterPhoneConnect.codeFrom(""))
    }
}
