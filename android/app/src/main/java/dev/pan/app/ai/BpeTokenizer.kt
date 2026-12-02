package dev.pan.app.ai

import org.json.JSONObject
import java.io.File
import java.text.Normalizer

/**
 * Byte-level BPE, the kind Qwen uses (tokenizer.json from the model folder). For the phone's own
 * small model (PhoneActionModel, board 1153): turns a line into token ids and ids back into text.
 * Special tokens (<|im_start|>, <|im_end|>) are matched whole before anything else.
 */
class BpeTokenizer(json: JSONObject) {
    private val vocab = HashMap<String, Int>(160_000)
    private val idToToken = HashMap<Int, String>(160_000)
    private val ranks = HashMap<String, Int>(160_000)
    private val special = LinkedHashMap<String, Int>()
    private val cache = HashMap<String, IntArray>()

    init {
        val model = json.getJSONObject("model")
        val v = model.getJSONObject("vocab")
        for (k in v.keys()) { val id = v.getInt(k); vocab[k] = id; idToToken[id] = k }
        val merges = model.getJSONArray("merges")
        for (i in 0 until merges.length()) {
            val m = merges.get(i)
            val pair = if (m is String) m else (m as org.json.JSONArray).let { "${it.getString(0)} ${it.getString(1)}" }
            ranks[pair] = i
        }
        json.optJSONArray("added_tokens")?.let { a ->
            for (i in 0 until a.length()) {
                val t = a.getJSONObject(i)
                val c = t.getString("content"); val id = t.getInt("id")
                idToToken[id] = c
                if (t.optBoolean("special", false) || c.startsWith("<|")) special[c] = id
            }
        }
    }

    fun id(token: String): Int? = special[token] ?: vocab[token]

    fun encode(text: String): IntArray {
        val out = ArrayList<Int>()
        var rest = text
        while (rest.isNotEmpty()) {
            // The nearest special token, if any; the text before it is ordinary.
            var at = -1; var hit: String? = null
            for (s in special.keys) { val i = rest.indexOf(s); if (i >= 0 && (at < 0 || i < at)) { at = i; hit = s } }
            val plain = if (at < 0) rest else rest.substring(0, at)
            if (plain.isNotEmpty()) encodePlain(plain, out)
            if (hit == null) break
            out.add(special.getValue(hit))
            rest = rest.substring(at + hit.length)
        }
        return out.toIntArray()
    }

    private fun encodePlain(text: String, out: MutableList<Int>) {
        val norm = Normalizer.normalize(text, Normalizer.Form.NFC)
        val m = PRE.matcher(norm)
        while (m.find()) {
            val piece = m.group()
            val word = StringBuilder()
            for (b in piece.toByteArray(Charsets.UTF_8)) word.append(BYTE_TO_CHAR[b.toInt() and 0xff])
            for (id in bpe(word.toString())) out.add(id)
        }
    }

    private fun bpe(word: String): IntArray {
        cache[word]?.let { return it }
        var parts = word.map { it.toString() }.toMutableList()
        while (parts.size > 1) {
            var best = -1; var bestRank = Int.MAX_VALUE
            for (i in 0 until parts.size - 1) {
                val r = ranks["${parts[i]} ${parts[i + 1]}"] ?: continue
                if (r < bestRank) { bestRank = r; best = i }
            }
            if (best < 0) break
            val merged = parts[best] + parts[best + 1]
            val next = ArrayList<String>(parts.size - 1)
            var i = 0
            while (i < parts.size) {
                if (i < parts.size - 1 && parts[i] == parts[best] && parts[i + 1] == parts[best + 1]) { next.add(merged); i += 2 }
                else { next.add(parts[i]); i++ }
            }
            parts = next
        }
        val ids = parts.map { vocab[it] ?: 0 }.toIntArray()
        if (cache.size < 5000) cache[word] = ids
        return ids
    }

    fun decode(ids: IntArray): String {
        val bytes = java.io.ByteArrayOutputStream()
        for (id in ids) {
            val t = idToToken[id] ?: continue
            if (special.containsKey(t)) { bytes.write(t.toByteArray(Charsets.UTF_8)); continue }
            for (c in t) { val b = CHAR_TO_BYTE[c]; if (b != null) bytes.write(b) else bytes.write(c.toString().toByteArray(Charsets.UTF_8)) }
        }
        return bytes.toString(Charsets.UTF_8.name())
    }

    companion object {
        /** Qwen's pre-tokenizer split (tokenizer.json, pre_tokenizer Split). */
        private val PRE = java.util.regex.Pattern.compile(
            "(?i:'s|'t|'re|'ve|'m|'ll|'d)|[^\\r\\n\\p{L}\\p{N}]?\\p{L}+|\\p{N}| ?[^\\s\\p{L}\\p{N}]+[\\r\\n]*|\\s*[\\r\\n]+|\\s+(?!\\S)|\\s+"
        )

        /** GPT-2's byte to printable character table, as byte-level BPE uses it. */
        private val BYTE_TO_CHAR: CharArray
        private val CHAR_TO_BYTE: HashMap<Char, Int>

        init {
            val bs = ArrayList<Int>()
            bs.addAll('!'.code..'~'.code); bs.addAll('¡'.code..'¬'.code); bs.addAll('®'.code..'ÿ'.code)
            val cs = ArrayList(bs)
            var n = 0
            for (b in 0..255) if (b !in bs) { bs.add(b); cs.add(256 + n); n++ }
            BYTE_TO_CHAR = CharArray(256)
            CHAR_TO_BYTE = HashMap()
            for (i in bs.indices) { BYTE_TO_CHAR[bs[i]] = cs[i].toChar(); CHAR_TO_BYTE[cs[i].toChar()] = bs[i] }
        }

        fun load(file: File): BpeTokenizer = BpeTokenizer(JSONObject(file.readText()))
    }
}
