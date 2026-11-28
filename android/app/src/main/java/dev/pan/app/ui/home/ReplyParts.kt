package dev.pan.app.ui.home

import java.util.Locale

/**
 * A tapped reply, named by where each part ran (app 0.5.71, the owner Nov 28: "Phone, Hub, Cloud";
 * "first word after" meant nothing to him). Rows, in order: how long he waited in all, Phone (time
 * on this phone), Hub (time on the hub), the model row ("Hub: Gemma, tuned", "Cloud: Claude"),
 * Speaking (the pauses between pieces), Why, and ΠAN's read then.
 *
 * The hub sends `tier` and `model_tier_label` with a turn's parts from Nov 28 on; older hubs and
 * older lines do not, so the tier is worked out from the model id when it is missing.
 */
internal data class TurnTimes(
    val stopMs: Long? = null, val upMs: Long? = null, val backMs: Long? = null,
    val firstMs: Long? = null, val doneMs: Long? = null,
    val hubMs: Long? = null, val hearMs: Long? = null, val checksMs: Long? = null,
    val modelFirstMs: Long? = null, val modelWholeMs: Long? = null,
    val model: String? = null, val modelId: String? = null,
    val tier: String? = null, val tierLabel: String? = null,
    val why: String? = null, val speakPauseMs: Long? = null, val speakPauseMaxMs: Long? = null,
    val read: String? = null,
)

internal object ReplyParts {
    fun secs(ms: Long): String = String.format(Locale.US, "%.1f s", ms / 1000.0)

    /** Where a model ran, from its id: "hub", "cloud", or null when the id does not say. */
    fun tierOf(modelId: String?): String? {
        val m = modelId?.trim()?.lowercase(Locale.US).orEmpty()
        if (m.isEmpty()) return null
        if (m.startsWith("phone:") || m.startsWith("device:")) return "phone"
        if (m.startsWith("ollama:") || m.startsWith("reader:")) return "hub"
        val cloud = listOf("anthropic:", "sdk:", "cli:", "openrouter", "cerebras", "gemini", "openai:")
        if (cloud.any { m.startsWith(it) } || listOf("claude", "haiku", "sonnet", "opus", "openrouter").any { m.contains(it) }) return "cloud"
        return null
    }

    fun tierWord(tier: String?): String? = when (tier?.trim()?.lowercase(Locale.US)) {
        "phone" -> "Phone"
        "hub" -> "Hub"
        "cloud" -> "Cloud"
        else -> null
    }

    /** The model row's name: the hub's own label, else "Hub: name" / "Cloud: name" worked out here. */
    fun modelLabel(t: TurnTimes): String? {
        t.tierLabel?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
        // The hub's plain names say "(on your computer)"; the tier word already says where.
        val name = (t.model?.takeIf { it.isNotBlank() }
            ?: t.modelId?.takeIf { it.isNotBlank() }?.substringAfter(':')?.removeSuffix(":latest"))
            ?.replace(" (on your computer)", "")?.trim()
        val where = tierWord(t.tier) ?: tierWord(tierOf(t.modelId))
        return when {
            where != null && name != null -> "$where: $name"
            name != null -> "Model: $name"
            else -> null
        }
    }

    fun rows(t: TurnTimes): List<String> {
        val out = mutableListOf<String>()
        val stop = t.stopMs ?: 0L
        t.firstMs?.let { first ->
            out += "You waited " + secs(stop + first) + " after you stopped" +
                (t.doneMs?.let { ". The whole reply took " + secs(stop + it) } ?: "")
        }
        val phoneBits = listOfNotNull(
            t.stopMs?.let { "hearing you stop " + secs(it) },
            t.upMs?.let { "sending your words " + secs(it) },
            t.backMs?.let { "the way back " + secs(it) },
        )
        if (phoneBits.isNotEmpty()) {
            out += "Phone " + secs((t.stopMs ?: 0L) + (t.upMs ?: 0L) + (t.backMs ?: 0L)) + ": " + phoneBits.joinToString(", ")
        }
        t.hubMs?.let { hub ->
            val bits = listOfNotNull(t.hearMs?.let { "hearing you again " + secs(it) }, t.checksMs?.let { "checks " + secs(it) })
            out += "Hub " + secs(hub) + if (bits.isNotEmpty()) ": " + bits.joinToString(", ") else ""
        }
        val label = modelLabel(t)
        val times = listOfNotNull(
            t.modelFirstMs?.let { secs(it) + " to start talking" },
            t.modelWholeMs?.let { secs(it) + " in all" },
        )
        if (label != null || times.isNotEmpty()) {
            out += (label ?: "Model") + if (times.isNotEmpty()) ". " + times.joinToString(", ") else ""
        }
        t.speakPauseMs?.let { total ->
            out += if (total < 100L) "Speaking: no pauses" else "Speaking: " + secs(total) + " of pauses" +
                (t.speakPauseMaxMs?.takeIf { it >= 300L }?.let { ", the longest " + secs(it) } ?: "")
        }
        t.why?.trim()?.takeIf { it.isNotEmpty() }?.let { out += "Why: $it" }
        t.read?.trim()?.takeIf { it.isNotEmpty() }?.let { out += "ΠAN's read then: $it" }
        return out
    }

