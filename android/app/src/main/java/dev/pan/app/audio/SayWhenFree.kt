package dev.pan.app.audio

/**
 * When ΠAN may say a line of its own, one it starts outside his turn: a thread's answer, a late
 * answer, "I couldn't send it" (board 1329, the owner Dec 7: he always has priority while he is
 * talking). Such lines used to be said the moment they reached the phone, over him and over each
 * other. Now they wait in one queue, in order, and each is said only once he has been quiet a
 * moment, no turn of his is open or waiting for its answer, and ΠAN itself has finished speaking.
 * Plain rules, so a test holds them (SayWhenFreeTest).
 */
object SayWhenFree {
    /** Quiet after his last word before ΠAN starts a line of its own: a pause is not the end. */
    const val HIS_QUIET_MS = 1_500L

    /** Quiet after ΠAN's own last word, so two lines never run into each other. */
    const val PAN_QUIET_MS = 700L

    /** The longest a line waits for a free moment. After this it is not said, only shown. */
    const val MAX_WAIT_MS = 10 * 60_000L

    /** How often the wait looks again. */
    const val STEP_MS = 200L

    /**
     * Whether the line still waits. [heTalking]: he is talking or his turn is not decided yet.
     * [hisQuietMs]: since he last talked. [turnBusy]: a turn of his is waiting for its answer.
     * [panSpeaking]: ΠAN's voice is playing or has pieces queued. [panQuietMs]: since ΠAN last spoke.
     */
    fun waits(heTalking: Boolean, hisQuietMs: Long, turnBusy: Boolean, panSpeaking: Boolean, panQuietMs: Long): Boolean =
        heTalking || hisQuietMs < HIS_QUIET_MS || turnBusy || panSpeaking || panQuietMs < PAN_QUIET_MS

    /** Waited this long and still no free moment: show it, never say it over him. */
    fun givesUp(waitedMs: Long): Boolean = waitedMs >= MAX_WAIT_MS
}
