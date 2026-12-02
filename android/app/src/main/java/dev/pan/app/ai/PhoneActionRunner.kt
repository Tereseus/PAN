package dev.pan.app.ai

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import ai.onnxruntime.TensorInfo
import org.json.JSONObject
import java.io.File
import java.nio.LongBuffer

/**
 * Runs the phone's small model from its folder (model.onnx, its data, tokenizer.json,
 * genai_config.json): greedy, with the past keys and values fed back each step, to <|im_end|>.
 * No Android parts, so the desktop tests run it too (PhoneActionRunnerTest). Board 1153.
 */
class PhoneActionRunner(private val dir: File, threads: Int = 4) : AutoCloseable {
    private val env = OrtEnvironment.getEnvironment()
    private val tok = BpeTokenizer.load(File(dir, "tokenizer.json"))
    private val session: OrtSession = OrtSession.SessionOptions().use { o ->
        o.setIntraOpNumThreads(threads)
        o.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
        env.createSession(File(dir, "model.onnx").absolutePath, o)
    }

    fun generate(prompt: String, maxNew: Int = 64): String {
        val s = session; val t = tok
        val end = t.id("<|im_end|>") ?: -1
        val pastNames = s.inputNames.filter { it.startsWith("past_key_values.") }
        // The past's head count and size: the model leaves the size open (kv_cache_dim), so they come
        // from the builder's genai_config.json, with the model's own shape as the fallback.
        val dec = runCatching { JSONObject(File(dir, "genai_config.json").readText()).getJSONObject("model").getJSONObject("decoder") }.getOrNull()
        val first = (s.inputInfo.getValue(pastNames.first()).info as TensorInfo).shape
        val heads = dec?.optLong("num_key_value_heads", first[1]) ?: first[1]
        val headSize = dec?.optLong("head_size", first[3]) ?: first[3]
        var past: Map<String, OnnxTensor> = pastNames.associateWith {
            OnnxTensor.createTensor(env, java.nio.FloatBuffer.allocate(0), longArrayOf(1, heads, 0, headSize))
        }
        var ids = t.encode(prompt).map { it.toLong() }.toLongArray()
        var total = 0
        val out = ArrayList<Int>()
        try {
            for (step in 0 until maxNew) {
                val n = ids.size
                val feeds = HashMap<String, OnnxTensor>()
                feeds["input_ids"] = OnnxTensor.createTensor(env, LongBuffer.wrap(ids), longArrayOf(1, n.toLong()))
                if ("attention_mask" in s.inputNames) feeds["attention_mask"] = OnnxTensor.createTensor(env, LongBuffer.wrap(LongArray(total + n) { 1L }), longArrayOf(1, (total + n).toLong()))
                if ("position_ids" in s.inputNames) feeds["position_ids"] = OnnxTensor.createTensor(env, LongBuffer.wrap(LongArray(n) { (total + it).toLong() }), longArrayOf(1, n.toLong()))
                feeds.putAll(past)
                val res = s.run(feeds)
                feeds.forEach { (k, v) -> if (!k.startsWith("past_key_values.")) v.close() }
                past.values.forEach { it.close() }
                val logits = res.get("logits").get() as OnnxTensor
                val vocab = logits.info.shape[2].toInt()
                val buf = logits.floatBuffer
                val base = (n - 1) * vocab
                var best = 0; var bestV = Float.NEGATIVE_INFINITY
                for (i in 0 until vocab) { val v = buf.get(base + i); if (v > bestV) { bestV = v; best = i } }
                // present.N becomes past_key_values.N; the rest of the result is closed.
                val next = HashMap<String, OnnxTensor>()
                for (name in pastNames) next[name] = res.get(name.replace("past_key_values.", "present.")).get() as OnnxTensor
                res.filter { e -> !e.key.startsWith("present.") }.forEach { it.value.close() }
                past = next
                total += n
                if (best == end) break
                out.add(best)
                ids = longArrayOf(best.toLong())
            }
        } finally {
            past.values.forEach { runCatching { it.close() } }
        }
        return t.decode(out.toIntArray())
    }

    override fun close() { runCatching { session.close() } }
}
