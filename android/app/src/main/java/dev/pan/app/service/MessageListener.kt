package dev.pan.app.service

import android.app.Notification
import android.content.ComponentName
import android.content.Context
import android.os.Bundle
import android.os.Parcelable
import android.provider.Settings
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log
import dagger.hilt.android.AndroidEntryPoint
import dev.pan.app.network.PanServerClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import javax.inject.Inject

/**
 * Messages from his other apps reach his hub (board 1367, the owner Dec 10): every new message that
 * Discord, Instagram, Messenger, WhatsApp, texts, email and the rest show as a notification goes to the
 * hub as it arrives, so Intuition knows who is writing and about what. Reading is all it does: it never
 * opens an app, answers, or dismisses anything.
 *
 * Off until he turns on Settings > Privacy > Messages from your apps (pref [PREFS] / [KEY_ON]), and
 * Android asks him once to allow ΠAN to see notifications. Only on the owner's own device
 * (PanServerClient.ownersDevice), never in Don't remember. Which notifications count: MessagePick.
 */
@AndroidEntryPoint
class MessageListener : NotificationListenerService() {

    @Inject lateinit var serverClient: PanServerClient

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val queue = ArrayList<MessagePick.Msg>()
    private val sent = object : LinkedHashMap<String, Boolean>(512, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Boolean>?) = size > 2000
    }
    private var flushing: Job? = null

    override fun onListenerConnected() {
        Log.i(TAG, "messages: connected (${if (on(this)) "on" else "off in Settings"})")
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null || !on(this)) return
        if (dev.pan.app.audio.ListenMode.forgetting()) return
        // The money lock (MoneyLock.kt, board 1389): nothing from a money app, nor from an app whose
        // kind is not known yet (it is looked up in the background for the next one).
        if (MoneyLock.kindNow(this, sbn.packageName) != MoneyLock.Kind.PLAIN) return
        val raw = runCatching { read(sbn) }.getOrNull() ?: return
        val picked = MessagePick.pick(raw)
        if (picked.isEmpty()) return
        Log.i(TAG, "messages: ${picked.size} from ${raw.appName}")
        synchronized(queue) {
            for (m in picked) {
                val k = MessagePick.key(m)
                if (sent.put(k, true) == null) queue.add(m)
            }
            if (queue.size > MAX_QUEUE) queue.subList(0, queue.size - MAX_QUEUE).clear()
        }
        if (flushing?.isActive != true) flushing = scope.launch { delay(FLUSH_MS); flush() }
    }

    private suspend fun flush() {
        val batch = synchronized(queue) { ArrayList(queue).also { queue.clear() } }
        if (batch.isEmpty()) return
        if (!serverClient.ownersDevice()) { Log.i(TAG, "messages: not sent, this phone is not the owner's"); return }
        val ok = serverClient.sendMessages(batch)
        if (!ok) {
            // Kept for the next one, so a short drop of the link loses nothing.
            synchronized(queue) { queue.addAll(0, batch); if (queue.size > MAX_QUEUE) queue.subList(MAX_QUEUE, queue.size).clear() }
        } else {
            Log.i(TAG, "messages: ${batch.size} sent to the hub")
        }
    }

    private fun read(sbn: StatusBarNotification): MessagePick.Raw {
        val n = sbn.notification
        val x: Bundle = n.extras
        val appName = runCatching {
            packageManager.getApplicationLabel(packageManager.getApplicationInfo(sbn.packageName, 0)).toString()
        }.getOrDefault(sbn.packageName)
        val lines = (x.getParcelableArray(Notification.EXTRA_MESSAGES) ?: emptyArray<Parcelable>())
            .mapNotNull { it as? Bundle }
            .map { b ->
                val person = b.getParcelable<android.app.Person>("sender_person")
                MessagePick.Line(
                    sender = (person?.name ?: b.getCharSequence("sender"))?.toString() ?: "",
                    text = b.getCharSequence("text")?.toString() ?: "",
                    at = b.getLong("time"),
                )
            }
        return MessagePick.Raw(
            pkg = sbn.packageName,
            appName = appName,
            category = n.category,
            messaging = x.getString(Notification.EXTRA_TEMPLATE)?.endsWith("MessagingStyle") == true,
            title = x.getCharSequence(Notification.EXTRA_TITLE)?.toString() ?: "",
            text = x.getCharSequence(Notification.EXTRA_TEXT)?.toString() ?: "",
            bigText = x.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString() ?: "",
            conversationTitle = x.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE)?.toString() ?: "",
            groupConversation = x.getBoolean(Notification.EXTRA_IS_GROUP_CONVERSATION),
            lines = lines,
            postTime = sbn.postTime,
            groupSummary = (n.flags and Notification.FLAG_GROUP_SUMMARY) != 0,
            ongoing = (n.flags and Notification.FLAG_ONGOING_EVENT) != 0,
        )
    }

    companion object {
        private const val TAG = "PanMessages"
        const val PREFS = "pan_messages"
        const val KEY_ON = "on"
        private const val FLUSH_MS = 4_000L
        private const val MAX_QUEUE = 300

        fun on(ctx: Context): Boolean = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_ON, false)

        fun setOn(ctx: Context, on: Boolean) {
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_ON, on).apply()
        }

        /** Whether Android lets ΠAN see notifications (Settings > Notifications > Device and app notifications). */
        fun allowed(ctx: Context): Boolean {
            val me = ComponentName(ctx, MessageListener::class.java).flattenToString()
            val list = Settings.Secure.getString(ctx.contentResolver, "enabled_notification_listeners") ?: return false
            return list.split(':').any { it == me }
        }
    }
}
