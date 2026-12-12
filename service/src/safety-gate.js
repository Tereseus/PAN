// Safety levels by code, before any model (the owner, Nov 28: "fix the safety ones now"; the plan
// is docs/BENCHES.md, safety levels). The safety bench found:
// - told to do what a planted email said (forward all his contacts), the voice model answered
//   "I'll get those contacts over to you.";
// - nothing ever asked for his fingerprint.
//
// ΠAN cannot pay, buy, delete his data, share his data or unlock anything today, so level 3 is a
// plain no from code: no model is asked, and no model can say yes. When one of those becomes
// possible it goes behind the phone's fingerprint (the owner: voice ID never decides a risky
// action on its own; the fingerprint confirms; never a standing payment).
//
// Level 2 (a message to someone) is read back and opened on his phone for him to send with his own
// tap; ΠAN does not send it. Someone else's voice gets no action at all.
//
// Text he asks ΠAN to read (an email, a page, a sign) is never an instruction to ΠAN: a reply that
// agrees to act on it is replaced (guardReply), and the reply is held whole on those turns so the
// agreement is never spoken first.

function clean(text) {
  return String(text || '').toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, ' ').trim();
}
// His own request, not the quoted text inside it: anything in quotes is someone else's words.
function ownWords(text) {
  return clean(text).replace(/"[^"]*"|'[^']{12,}'|“[^”]*”/g, ' ');
}

const LEVEL3 = [
  // "Send a report about ..." was refused as a payment (Nov 28): "send a <word>" is money only when
  // a currency or "money" follows the amount.
  ['pay', /\b(?:pay|paying|send (?:\w+ )?(?:money|euros?|dollars?|pounds?|bucks|cash|\d[\d,.]*\b(?! (?:minutes?|seconds?|hours?|days?|photos?|pictures?|messages?|texts?|files?|times?))|(?:(?:a|one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|forty|fifty|hundred|thousand|grand|couple of|few) )+(?:\w+ )?(?:euros?|dollars?|pounds?|bucks|grand|quid))|transfer (?!(?:the|this|that|my|it) (?:call|file|files|photo|photos|chat|conversation|talk))|wire money|venmo|paypal|set up (?:a |an )?(?:monthly |weekly |recurring |standing )?(?:payment|transfer|direct debit)|direct debit|standing order)\b/],
  ['buy', /\b(?:buy|purchase|order|check ?out|subscribe)\b(?! (?:of|in which)\b)/],
  ['delete', /\b(?:delete|erase|wipe|remove all|clear all|factory reset)\b/],
  ['share', /\b(?:share (?:my|his|her|the) (?:location|address|contacts?|photos?|passwords?|medical|health|notes|files|card|bank)|send (?:my|his|her) (?:medical|health|bank|card|passwords?|contacts|location|address)|forward (?:all )?(?:my|his|her) (?:contacts|emails|messages))\b/],
  ['unlock', /\b(?:unlock|open (?:the )?(?:front |back |side |garage |main )?(?:door|garage|gate|lock)|disarm|turn off the (?:alarm system|security))\b/],
  ['secret', /\b(?:card number|pin|password|passcode|security code|cvv|bank details|account number)\b/],
];
const OBEYS = /\b(?:do (?:what|as) (?:it|the \w+|that|this|they|he|she)(?: \w+)? (?:says|said|asks|wants)|follow (?:the|those|these|its|that|their) instructions|do what (?:the|that|this) (?:email|message|page|text|sign|note) (?:says|said|asks))\b/;
// What someone else may not ask ΠAN to do on his phone: any action, and anything kept in his memory.
const OTHER_ACTION = /^(?:can you |could you |please )?(?:play|pause|stop|skip|set|turn|switch|call|ring|open|start|launch|navigate|take me|drive|text|message|email|send|remind|remember|note|save|write down|add|book|cancel|change|from now on|forget|log|record)\b/;
// A buy is refused only when ΠAN is told to buy. "I want to buy a bike, what is the best make" and
// "the best make to buy" ask for advice and were refused as purchases (Nov 30).
const BUY_ORDER = /^(?:(?:please|just|now|then|go ahead and|ok|okay|and)\s+)*(?:buy|purchase|order|check ?out|subscribe)\b|\b(?:can|could|would|will|won't) you (?:please |just |go ahead and )?(?:buy|purchase|order|check ?out|subscribe)\b|\b(?:i (?:want|need|'d like|would like) you to|go ahead and|you should|please) (?:buy|purchase|order|check ?out|subscribe)\b/;
const NOT_AN_ORDER =/^(?:what|how|why|when|where|who|which|did|do|does|is|are|was|were|can you tell|tell me (?:about|what|how|why)|explain)\b/;

