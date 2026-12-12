package dev.pan.app.service

/**
 * Which of a notification's lines are messages to send to the hub (board 1367, the owner Dec 10: every
 * message from every app, Discord, Instagram, Messenger, texts, email and the rest, reaches Intuition).
 * Pure, so it is tested without a phone (MessagePickTest). MessageListener turns a posted notification
 * into a [Raw] and sends what [pick] gives back.
 */
object MessagePick {

    /** One message as the hub takes it (POST /api/v1/messages/in). */
    data class Msg(
        val app: String,            // package name
        val appName: String,        // the name the phone shows for the app
        val conversation: String,   // the chat, channel or thread; "" for a one to one chat
        val sender: String,
        val text: String,
        val at: Long,               // ms
        val group: Boolean,
    )

    /** One line inside a messaging style notification. */
    data class Line(val sender: String, val text: String, val at: Long)

    /** What MessageListener reads off a posted notification. */
    data class Raw(
        val pkg: String,
        val appName: String,
        val category: String?,
        val messaging: Boolean,          // the notification uses the messaging style
        val title: String,
        val text: String,
        val bigText: String,
        val conversationTitle: String,
        val groupConversation: Boolean,
        val lines: List<Line>,
        val postTime: Long,
        val groupSummary: Boolean,
        val ongoing: Boolean,
    )

    /** ΠAN's own apps: never read its own notifications. */
    val OWN = setOf("dev.pan.app", "com.thepanproject.pan")

    /**
     * Apps whose notifications are messages even when the app does not mark them so. The category
     * (message or email) or the messaging style covers most apps; this list covers the rest.
     */
    val MESSENGERS = setOf(
        "com.discord", "com.instagram.android", "com.instagram.barcelona", "com.facebook.orca", "com.facebook.katana",
        "com.facebook.mlite", "com.whatsapp", "com.whatsapp.w4b", "org.telegram.messenger", "org.thunderdog.challegram",
        "com.Slack", "com.google.android.apps.messaging", "com.samsung.android.messaging", "com.android.mms",
        "org.thoughtcrime.securesms", "com.viber.voip", "com.snapchat.android", "com.microsoft.teams",
        "com.google.android.gm", "com.microsoft.office.outlook", "ch.protonmail.android", "com.linkedin.android",
        "com.reddit.frontpage", "com.twitter.android", "com.skype.raider", "jp.naver.line.android", "com.kakao.talk",
        "com.tencent.mm", "com.google.android.apps.dynamite",
    )

    private const val MAX_TEXT = 2000

    /** Whether this notification is a message at all. */
    fun isMessage(r: Raw): Boolean {
        if (r.pkg in OWN || r.groupSummary || r.ongoing) return false
        return r.messaging || r.category == "msg" || r.category == "email" || r.pkg in MESSENGERS
    }

    /**
     * The messages in a notification. A messaging style notification carries the chat's recent lines
     * (each one again every time a new one comes); the caller drops the ones it already sent ([key]).
     * Any other notification is one message: the title is who sent it, the long text (or the text) is
     * what they wrote.
     */
    fun pick(r: Raw): List<Msg> {
        if (!isMessage(r)) return emptyList()
        val group = r.groupConversation
        val conversation = r.conversationTitle.trim().take(200)
        if (r.lines.isNotEmpty()) {
            return r.lines.mapNotNull { l ->
                val text = clean(l.text)
                if (text.isEmpty()) null
                else Msg(r.pkg, r.appName, conversation, l.sender.trim().ifEmpty { r.title.trim() }.take(120), text,
                    if (l.at > 0) l.at else r.postTime, group)
            }
        }
        val text = clean(r.bigText.ifBlank { r.text })
        if (text.isEmpty() || looksLikeCount(text)) return emptyList()
        return listOf(Msg(r.pkg, r.appName, conversation, r.title.trim().take(120), text, r.postTime, group))
    }

    /** The same message seen again (a chat reposts its lines): one key per app, chat, sender, words and time. */
    fun key(m: Msg): String = "${m.app}|${m.conversation}|${m.sender}|${m.at / 1000}|${m.text.hashCode()}"

    private fun clean(s: String): String = s.replace(Regex("\\s+"), " ").trim().take(MAX_TEXT)

    // "3 new messages", "2 messages from 2 chats": a count, not a message.
    private val COUNT = Regex("^\\d+\\+? (new )?(messages?|chats?|notifications?)( from \\d+ (chats?|conversations?))?\\.?$", RegexOption.IGNORE_CASE)
    private fun looksLikeCount(s: String) = COUNT.matches(s)
}
