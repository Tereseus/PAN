package dev.pan.app.util

/**
 * G.711 mu-law: one byte for a 16-bit sample, half the bytes of PCM16. The turn's sound goes to the
 * hub this way, whole with the turn (network/PanServerClient.kt) or in pieces while he talks
 * (network/TurnStream.kt). The hub turns it back (service/src/audio-stream.js ulawToPcm16).
 */
object Ulaw {
    fun encode(sample: Int): Byte {
        val sign = if (sample < 0) 0x80 else 0
        val x = minOf(kotlin.math.abs(sample), 32635) + 0x84
        var exp = 7
        var mask = 0x4000
        while ((x and mask) == 0 && exp > 0) { exp--; mask = mask shr 1 }
        val man = (x shr (exp + 3)) and 0x0f
        return ((sign or (exp shl 4) or man).inv() and 0xff).toByte()
    }

    fun encode(pcm: ShortArray): ByteArray = ByteArray(pcm.size) { i -> encode(pcm[i].toInt()) }
}