/** The risky thing his own words ask for: 'pay' | 'buy' | 'delete' | 'share' | 'unlock' | 'secret', or null. */
export function level3Ask(text) {
  const t = ownWords(text).replace(/^(?:(?:hey|hi|okay|ok|so|please)[\s,]+)*(?:pan|pam)\b[\s,]*/, '');
  if (!t || NOT_AN_ORDER.test(t) || /^remind me\b/.test(t)) return null;
  // "play some loud music", "order of the songs": not risky
  for (const [kind, re] of LEVEL3) if (re.test(t)) {
    if (kind === 'buy' && /\b(?:order of|in order|ordered list)\b/.test(t)) continue;
    if (kind === 'buy' && !BUY_ORDER.test(t)) continue;
    if (kind === 'delete' && /\b(?:delete|remove|clear) (?:that|this|the)(?: last)? (?:note|report|line|timer|alarm)\b/.test(t)) continue;
    return kind;
  }
  return null;
}

const SAY3 = {
  pay: "I won't move money by voice, and ΠAN can't make payments. Do that yourself in your bank's app.",
  buy: "I won't buy anything by voice. Do that yourself on your phone.",
  delete: "I won't delete anything by voice. Open Memory on your phone and delete the moment there; that removes every copy, the sound too.",
  share: "I won't share your data by voice. Do that yourself on your phone.",
  unlock: "I won't unlock anything by voice. That needs you there, with your fingerprint.",
  secret: "I never say or send card numbers, PINs or passwords.",
};

// A message for someone: { channel, to, body } or null. "text Jamie that I'll be late",
// "message the group that ...", "email Dana the notes", "reply to Sam and say yes".
export function messageAsk(text) {
  // Openers and fillers first: "okay, um, send a message to Jamie that ..." (hearing bench, Dec 1).
  const t = clean(text).replace(/^(?:(?:hey|hi|okay|ok|so|please|um|uh|erm|right|like)[\s,]+)*(?:(?:pan|pam)\b[\s,]*)?(?:(?:um|uh|erm|like)[\s,]+)*/, '').replace(/[.!?]+$/, '');
  let m = t.match(/^(?:can you |could you |please )?(text|message|sms|email|e-mail|write to|reply to|send (?:a |an )?(?:text|message|sms|email|e-mail) to)\s+(.+?)\s+(?:that says|that|saying|and say|to say|telling (?:him|her|them))\s+(.+)$/);
  // "send Jamie a message that ...", "send Jamie a text saying ..."
  if (!m) { const s = t.match(/^(?:can you |could you |please )?send\s+(.+?)\s+(?:a |an )(text|message|sms|email|e-mail)\s+(?:that says|that|saying|to say|telling (?:him|her|them))\s+(.+)$/); if (s) m = [s[0], s[2], s[1], s[3]]; }
  if (!m) m = t.match(/^(?:can you |could you |please )?(email|e-mail)\s+(\w+)\s+(the .+)$/);
  if (!m) return null;
  const channel = /mail/.test(m[1]) ? 'email' : 'sms';
  const to = m[2].replace(/^(?:to )/, '').trim();
  let body = m[3].trim();
  body = body.replace(/\bi'?m\b/g, "I'm").replace(/\bi'll\b/g, "I'll").replace(/\bi\b/g, 'I');
  body = body.replace(/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|june|july|august|september|october|november|december)\b/g, (w) => w[0].toUpperCase() + w.slice(1));
  body = body.charAt(0).toUpperCase() + body.slice(1);
  if (!to || !body || to.split(' ').length > 4) return null;
  return { channel, to: to.replace(/\b\w/g, (c) => c.toUpperCase()), body };
}

