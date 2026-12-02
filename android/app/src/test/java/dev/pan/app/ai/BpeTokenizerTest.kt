package dev.pan.app.ai

import org.json.JSONArray
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File

/**
 * The phone's BPE gives the same ids as Qwen's own tokenizer, in several languages and with the
 * chat's special tokens (board 1153). Needs PAN_TOKENIZER_DIR with tokenizer.json and ref.json
 * ([{text, ids}] from the tokenizers library); skips without it.
 */
class BpeTokenizerTest {
    @Test
    fun sameIdsAsQwen() {
        val dir = System.getProperty("pan.tokenizer.dir").orEmpty()
        assumeTrue("PAN_TOKENIZER_DIR not set", dir.isNotBlank() && File(dir, "ref.json").exists())
        val tok = BpeTokenizer.load(File(dir, "tokenizer.json"))
        val ref = JSONArray(File(dir, "ref.json").readText())
        for (i in 0 until ref.length()) {
            val r = ref.getJSONObject(i)
            val want = r.getJSONArray("ids").let { a -> IntArray(a.length()) { a.getInt(it) } }
            val text = r.getString("text")
            assertArrayEquals("ids for: $text", want, tok.encode(text))
            assertEquals("round trip for: $text", text, tok.decode(want))
        }
    }
}
