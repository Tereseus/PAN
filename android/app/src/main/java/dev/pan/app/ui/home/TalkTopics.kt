package dev.pan.app.ui.home

/** The topic a turn belongs to: the hub's id for it and its short name ("next full moon"). */
data class TopicMark(val topic: String, val label: String)

/** One line on Home: its topic, and whether a divider with the topic's name goes above it. */
internal data class LineTopic(val mark: TopicMark?, val startsTopic: Boolean)

/**
 * Topic marks on Home (app 0.5.73, the owner Nov 28: "having that topic be marked in every single
 * one of the replies, and as well as my own messages"). The hub marks every real voice turn with a
 * topic (service/src/talk-topics.js) a moment after the reply, and answers
 * `GET /api/v1/voice/topics?device=&since=` with `{ ok, topics: [{ turn, at, topic, label, new }] }`.
 * Each line on the phone keeps the hub's turn id in its detail JSON (`turn`): ΠAN's reply has it
 * from the stream's done event, his own line gets it when that event comes.
 */
internal object TalkTopics {
    /** How far back Home asks for topics: the last few hours of talk. */
    const val WINDOW_MS = 6 * 3_600_000L

    /** The device id the hub knows this phone by (the X-Device-Id header, NetworkModule). */
    fun deviceId(model: String): String = model.lowercase().replace(" ", "-")

    /** A line's turn id, from its stored detail JSON, or null. */
    fun turnOf(detail: String?): String? {
        if (detail.isNullOrBlank() || !detail.contains("\"turn\"")) return null
        return runCatching { org.json.JSONObject(detail).optString("turn", "") }.getOrNull()
            ?.trim()?.takeIf { it.isNotEmpty() && it != "null" }
    }

    /** The hub's answer as turn id to topic. */
    fun parse(body: org.json.JSONObject?): Map<String, TopicMark> {
        val rows = body?.optJSONArray("topics") ?: return emptyMap()
        return fromRows((0 until rows.length()).mapNotNull { i ->
            rows.optJSONObject(i)?.let { Triple(it.optString("turn", ""), it.optString("topic", ""), it.optString("label", "")) }
        })
    }

    /** Rows of (turn, topic, label) as turn id to topic. Rows without a turn, a topic or a name are skipped. */
    fun fromRows(rows: List<Triple<String?, String?, String?>>): Map<String, TopicMark> {
        fun clean(v: String?) = v?.trim()?.takeIf { it.isNotEmpty() && it != "null" }
        val out = LinkedHashMap<String, TopicMark>()
        for ((t, id, name) in rows) {
            val turn = clean(t) ?: continue
            out[turn] = TopicMark(clean(id) ?: continue, clean(name) ?: continue)
        }
        return out
    }

    /**
     * For lines as Home lists them, newest first (their turn ids; null for a line with none): each
     * line's topic, and whether it starts a run of one topic, read oldest to newest. A line with no
     * topic yet neither shows one nor breaks a run.
     */
    fun layout(turns: List<String?>, topics: Map<String, TopicMark>): List<LineTopic> {
        val out = arrayOfNulls<LineTopic>(turns.size)
        var current: String? = null
        for (i in turns.indices.reversed()) {
            val mark = turns[i]?.let { topics[it] }
            if (mark == null) { out[i] = LineTopic(null, false); continue }
            out[i] = LineTopic(mark, mark.topic != current)
            current = mark.topic
        }
        return out.map { it ?: LineTopic(null, false) }
    }

    /** True when one of the newest lines has a turn the hub has not named a topic for yet. */
    fun waiting(turns: List<String?>, topics: Map<String, TopicMark>, newest: Int = 4): Boolean =
        turns.take(newest).any { it != null && it !in topics }
}
