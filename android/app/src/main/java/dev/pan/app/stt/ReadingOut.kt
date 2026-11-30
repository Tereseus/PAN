package dev.pan.app.stt

/**
 * He is reading out a number or spelling a word (board 1150, the owner Nov 29): "my code is four
 * seven one", "it's spelled b r". A pause between the groups is not the end of his line, but it
 * sounds finished: Smart Turn and the dangling word rule both say done, so the line went out after
 * the first group and ΠAN answered half a phone number. While the line ends that way the wait for
 * the rest is longer (SherpaStreamingStt READING_MAX_WAIT_MS).
 *
 * Narrow on purpose: one number at the end ("set a timer for ten", "what is two plus two") is a
 * finished line. It takes a run of three or more digits or number words, two or more groups of
 * three digits, or two or more single letters (one of them not "a" or "i"), or a single letter
 * after "spell" / "spelled".
 */
object ReadingOut {
    private val NUMBER_WORDS = setOf(
        "zero", "oh", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
        "ten", "eleven", "twelve", "double", "triple", "hundred", "thousand", "point", "dash", "hash", "star",
    )
    // The way the recogniser writes a spelled letter: one letter, sometimes with a dot.
    private val LETTER = Regex("^[a-z]\\.?$")
    private val NATO = setOf(
        "alpha", "alfa", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet", "juliett",
        "kilo", "lima", "mike", "november", "oscar", "papa", "quebec", "romeo", "sierra", "tango", "uniform",
        "victor", "whiskey", "whisky", "xray", "x-ray", "yankee", "zulu",
    )

    private fun isNumberToken(w: String) = w.all { it.isDigit() } && w.isNotEmpty() || w in NUMBER_WORDS

    fun endsMidReading(text: String): Boolean {
        val words = text.lowercase().trim()
            .replace(Regex("[^a-z0-9.' -]"), " ")
            .split(Regex("[\\s-]+")).map { it.trimEnd(',') }.filter { it.isNotBlank() && it != "." }
        if (words.isEmpty()) return false
        // Digits and number words at the end.
        var run = 0
        var digitGroups = 0
        for (w in words.asReversed()) {
            if (!isNumberToken(w)) break
            run++
            if (w.length >= 3 && w.all { it.isDigit() }) digitGroups++
        }
        if (run >= 3 || digitGroups >= 2) return true
        // Spelled letters at the end.
        var letters = 0
        var notAOrI = false
        for (w in words.asReversed()) {
            val isLetter = LETTER.matches(w) || w in NATO
            if (!isLetter) break
            letters++
            if (w.trimEnd('.') != "a" && w.trimEnd('.') != "i") notAOrI = true
        }
        if (letters >= 2 && notAOrI) return true
        if (letters >= 1 && notAOrI && words.any { it == "spell" || it == "spelled" || it == "spelt" || it == "spelling" }) return true
        return false
    }
}
