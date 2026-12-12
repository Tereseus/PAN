package dev.pan.app.audio

/**
 * What a new line does to the turn still waiting for its reply. Plain rules, so a test holds them
 * (TurnRulesTest). From the car, 2026-11-24 and 2026-11-25:
 *  - a question was heard by the hub and was still waiting for its answer when a clip of road
 *    noise came in. The phone treated the clip as a new turn: it cancelled the question, the hub
 *    cancelled it too, and the noise got nothing back. He heard nothing, then "you never replied".
 *  - a spoken request was cancelled the same way by a 2 s clip the phone's ear
 *    wrote no words for, and the cancelled turn then said "Your computer isn't answering."
 */
object TurnRules {
    enum class Action {
        /** Joined to the line before it (carry_on), which is cancelled and re-sent with it. */
        JOIN,
        /** A new turn: whatever is still waiting for its reply is cancelled. */
        NEW,
        /**
         * Sent on its own, marked tentative, and nothing is cancelled. Only if the hub answers it
         * (it was real words meant for ΠAN) does it take over from the waiting turn.
         */
        TENTATIVE,
    }

    /**
     * [unheard]: the phone's ear wrote no words for this clip (only the hub can tell if it was
     * speech). [questionWaiting]: a turn WITH words is still waiting for its reply.
     * [wouldJoin]: the carry_on rule would join it to the line before.
     */
    fun decide(unheard: Boolean, questionWaiting: Boolean, wouldJoin: Boolean, scrap: Boolean = false): Action = when {
        unheard && questionWaiting -> Action.TENTATIVE
        wouldJoin -> Action.JOIN
        scrap && questionWaiting -> Action.TENTATIVE
        else -> Action.NEW
    }

    /**
     * A scrap: two words or fewer, not a stop word. Car, Dec 11: a question was 12 s into the smart
     * model when road noise the ear wrote as "as we" came in as a new turn and cancelled it; the hub
     * then dropped "as we" as noise, and the car said "Your computer isn't answering". While a
     * question waits a scrap goes tentative like a no-words clip (the hub has the same rule,
     * service/src/turn-slots.js isScrap).
     */
    private val STOP_WORDS = Regex("^(stop|cancel|wait|quiet|enough|shut up|be quiet|never ?mind|forget it|hold on|pause|nothing|no stop|okay stop|ok stop)$")
    fun isScrap(text: String): Boolean {
        val t = text.lowercase().replace(Regex("[^\\p{L}\\p{N}' ]+"), " ").replace(Regex("\\s+"), " ").trim()
        if (t.isEmpty() || STOP_WORDS.matches(t)) return false
        return t.split(' ').size <= 2
    }

    /**
     * A line the hub called "not for ΠAN" stays open for the words after it when it was a long one
     * (owner, Nov 26: he laid out a popcorn problem over three pauses; the setup had no question in
     * it yet, the hub called it room talk, and the question that followed 10 s later went alone,
     * so ΠAN answered "I don't know which one you're using"). A setup is long; a remark is short.
     */
    const val SETUP_WORDS = 10
    const val SETUP_OPEN_MS = 20_000L
    fun keepsOpenAfterRoomVerdict(text: String, sinceMs: Long): Boolean =
        sinceMs < SETUP_OPEN_MS && text.trim().split(Regex("\\s+")).count { it.isNotBlank() } >= SETUP_WORDS

    /** A tentative turn takes over once the hub streams a real reply to it. */
    fun promotes(firstChunk: String): Boolean = firstChunk.isNotBlank()

    /**
     * A turn whose reply came back with nothing to say must stay silent when it was cancelled (a
     * newer turn moved on, or the hub dropped it as late), and never say "Your computer isn't
     * answering": that is only true when the hub really did not answer a turn still wanted.
     */
    fun silentNoAnswer(stillWanted: Boolean, intent: String?): Boolean =
        !stillWanted || intent == "cancelled"

    /**
     * The hub's "ambient" verdicts that mean nobody said anything (routes/api.js /query/stream): no
     * words at all, a short noise it dropped (the car, Dec 6: road noise came out as two or three
     * made-up words in the car's chat), or ΠAN's own voice heard back. Such a line leaves Home and the
     * talk and is kept only in the app log. Room talk (other_voice, not for ΠAN) stays: it was said.
     */
    fun nothingSaid(reason: String?): Boolean = reason in NOTHING_SAID
    private val NOTHING_SAID = setOf("nothing_heard", "short_noise", "pan_own_voice", "pan_echo", "own_echo")

    /**
     * The hub read the line as the opening of a thought that stops before it is said (hub
     * whole-line.js, board 1310, car Dec 7): nothing is answered, the line stays open for
     * [FRAGMENT_OPEN_MS] so his next words join it, and it is not shown as a line of its own.
     */
    fun waitsForMore(reason: String?): Boolean = reason == "fragment_wait"
    const val FRAGMENT_OPEN_MS = 10_000L
    fun keepsOpenForMore(waiting: Boolean, sinceMs: Long): Boolean = waiting && sinceMs < FRAGMENT_OPEN_MS

    /**
     * The words a joined line is sent with. The ear's no-words placeholder ([unheard], "…") is not a
     * word: joined to the next line it went to the hub in front of his word (car Dec 7, board 1310).
     */
    fun joinedText(prev: String, next: String, unheard: String): String = when {
        prev == unheard -> next
        next == unheard -> prev
        else -> "$prev $next"
    }
}
