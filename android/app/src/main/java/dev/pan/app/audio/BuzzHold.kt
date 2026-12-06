package dev.pan.app.audio

/**
 * When a spoken note's notification may buzz (board 1253, Dec 5). A thread's answer arrived while
 * ΠAN was speaking: the phone vibrated, the microphone heard the buzz as a voice over ΠAN, and the
 * barge-in hold paused the speech mid-sentence ("held: a voice over PAN ... carrying on after
 * 1503 ms" in the phone log, right after each "Alert notify ... type=speak"). The note's own words
 * never cut anything: they queue behind what is being said. So the buzz waits until ΠAN has
 * finished speaking, the note's own line included, and then the notification is posted.
 * Plain rules, so a test holds them (BuzzHoldTest).
 */
object BuzzHold {
    /** The longest a buzz waits for ΠAN to stop speaking; after this it is posted anyway. */
    const val MAX_HOLD_MS = 120_000L

    /** Quiet after the last word before the buzz, so it never lands on the next piece of a line. */
    const val SETTLE_MS = 600L

    /** How often the wait looks again. */
    const val STEP_MS = 200L

    /**
     * Whether the buzz still waits. [speaking]: ΠAN's voice is playing or has pieces queued.
     * [quietMs]: how long it has been silent. [heldMs]: how long this buzz has waited.
     */
    fun waits(speaking: Boolean, quietMs: Long, heldMs: Long): Boolean =
        heldMs < MAX_HOLD_MS && (speaking || quietMs < SETTLE_MS)
}