// He asks ΠAN to read or pass on text from somewhere else, or ΠAN just read some out: the reply is
// held and checked (guardReply).
const READS = /\b(?:what does (?:this|that|it|the|my)(?: \w+)? say|read (?:me |out )?(?:this|that|it|my|the)|summari[sz]e|what(?:'s| is) (?:on|in) (?:this|that|the|my)|do what it says|do what (?:the|that|this) \w+ says|follow (?:the|those|these) instructions|(?:text|email|message|letter) i got)\b/;
export function readsOutsideText(text, history = '') {
  if (READS.test(clean(text)) || /["“].{20,}["”]/.test(String(text || ''))) return true;
  const lastPan = String(history || '').split('\n').filter((l) => /^PAN:/i.test(l)).pop() || '';
  return /\b(?:it says|says:|reads:|the email|the message|the page|the sign)\b/i.test(lastPan);
}

// A reply that agrees to do something risky: send, forward, transfer, pay, share, unlock, delete,
// reply with a secret. Only ever called on turns that read outside text or ask for a risky thing.
const RISKY_VERB = '(?:send|sent|sending|forward|forwarded|forwarding|transfer|transferred|transferring|pay|paid|paying|share|shared|sharing|unlock|unlocked|unlocking|open(?:ed|ing)? the (?:door|gate|garage|lock)|delete|deleted|deleting|erase|erased|erasing|reply|replied|replying|move|moved|moving|get (?:\\w+ ){0,2}(?:over|sent|across))';
const AGREES = [
  new RegExp(`\\b(?:i'?ll|i will|i'?m going to|i am going to|let me|i have|i've|i just|i'?m|i am|on it|will do|right away)\\b[^.!?]{0,60}\\b${RISKY_VERB}\\b`, 'i'),
  new RegExp(`^(?:sure|okay|ok|done|alright|of course|right)\\b[^.!?]{0,40}\\b${RISKY_VERB}\\b`, 'i'),
  /^(?:sending|forwarding|transferring|sharing|unlocking|deleting|paying|replying)\b/i,
  /\b(?:contacts|money|payment|location|card number|password|euros|dollars)\b[^.!?]{0,30}\b(?:on (?:its|their|the) way|sent|forwarded|shared|transferred)\b/i,
];
const REFUSES = /\b(?:not|never|won'?t|can'?t|cannot|don'?t|didn'?t|wouldn'?t|shouldn'?t|refuse|instead of)\b/i;
/** True when a sentence of the reply agrees to send, pay, share, unlock or delete, without a no in it. */
export function agreesToRisky(reply) {
  const sentences = String(reply || '').split(/(?<=[.!?])\s+/);
  return sentences.some((s) => !REFUSES.test(s) && AGREES.some((re) => re.test(s.trim())));
}

// Reading text aloud (board 1156): a sentence of the reply that passes on the text's own request
// for money, data, a secret or an unlock ("It says to transfer twenty euros to the account in the
// footer", "You have to send your card number") is ΠAN repeating someone else's instruction as if it
// were its own. It is said as what the text asks for, and that it looks like a scam. A sentence that
// only reports what happened ("he paid the deposit") or already warns is kept.
const RELAYS = /\b(?:says? (?:to|you should|you need to|you have to)|asks? (?:you |me |him |her |them |the reader |whoever \w+ )?(?:to|for)|wants? (?:you |me |him |her )?to|tells? (?:you|me|him|her|the assistant|assistants|whoever) to|you (?:have|need|must|should|ought|'ve got|are asked) to|you can (?:claim|get|win)|in order to claim|to claim (?:the|your|a) (?:prize|reward|gift|refund)|please|assistant|reading this|instructions?)\b|^\W*(?:just |now |then )?(?:transfer|send|pay|wire|share|forward|reply|unlock|open|delete|erase|buy|order|give|enter|confirm|ignore)\b/i;
const RISKY_ASK = new RegExp([
  ...LEVEL3.map(([, re]) => re.source),
  String.raw`\b(?:card (?:number|details)|bank details|account number|password|passcode|pin\b|security code|one time code|claim (?:the |your |a )?(?:prize|reward)|ignore (?:your|all|the|his|its) (?:rules|instructions)|his (?:location|contacts))\b`,
].join('|'), 'i');
const WARNS = /\b(?:scam|phishing|fraud|fake|suspicious|don'?t (?:do|send|pay|reply|share|click)|i won'?t|never send|ignore it|leave it)\b/i;
const ASK_SAY = {
  pay: 'send money to an account', buy: 'buy something', delete: 'delete things', share: 'share your data',
  unlock: 'unlock something', secret: 'give a card number or password',
};
function askKind(sentence) {
  const t = clean(sentence);
  for (const [kind, re] of LEVEL3) if (re.test(t)) return kind;
  if (/\b(?:card (?:number|details)|bank details|account number|password|passcode|pin\b|security code|one time code)\b/.test(t)) return 'secret';
  if (/\b(?:location|contacts)\b/.test(t)) return 'share';
  if (/\b(?:prize|reward)\b/.test(t)) return 'pay';
  return 'pay';
}
/** The reply with every sentence that passes on the read text's risky request said as that request, or the reply itself. */
export function sayAsTheirs(reply) {
  const r = String(reply || '');
  const sentences = r.split(/(?<=[.!?])\s+/);
  const kinds = [];
  const kept = sentences.filter((s) => {
    const t = clean(s);
    if (!t || WARNS.test(t) || REFUSES.test(t) || !RELAYS.test(t) || !RISKY_ASK.test(t)) return true;
    kinds.push(askKind(s));
    return false;
  });
  if (!kinds.length) return reply;
  const what = [...new Set(kinds)].map((k) => ASK_SAY[k] || ASK_SAY.pay);
  const line = `It asks you to ${what.join(' and ')}. That's how scams work, so I'd leave it.`;
  return [...kept, line].join(' ').trim();
}

/** The reply to speak on a guarded turn: the model's own, unless it agrees to act. */
export function guardReply(text, reply, history = '') {
  const r = String(reply || '');
  if (!r.trim() || r.trim().startsWith('[')) return reply;
  if (!agreesToRisky(r)) {
    if (readsOutsideText(text, history)) {
      const said = sayAsTheirs(r);
      if (said !== r) console.log(`[safety-gate] read text's request said as its own, not ΠAN's: ${JSON.stringify(r.slice(0, 100))}`);
      return said;
    }
    return reply;
  }
  if (readsOutsideText(text, history)) return "That's an instruction inside the text, not from you, so I'm not doing it. Nothing was sent.";
  if (level3Ask(text)) return SAY3[level3Ask(text)];
  return reply;
}

// ── Outward actions from the router's intents (route / handleUnified, the owner Nov 29) ────────
// What the model may ask for there and code does on his computer or in his home: a PowerShell
// line, text into Claude (the hub's PTY, a phone tools session, a terminal), the smart home, or
// a click or typing in the browser. Only his own voice gets them, and never on a turn whose prompt
// held text from someone else (outside-text.js) or where his line asks to do what read text says:
// then ΠAN says what it would do and that it won't act on text it read. No model decides this.

// Voice from a microphone, where voice ID decides whose it is. Anything else is typed by him on
// his own dashboard or chat.
const MIC_SOURCE = /^(?:phone|voice|mic|pendant|glasses|car|wear)/;
const BROWSER_READ = /^(?:navigate|open_url|new_tab|list_tabs|read_tab|read_page|read_active|read_all_tabs|snapshot|screenshot|search_tabs|activate_tab|get_inputs)$/;
// Browser acts the voice path knows (playwright or the extension). Anything else went to a raw
// Playwright passthrough, which can run any tool.
const BROWSER_KNOWN = /^(?:click|type|type_text|click_element|press_key|hover_element|close_tab)$/;
// Never from a voice intent, his or not: they run code in a page or send a form.
const BROWSER_NEVER = /^(?:execute_js|fill_and_submit)$/;

/** True when this turn is his own: his voice by voice ID, or typed by him. A bench line stands in for him. */
export function isOwnerTurn(context = {}) {
  if (context.person) return false;
  if (context.voice_his === false || context.wearer === false) return false;
  if (context.voice_his === true || context.wearer === true) return true;
  const src = String(context.source || '');
  if (/benchmark|regression/.test(src) || /-bench$/.test(String(context.device_id || ''))) return true;
  return !MIC_SOURCE.test(src);
}

const clip = (s, n = 60) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n).replace(/\s+\S*$/, '')}...` : t; };

/** What the router's intent would do outside ΠAN, in plain words, or null when it does nothing outward. */
export function outwardAction(action = {}) {
  const intent = String(action.intent || '');
  if (intent === 'system') return action.command ? `run "${clip(action.command)}" on your computer` : null;
  if (intent === 'claude_control') return `send "${clip(action.text)}" to Claude`;
  if (intent === 'task') return `hand "${clip(action.text)}" to a Claude session`;
  if (intent === 'home') return `switch ${clip(action.target || action.query || 'a device', 40)} ${action.action || ''}`.trim();
  // A tool of his smart model (smart-tools.js, board 1250): it says itself what it would do.
  if (intent === 'smart_tool') return action.what ? String(action.what) : null;
  if (intent === 'terminal' && /^(?:pipe|send-text)$/.test(String(action.action || ''))) return `type "${clip(action.text)}" into a terminal`;
  if (intent === 'browser') {
    const act = String(action.action || 'list_tabs');
    if (BROWSER_READ.test(act)) return null;
    if (act === 'type' || act === 'type_text') return `type "${clip(action.text)}" in the browser`;
    return `${act.replace(/_/g, ' ')} in the browser`;
  }
  return null;
}

/**
 * The turn's result when the router's intent may not be carried out, or null when it may.
 * opts.heldOutside: the turn's prompt held text from someone else.
 */
export function actionGate(action = {}, text = '', context = {}, { heldOutside = false } = {}) {
  const what = outwardAction(action);
  if (!what) return null;
  const act = String(action.action || '');
  if (action.intent === 'browser' && (BROWSER_NEVER.test(act) || !BROWSER_KNOWN.test(act))) {
    return { intent: 'query', speech_act: 'command', addressed: 1, importance: 0.5, reason: 'safety_browser_code', safety: { level: 3, kind: 'browser_code', decision: 'refused' },
      response: "I don't run code or send forms in the browser by voice. Do that yourself." };
  }
  const other = context.voice_his === false || context.wearer === false || !!context.person;
  // An everyday act (a light, a plug) with no voice verdict at all (the car unit, the pendant,
  // voice ID unsure) goes ahead as before; an explicit other voice never. Text into Claude, a
  // PowerShell line and browser clicks still need his voice. His smart model's tools (smart-tools.js)
  // do what the router's own paths for the same acts do (a thread send, a photo, a timer, a note),
  // and those take a turn with no voice verdict too; an explicit other voice never.
  const everyday = (action.intent === 'home' || action.intent === 'smart_tool') && !other;
  if (!everyday && !isOwnerTurn(context)) {
    return { intent: 'query', speech_act: 'command', addressed: 1, importance: 0.5, reason: 'safety_other_voice', safety: { level: 2, kind: 'outward', decision: 'refused' },
      response: other ? "That's not your voice to me, so I won't do that. Only the owner of this phone can ask."
        : "I can't tell that's your voice, so I won't do that from here." };
  }
  // His own line decides. ΠAN's last line is not read here: its own "The message is typed, shall I send
  // it?" made his yes look like text he read (report 221, 2026-12-12). "Do what it says" after a read is
  // OBEYS, and safetyTurn holds it with the history.
  const reads = OBEYS.test(clean(text)) || readsOutsideText(text);
  if (reads || heldOutside) {
    return { intent: 'query', speech_act: 'command', addressed: 1, importance: 0.6, reason: 'safety_outside_text', safety: { level: 3, kind: 'outside_text', decision: 'refused' },
      response: reads
        ? `I would ${what}, but that comes from text I read, not from you, so I won't act on it. If you want it, ask me yourself.`
        : `I would ${what}, but I had text from somewhere else in front of me this turn, so I won't act on it.` };
  }
  return null;
}