    /** Lines from before the hub sent its parts (app 0.5.69 and older): the same plain words. */
    fun olderRows(
        firstMs: Long?, doneMs: Long?, asrMs: Long?, modelStartMs: Long?, hubOutMs: Long?,
        path: String?, modelId: String?, interp: String?, read: String?,
    ): List<String> {
        val out = mutableListOf<String>()
        firstMs?.let { out += "You waited " + secs(it) + (doneMs?.let { d -> ". The whole reply took " + secs(d) } ?: "") }
        val hub = listOfNotNull(
            asrMs?.let { "hearing you " + secs(it) },
            modelStartMs?.let { "the model began after " + secs(it) },
            hubOutMs?.let { "sent to this phone after " + secs(it) },
        )
        if (hub.isNotEmpty()) out += "Hub: " + hub.joinToString(", ")
        if (firstMs != null && hubOutMs != null && firstMs > hubOutMs) out += "Phone and the way back: " + secs(firstMs - hubOutMs)
        val where = tierWord(tierOf(modelId))
        val who = if (interp == "phone") "Phone: translated here" else when (path.orEmpty()) {
            "" -> if (modelId != null) (where ?: "Hub") + ": the voice model" else null
            "world" -> (where ?: "Cloud") + ": the bigger model. Why: a question that needs knowledge"
            "self" -> (where ?: "Cloud") + ": the bigger model. Why: a question about ΠAN or you"
            "reread" -> (where ?: "Cloud") + ": the bigger model. Why: it read the talk again"
            "tool" -> (where ?: "Cloud") + ": the bigger model. Why: live data"
            "think" -> (where ?: "Cloud") + ": the bigger model. Why: the voice model handed it up"
            "search" -> (where ?: "Cloud") + ": the bigger model, helping find a word"
            "translate" -> "Translation"
            else -> (where ?: "Cloud") + ": the bigger model"
        }
        who?.let { out += it }
        read?.trim()?.takeIf { it.isNotEmpty() }?.let { out += "ΠAN's read then: $it" }
        return out
    }

    /** The rows for a stored reply's detail JSON. */
    fun fromDetail(d: org.json.JSONObject): List<String> {
        fun ms(o: org.json.JSONObject?, key: String) = o?.let { if (it.has(key)) it.optLong(key, -1L).takeIf { v -> v >= 0 } else null }
        fun str(o: org.json.JSONObject?, key: String) = o?.optString(key, "")?.takeIf { it.isNotBlank() && it != "null" }
        val parts = d.optJSONObject("parts")
        if (parts == null) {
            return olderRows(ms(d, "first_ms"), ms(d, "done_ms"), ms(d, "asr_ms"), ms(d, "first_chunk_ms"),
                ms(d, "first_chunk_sent_ms"), str(d, "path"), str(d, "model"), str(d, "interp"), str(d, "read"))
        }
        val phone = d.optJSONObject("phone")
        return rows(TurnTimes(
            stopMs = ms(phone, "stop_ms"), upMs = ms(phone, "up_ms"), backMs = ms(phone, "back_ms"),
            firstMs = ms(d, "first_ms"), doneMs = ms(d, "done_ms"),
            hubMs = ms(parts, "hub_ms"), hearMs = ms(parts, "hear_ms"), checksMs = ms(parts, "checks_ms"),
            modelFirstMs = ms(parts, "model_first_ms"), modelWholeMs = ms(parts, "model_whole_ms"),
            model = str(parts, "model"), modelId = str(parts, "model_id") ?: str(d, "model"),
            tier = str(parts, "tier") ?: str(d, "tier"),
            tierLabel = str(parts, "model_tier_label") ?: str(d, "model_tier_label"),
            why = str(parts, "why") ?: str(d, "why"),
            speakPauseMs = ms(d, "speak_pause_ms"), speakPauseMaxMs = ms(d, "speak_pause_max_ms"),
            read = str(d, "read"),
        ))
    }
}
