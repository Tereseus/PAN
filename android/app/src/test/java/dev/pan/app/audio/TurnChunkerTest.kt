package dev.pan.app.audio

import dev.pan.app.util.Ulaw
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The turn's sound cut into pieces while he talks (TurnChunker.kt, board 1193). */
class TurnChunkerTest {
    private val W = 512   // the recogniser's 32 ms window

    private fun loud() = ShortArray(W) { i -> if (i % 2 == 0) 8000 else -8000 }
    private fun quiet() = ShortArray(W)

    private class Got {
        val chunks = ArrayList<TurnChunker.Chunk>()
        val samples get() = chunks.sumOf { it.pcm.size }
    }

    private fun chunker(): Pair<TurnChunker, Got> {
        val got = Got()
        return TurnChunker { got.chunks.add(it) } to got
    }

    private fun TurnChunker.windows(n: Int, sound: Boolean) =
        repeat(n) { add(if (sound) loud() else quiet(), vad = sound) }

    @Test fun silenceAloneNeverLeavesThePhone() {
        val (c, got) = chunker()
        c.windows(100, sound = false)
        c.tail()
        assertEquals(0, c.finish())
        assertTrue(got.chunks.isEmpty())
        assertFalse(c.heardSound)
    }

    @Test fun onlyAThirdOfASecondBeforeTheFirstSoundGoesUp() {
        val (c, got) = chunker()
        c.windows(60, sound = false)        // about 2 s before he starts
        c.windows(20, sound = true)
        c.finish()
        val first = got.chunks.flatMap { it.pcm.toList() }
        val lead = first.indexOfFirst { it.toInt() != 0 }
        assertEquals(TurnChunker.EDGE_SAMPLES, lead)
    }

    @Test fun piecesAreAboutAQuarterSecondAndNumberedInOrder() {
        val (c, got) = chunker()
        c.windows(83, sound = true)         // about 2.7 s of talk
        assertEquals(10, got.chunks.size)   // gone up while he talks
        assertEquals(11, c.finish())        // the rest at the commit
        got.chunks.forEachIndexed { i, ch -> assertEquals(i, ch.seq) }
        for (ch in got.chunks.dropLast(1)) {
            assertTrue(ch.pcm.size >= TurnChunker.CHUNK_SAMPLES)
            assertTrue(ch.pcm.size < TurnChunker.CHUNK_SAMPLES + W)
            assertFalse(ch.tail)
        }
        assertEquals(83 * W, got.samples)
        assertTrue(got.chunks.last().tail)
    }

    @Test fun theTailGoesUpOnceAndTheSilenceAfterItIsDroppedAtTheCommit() {
        val (c, got) = chunker()
        c.windows(20, sound = true)
        c.windows(6, sound = false)          // about 0.2 s of silence: the VAD's first look
        c.tail()
        c.tail()
        val atTail = got.samples
        assertEquals(1, got.chunks.count { it.tail })
        c.windows(30, sound = false)         // the endpoint timer runs out
        val n = c.finish()
        assertEquals(got.chunks.size, n)
        assertEquals(atTail, got.samples)    // the hub has exactly what it started hearing
    }

    @Test fun talkingOnAfterTheTailSendsThePauseAndTheRest() {
        val (c, got) = chunker()
        c.windows(20, sound = true)
        c.windows(6, sound = false)
        c.tail()
        c.windows(6, sound = false)          // held
        c.windows(20, sound = true)          // he carries on
        c.windows(6, sound = false)
        c.tail()
        c.finish()
        assertEquals(20 * W + 12 * W + 20 * W + 6 * W, got.samples)
        assertEquals(2, got.chunks.count { it.tail })
    }

    @Test fun aLongPauseInsideKeepsOnlySixTenthsOfASecond() {
        val (c, got) = chunker()
        c.windows(10, sound = true)
        c.windows(60, sound = false)         // about 2 s of pause
        c.windows(10, sound = true)
        c.finish()
        val pause = got.samples - 20 * W
        assertTrue("kept $pause", pause >= TurnChunker.PAUSE_SAMPLES && pause < TurnChunker.PAUSE_SAMPLES + W)
    }

    @Test fun theSilenceAfterTheLastWordIsAThirdOfASecond() {
        val (c, got) = chunker()
        c.windows(10, sound = true)
        c.windows(40, sound = false)
        c.finish()
        val tail = got.samples - 10 * W
        assertTrue("kept $tail", tail >= TurnChunker.EDGE_SAMPLES && tail < TurnChunker.EDGE_SAMPLES + W)
    }

    @Test fun loudSoundCountsBeforeTheVadCallsItSpeech() {
        val (c, got) = chunker()
        c.windows(20, sound = false)
        repeat(5) { c.add(loud(), vad = false) }   // the pre-roll: VAD has not caught up yet
        c.windows(10, sound = true)
        c.finish()
        assertEquals(TurnChunker.EDGE_SAMPLES + 15 * W, got.samples)
    }

    @Test fun muLawMatchesTheHubsDecoder() {
        assertEquals(0xff.toByte(), Ulaw.encode(0))
        assertEquals(0x80.toByte(), Ulaw.encode(32767))
        assertEquals(0x00.toByte(), Ulaw.encode(-32768))
    }
}
