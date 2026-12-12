package dev.pan.app.assist

import android.app.assist.AssistStructure
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.service.voice.VoiceInteractionService
import android.service.voice.VoiceInteractionSession
import android.service.voice.VoiceInteractionSessionService
import android.speech.RecognitionService
import android.speech.SpeechRecognizer
import android.text.InputType
import android.util.Log
import dev.pan.app.service.PanForegroundService

/**
 * ΠAN as the phone's own assistant (Dec 8, the owner after looking at Meta's Muse app).
 *
 * Android lists an app under Settings > Default apps > Digital assistant app only when it has a
 * voice interaction service. Picked there, holding the power button (or the corner swipe) opens ΠAN
 * instead of Gemini, and Android hands the assistant what is on the screen at that moment. ΠAN
 * keeps the visible text for half a minute and sends it with the next turn (SensorContext
 * "screen"), so "what's this?" or "reply to this" works in any app without the shell or the
 * screen reader service. Password fields are never read; apps that block screenshots give nothing.
 *
 * The press itself does what the car's wheel button does (VoiceAssistActivity): the next line is
 * for ΠAN, the mic opens, a beep. No window of its own: the session hides as soon as the screen is in.
 */
class PanVoiceInteractionService : VoiceInteractionService()

class PanSessionService : VoiceInteractionSessionService() {
    override fun onNewSession(args: Bundle?): VoiceInteractionSession = PanSession(this)
}

class PanSession(context: Context) : VoiceInteractionSession(context) {
    private val main = Handler(Looper.getMainLooper())

    override fun onShow(args: Bundle?, showFlags: Int) {
        super.onShow(args, showFlags)
        Log.i("PanAssistant", "assistant gesture")
        runCatching {
            context.startForegroundService(Intent(context, PanForegroundService::class.java).setAction(PanForegroundService.ACTION_ADDRESS_PAN))
        }.onFailure { Log.w("PanAssistant", "could not reach the service: ${it.message}") }
        // The screen normally arrives within a moment; never leave an empty layer over his app.
        main.postDelayed({ runCatching { hide() } }, 2500)
    }

    override fun onHandleAssist(state: AssistState) {
        runCatching { state.assistStructure?.let { AssistScreen.take(context, it) } }
            .onFailure { Log.w("PanAssistant", "screen not read: ${it.message}") }
        runCatching { hide() }
    }
}

/** Required next to the assistant service; ΠAN hears through its own engine, so this answers nothing. */
class PanRecognitionService : RecognitionService() {
    override fun onStartListening(recognizerIntent: Intent?, listener: Callback?) {
        runCatching { listener?.error(SpeechRecognizer.ERROR_CLIENT) }
    }
    override fun onCancel(listener: Callback?) {}
    override fun onStopListening(listener: Callback?) {}
}

/** What was on the screen when he called ΠAN: the app's name and its visible text, for 30 seconds. */
object AssistScreen {
    private const val KEEP_MS = 30_000L
    private const val MAX_CHARS = 4000
    @Volatile private var shot: Triple<Long, String, String>? = null

    fun take(context: Context, s: AssistStructure) {
        val lines = LinkedHashSet<String>()
        val domains = HashSet<String>()
        var size = 0
        fun walk(n: AssistStructure.ViewNode?, depth: Int) {
            if (n == null || depth > 80 || size > MAX_CHARS) return
            val variation = n.inputType and InputType.TYPE_MASK_VARIATION
            val secret = (n.inputType and InputType.TYPE_MASK_CLASS) == InputType.TYPE_CLASS_TEXT &&
                (variation == InputType.TYPE_TEXT_VARIATION_PASSWORD || variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD ||
                    variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD) ||
                n.inputType == (InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD)
            n.webDomain?.let { domains.add(it) }
            if (!secret && n.visibility == android.view.View.VISIBLE) {
                for (t in listOf(n.text?.toString(), n.contentDescription?.toString())) {
                    val v = t?.trim().orEmpty()
                    if (v.isNotEmpty() && lines.add(v)) size += v.length + 1
                }
            }
            for (i in 0 until n.childCount) walk(n.getChildAt(i), depth + 1)
        }
        for (i in 0 until s.windowNodeCount) walk(s.getWindowNodeAt(i).rootViewNode, 0)
        val pkg = s.activityComponent?.packageName.orEmpty()
        // The money lock (MoneyLock.kt, board 1389): a money app's screen is never kept, nor one whose
        // kind is not known yet, nor a page of a money website (the page's own domain, below).
        if (dev.pan.app.service.MoneyLock.kindNow(context, pkg) != dev.pan.app.service.MoneyLock.Kind.PLAIN ||
            pkg == "com.android.systemui") { shot = null; Log.i("PanAssistant", "screen not kept: money lock"); return }
        val app = runCatching {
            context.packageManager.getApplicationLabel(context.packageManager.getApplicationInfo(pkg, 0)).toString()
        }.getOrDefault(pkg)
        if (domains.any { dev.pan.app.service.MoneyLock.site(context, it) }) { shot = null; Log.i("PanAssistant", "screen not kept: money website"); return }
        val text = lines.joinToString("\n").take(MAX_CHARS)
        shot = Triple(System.currentTimeMillis(), app, text)
        Log.i("PanAssistant", "screen of $app: ${lines.size} lines, ${text.length} chars")
    }

    /** { app, text, age_s } while fresh, else null. */
    fun fresh(): Map<String, Any>? {
        val s = shot ?: return null
        val age = System.currentTimeMillis() - s.first
        if (age > KEEP_MS) { shot = null; return null }
        return mapOf("app" to s.second, "text" to s.third, "age_s" to age / 1000)
    }
}
