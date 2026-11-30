package dev.pan.app.stt

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

// Board 1150: wait while he reads a number or spells. Made-up lines.
class ReadingOutTest {
    @Test fun digitsReadOutInGroups() = assertTrue(ReadingOut.endsMidReading("my number is 555 123"))
    @Test fun numberWordsReadOut() = assertTrue(ReadingOut.endsMidReading("THE CODE IS FOUR SEVEN ONE"))
    @Test fun spelledLetters() = assertTrue(ReadingOut.endsMidReading("it's spelled b r o"))
    @Test fun oneLetterAfterSpell() = assertTrue(ReadingOut.endsMidReading("can you spell it with a k"))
    @Test fun phoneticLetters() = assertTrue(ReadingOut.endsMidReading("the plate is kilo lima"))
    @Test fun oneNumberIsAFinishedLine() = assertFalse(ReadingOut.endsMidReading("set a timer for ten"))
    @Test fun aSumIsAFinishedLine() = assertFalse(ReadingOut.endsMidReading("what is two plus two"))
    @Test fun aYearIsAFinishedLine() = assertFalse(ReadingOut.endsMidReading("what happened in 1969"))
    @Test fun plainWordsAreNot() = assertFalse(ReadingOut.endsMidReading("what is the capital of peru"))
    @Test fun aWordAIsNotSpelling() = assertFalse(ReadingOut.endsMidReading("i want a"))
    @Test fun planBIsNot() = assertFalse(ReadingOut.endsMidReading("we go with plan b"))
}
