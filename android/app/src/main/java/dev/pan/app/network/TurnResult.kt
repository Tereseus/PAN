package dev.pan.app.network

/**
 * What the hub's answer to GET /api/v1/query/stream/result means (hub turn-results.js), asked when a
 * turn's reply stream got stuck on the way (car, Dec 2). Pure, so the rules are tested on their own.
 */
object TurnResult {
    enum class Kind {
        /** The hub has the turn's done event: use it. */
        DONE,
        /** The hub is still working on the turn: ask again shortly. */
        RUNNING,
        /** No answer this time (the link, or the hub swapping its code): ask again shortly. */
        RETRY,
        /** The hub never had this turn, or does not keep answers (an older hub): stop. */
        STOP,
    }

    /** [code] the HTTP status, [state] the answer's "state" field (null when it was not JSON). */
    fun kind(code: Int, state: String?): Kind = when {
        code == 200 && state == "done" -> Kind.DONE
        code == 200 && state == "running" -> Kind.RUNNING
        code in 500..599 -> Kind.RETRY
        else -> Kind.STOP
    }
}
