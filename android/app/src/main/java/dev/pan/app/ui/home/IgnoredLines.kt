package dev.pan.app.ui.home

import dev.pan.app.data.entity.ConversationEntity

/**
 * Lines ΠAN left alone (board 1312, the owner Dec 7, in the car): room talk, another voice, music,
 * a line under the bar. They stay in the store and in the history the phone sends (a person in the
 * room remembers what was said near them), but Home folds each run of them into one small
 * "n ignored" row that opens on a tap. Noise and ΠAN's own echo are not here: they are removed.
 *
 * A line is ignored when the turn's verdict marked it (detail "ignored", DataRepository
 * markUserLineIgnored), or, for lines stored before, when a "Not for ΠAN" note row stands right
 * after it. marks() is pure, for IgnoredLinesTest.
 */
object IgnoredLines {
    /** roles and details newest first, as Home lists them. True = folded. */
    fun marks(roles: List<String>, details: List<String?>): BooleanArray {
        val out = BooleanArray(roles.size)
        for (i in roles.indices) {
            when {
                roles[i] == "user" && details.getOrNull(i)?.contains("\"ignored\"") == true -> out[i] = true
                roles[i] == "note" -> {
                    out[i] = true
                    // Newest first: the line the note belongs to is the one after it in the list.
                    if (roles.getOrNull(i + 1) == "user") out[i + 1] = true
                }
            }
        }
        return out
    }

    /** A fold's lines, oldest first: (his words, why ΠAN left them). */
    fun rows(run: List<ConversationEntity>): List<Pair<String, String>> {
        val old = run.reversed()
        val out = mutableListOf<Pair<String, String>>()
        for ((i, l) in old.withIndex()) {
            if (l.role != "user") continue
            val mark = runCatching { org.json.JSONObject(l.detail ?: "{}").optString("ignored") }.getOrDefault("")
            val note = old.getOrNull(i + 1)?.takeIf { it.role == "note" }?.text.orEmpty()
            out += l.text to mark.ifBlank { note }
        }
        return out
    }

    /** How many of his lines a fold holds (note rows are not lines). */
    fun count(run: List<ConversationEntity>): Int = run.count { it.role == "user" }
}
