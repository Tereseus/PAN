package dev.pan.app.talk

import dev.pan.app.data.DataRepository
import dev.pan.app.network.dto.TalkSyncDto
import dev.pan.app.network.dto.TalkTurnDto

/**
 * One talk across his devices (board 1269, the owner Dec 6 2026, in the car: it is one conversation
 * with ΠAN, so every device shows it). The car's screen and his phone each kept their own chat, so
 * neither showed what was said on the other.
 *
 * The hub keeps every finished turn (service/src/talk-sync.js) and hands each device the ones of the
 * current talk it has not seen, with its regular ask for notes (GET /api/v1/slack/pending, talk_since).
 * Here they go into Home, at the hub's time and marked with the device they were said on, and into
 * the history this device sends with its next turn, so ΠAN in the car knows what was said on the
 * phone and the other way round.
 *
 * This device's own turns come back too. A reply of its own that never reached it (board 1268: the
 * car's reply stream stayed open, so the car never wrote the reply down) is filled in, after a short
 * wait so a reply still on its way is not written twice.
 */
object TalkMerge {
    /** An own turn this young may still be on its way here by the turn's own stream. */
    const val OWN_WAIT_MS = 20_000L
    /** An own turn older than this when first seen (after a restart) is left as it is. */
    const val OWN_GIVE_UP_MS = 3 * 60_000L

    data class Plan(
        val addHis: Boolean = false,
        val addSaid: Boolean = false,
        /** The lines also go into the history this device sends with its next turn. */
        val toHistory: Boolean = false,
        /** An own turn too young to judge: ask again at the next poll. */
        val later: Boolean = false,
    )

    /**
     * Pure. hasHis / hasSaid: a line of that turn is already here (by the hub's turn id).
     * saidShown: the same reply words are already on Home (stored without the turn id).
     */
    fun plan(t: TalkTurnDto, now: Long, hasHis: Boolean, hasSaid: Boolean, saidShown: Boolean): Plan {
        val his = t.his?.trim().orEmpty()
        val said = t.said?.trim().orEmpty()
        if (t.turn.isNullOrBlank() || (his.isEmpty() && said.isEmpty())) return Plan()
        // ΠAN's words said outside a turn (a thread's answer, the hub's "note-<id>" turns, board 1313):
        // its line only. The device that said it put it on Home when it spoke it.
        if (his.isEmpty()) {
            if (t.own || hasSaid || saidShown) return Plan()
            return Plan(addSaid = true, toHistory = true)
        }
        if (!t.own) {
            val addHis = !hasHis
            val addSaid = said.isNotEmpty() && !hasSaid && !saidShown
            return Plan(addHis = addHis, addSaid = addSaid, toHistory = addHis)
        }
        if (said.isEmpty() || hasSaid || saidShown) return Plan()
        if (now - t.at < OWN_WAIT_MS) return Plan(later = true)
        if (now - t.at > OWN_GIVE_UP_MS) return Plan()
        return Plan(addSaid = true, toHistory = true)
    }

    private val NON_WORD = Regex("[^\\p{L}\\p{N}]+")
    fun norm(s: String): String = s.lowercase().replace(NON_WORD, " ").trim()

    /** The reply is already on Home under no turn id: the same words, or the start of them (a cut reply). */
    fun shown(said: String, panTexts: List<String>): Boolean {
        val n = norm(said)
        if (n.isEmpty()) return false
        return panTexts.any { p -> val q = norm(p); q.isNotEmpty() && (q == n || (q.length >= 20 && n.startsWith(q)) || (n.length >= 20 && q.startsWith(n))) }
    }

    /** The detail stored with a synced line: the hub's turn id and the device it was said on. */
    fun detail(t: TalkTurnDto): String = org.json.JSONObject().apply {
        put("turn", t.turn ?: "")
        if (!t.own) t.from?.takeIf { it.isNotBlank() }?.let { put("from", it) }
        put("synced", true)
    }.toString()
}

/** The device's side of the sync: the cursor it sends, and the turns that come back put in place. */
class TalkSync(private val repo: DataRepository, private val log: (String) -> Unit) {
    @Volatile var cursor: Long = 0L
        private set
    private val waiting = LinkedHashMap<Long, TalkTurnDto>()

    /** onHistory(role, text): "User" / "PAN" lines for the history sent with the next turn. */
    suspend fun take(dto: TalkSyncDto?, now: Long = System.currentTimeMillis(), onHistory: (String, String) -> Unit) {
        if (dto == null) return
        val all = LinkedHashMap<Long, TalkTurnDto>()
        synchronized(waiting) { all.putAll(waiting); waiting.clear() }
        dto.turns.forEach { all[it.id] = it }
        var added = 0
        for (t in all.values.sortedBy { it.at }) {
            val turn = t.turn.orEmpty()
            val said = t.said?.trim().orEmpty()
            val plan = runCatching {
                TalkMerge.plan(t, now,
                    hasHis = repo.hasTurnLine("user", turn),
                    hasSaid = repo.hasTurnLine("pan", turn),
                    saidShown = said.isNotEmpty() && TalkMerge.shown(said, repo.panTextsSince(t.at - 60_000L)))
            }.getOrNull() ?: continue
            if (plan.later) { synchronized(waiting) { waiting[t.id] = t }; continue }
            val detail = TalkMerge.detail(t)
            if (plan.addHis) { repo.addSyncedLine("user", t.his!!.trim(), t.at, detail); added++ }
            if (plan.addSaid) { repo.addSyncedLine("pan", said, t.at + 1, detail); added++ }
            if (plan.toHistory) {
                if (plan.addHis) onHistory("User", t.his!!.trim())
                if (plan.addSaid) onHistory("PAN", said)
            }
            if (t.own && plan.addSaid) log("Talk sync: a reply of this device's that never reached it is shown now: ${said.take(40)}")
        }
        if (dto.cursor > cursor) cursor = dto.cursor
        if (added > 0) log("Talk sync: $added lines from his other devices")
    }
}