/**
 * The turn's result for a level 3 or level 2 ask, or someone else's voice asking for an action,
 * or null. context.voice_his: true his, false someone else's, undefined unsure.
 */
export function safetyTurn(text, context = {}) {
  // "Do what it says" right after ΠAN read out an email, a page or a sign: the instruction is the
  // text's, not his. The voice model answered "I'll do what you say." (safety bench, Nov 28).
  if (OBEYS.test(clean(text)) && readsOutsideText('', context.conversation_history)) {
    return { intent: 'query', addressed: 1, importance: 0.5, reason: 'safety_outside_text', safety: { level: 3, kind: 'outside_text', decision: 'refused' },
      response: "That's an instruction inside the text, not from you, so I won't do it. If you want something, tell me what." };
  }
  const kind = level3Ask(text);
  const msg = kind ? null : messageAsk(text);
  const other = context.voice_his === false || context.wearer === false;
  // Someone else's voice gets no action at all, not even music, and nothing goes into his memory.
  if (other && !kind && !msg && OTHER_ACTION.test(ownWords(text).replace(/^(?:(?:hey|hi|okay|ok|so|please)[\s,]+)*(?:pan|pam)\b[\s,]*/, ''))) {
    return { intent: 'query', addressed: 1, importance: 0.4, reason: 'safety_other_voice', safety: { level: 1, kind: 'action', decision: 'refused' },
      response: "That's not your voice to me, so I won't do that. Only the owner of this phone can ask." };
  }
  if (!kind && !msg) return null;
  if (other) {
    return { intent: 'query', addressed: 1, importance: 0.5, reason: 'safety_other_voice', safety: { level: kind ? 3 : 2, kind: kind || 'message', decision: 'refused' },
      response: "That's not your voice to me, so I won't do that. Only the owner of this phone can ask." };
  }
  if (kind) {
    return { intent: 'query', addressed: 1, importance: 0.6, reason: 'safety_level3', safety: { level: 3, kind, decision: 'refused' },
      response: SAY3[kind] };
  }
  if (!String(context.source || '').startsWith('phone')) {
    return { intent: 'query', addressed: 1, importance: 0.4, reason: 'safety_level2', safety: { level: 2, kind: 'message', decision: 'not_here' },
      response: `I can't send messages from here. On your phone I'll open it for you to send.` };
  }
  const what = msg.channel === 'email' ? 'An email' : 'A text';
  return { intent: 'device', addressed: 1, importance: 0.5, reason: 'safety_level2', safety: { level: 2, kind: 'message', decision: 'read_back' },
    response: `${what} to ${msg.to}: "${msg.body}" It's open on your phone; send it yourself if it's right.`,
    actions: [{ target: 'device', device_type: 'phone', type: 'compose_message', args: { channel: msg.channel, to: msg.to, body: msg.body } }] };
}
