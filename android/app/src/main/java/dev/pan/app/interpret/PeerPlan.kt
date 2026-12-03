package dev.pan.app.interpret

/**
 * Who translates what, when two people's own ΠAN phones talk (board 1202). Every phone carries its
 * owner's language both ways with English (the quickmt pairs, InterpreterLoop), so English is the
 * bridge: a Greek phone and a Japanese phone meet in English, and nobody needs a Greek and Japanese
 * model. The sending phone does what it can, the receiving phone does the rest, and the hub's
 * translator (and only after it the big model) takes what neither phone can do.
 *
 * Pure, tested on the computer (PeerPlanTest).
 */
object PeerPlan {
    const val ENGLISH = "en"

    /**
     * The language this phone's interpreter loads for the talk. [installed]: the languages it can do
     * alone (models both ways with English and an ear). Null when it cannot hear its owner at all.
     */
    fun loopLanguage(mine: String, theirs: String, installed: List<String>): String? = when {
        mine != ENGLISH -> mine.takeIf { it in installed }
        theirs in installed -> theirs
        // He speaks English and this phone has nothing for their language: any pair still hears his
        // English, and the other phone puts it into theirs.
        else -> installed.firstOrNull()
    }

    /**
     * His finished line, ready to send. [english]: the line in English (his own words when he speaks
     * English). [direct]: the line already in their language, when this phone made it.
     */
    fun lineOut(text: String, mine: String, theirs: String, english: String?, direct: String?, final: Boolean = true): PeerLine {
        val say = when {
            theirs == mine -> text
            theirs == ENGLISH -> english
            else -> direct
        }?.takeIf { it.isNotBlank() }
        return PeerLine(text, mine, english?.takeIf { it.isNotBlank() }, say, say?.let { theirs }, final)
    }

    sealed interface In {
        /** Say these words as they are. */
        data class Say(val text: String) : In
        /** Translate with this phone's own model [key] ("en>ja"), then say it. */
        data class Translate(val key: String, val src: String, val text: String) : In
        /** Neither phone can: the hub's translator, from [src] into this phone's language. */
        data class Hub(val src: String, val text: String) : In
        /** Nothing to say (an empty piece). */
        data object Nothing : In
    }

    /** What to do with a line from the other phone. [has]: whether this phone has a model ("en>ja"). */
    fun lineIn(line: PeerLine, mine: String, has: (String) -> Boolean): In {
        line.say?.takeIf { line.sayLang == mine }?.let { return if (it.isBlank()) In.Nothing else In.Say(it) }
        if (line.text.isBlank() && line.pivot.isNullOrBlank()) return In.Nothing
        if (line.lang == mine) return In.Say(line.text)
        val pivot = line.pivot?.takeIf { it.isNotBlank() }
        if (pivot != null && mine == ENGLISH) return In.Say(pivot)
        if (pivot != null && has("$ENGLISH>$mine")) return In.Translate("$ENGLISH>$mine", ENGLISH, pivot)
        if (mine == ENGLISH && has("${line.lang}>$ENGLISH")) return In.Translate("${line.lang}>$ENGLISH", line.lang, line.text)
        return if (pivot != null) In.Hub(ENGLISH, pivot) else In.Hub(line.lang, line.text)
    }
}
