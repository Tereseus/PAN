package dev.pan.app.ai

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File

/**
 * The phone's own loop (PhoneActionRunner) runs the exported model and gets the right actions, in
 * three languages (board 1153). Needs PAN_PHONE_MODEL_DIR (model.onnx, its data, tokenizer.json,
 * genai_config.json); skips without it.
 */
class PhoneActionRunnerTest {
    @Test
    fun rightActions() {
        val dir = System.getProperty("pan.phone.model.dir").orEmpty()
        assumeTrue("PAN_PHONE_MODEL_DIR not set", dir.isNotBlank() && File(dir, "model.onnx").exists())
        // The desktop runtime in the tests (1.18) is older than the phone's (1.30) and refuses the
        // exported model's opset: then this test cannot run here.
        val runner = try { PhoneActionRunner(File(dir)) } catch (e: ai.onnxruntime.OrtException) {
            assumeTrue("desktop onnxruntime too old for this model: ${e.message?.take(80)}", false); return
        }
        runner.use { r ->
            fun call(line: String): JSONObject {
                val out = r.generate(PhoneActionModel.PROMPT.format(line))
                return JSONObject(Regex("\\{.*\\}").find(out)!!.value)
            }
            val timer = call("set a timer for ten minutes")
            assertEquals("set_timer", timer.getString("a")); assertEquals(600, timer.getInt("seconds"))
            assertEquals("media", call("音楽を止めて").getString("a"))
            assertEquals("set_alarm", call("βάλε ξυπνητήρι στις επτά").getString("a"))
            assertEquals("none", call("what was the name of that film we watched last week").getString("a"))
        }
    }
}
