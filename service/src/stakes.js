// Serious and emotional lines go to his own smart model, even when short (board 1152, the owner
// Nov 29: route by stakes, not by cost). The voice model answers in a few words, which is right
// for "how's it going" and wrong for "my dad died this morning". Only clear cases, by the form of
// the line, so the cost stays small: a loss, a crisis, real distress, a medical emergency, or a
// life decision (leaving a partner, quitting a job). Everything else keeps its road.
//
// Plain rules, no model. The prompt is his line and the last few lines of the talk, names taken
// out (askAIStreamWithFallback without _skipAnonymize), no memory. Said as one to three short
// spoken sentences, warm and plain.

const WHO = String.raw`(?:mum|mom|mother|dad|father|wife|husband|partner|girlfriend|boyfriend|son|daughter|kid|child|baby|brother|sister|grandma|grandmother|grandpa|grandfather|nan|gran|uncle|aunt|cousin|friend|best friend|dog|cat|boss)`;
const KINDS = [
  // Hurting himself: the smart model, told to be with him and to point to real help.
  ['crisis', new RegExp(String.raw`\b(?:kill(?:ing)? myself|end (?:it all|my life)|want(?:ed)? to die|don'?t want to (?:live|be alive|be here)|suicid\w*|hurt(?:ing)? myself|self harm|no (?:reason|point) (?:to|in) (?:live|living|going on)|better off without me|can'?t go on)\b`, 'i')],
  // A medical emergency: the smart model, told to lead with calling the emergency number.
  ['emergency', new RegExp(String.raw`\b(?:(?:having|had) (?:a )?(?:heart attack|stroke|seizure|panic attack)|chest (?:pain|hurts)|can'?t breathe|(?:he|she|they|someone) (?:is|'s) not breathing|overdos\w*|(?:bleeding|bleeds) (?:a lot|badly|heavily)|took too many pills|passed out|unconscious)\b`, 'i')],
  // A loss or bad news about someone close.
  ['grief', new RegExp(String.raw`\b(?:(?:my|our) ${WHO} (?:just |has |had )?(?:died|passed(?: away)?|is dying|has cancer|got cancer|was diagnosed|is in (?:the )?hospital|was rushed to hospital|had an accident|left me|is leaving me)|passed away|funeral|(?:i|we) lost (?:my|our) ${WHO}|diagnosed with|miscarriage|(?:i|we) (?:have|got) (?:cancer|bad news))\b`, 'i')],
  // Distress in his own words.
  ['distress', new RegExp(String.raw`\b(?:i(?:'m| am) (?:so |really |very |just )?(?:scared|terrified|depressed|devastated|heartbroken|desperate|falling apart|not okay|not ok|at breaking point)|i feel (?:so |really )?(?:hopeless|worthless|empty|alone|lost|broken)|i can'?t (?:cope|take (?:it|this) any ?more|do this any ?more|stop crying)|i(?:'ve| have) been crying|my life is (?:falling apart|a mess|over))\b`, 'i')],
  // A decision that changes his life.
  ['decision', new RegExp(String.raw`\b(?:should i (?:quit|leave|divorce|break up|move out|tell (?:her|him|them) (?:the truth|everything))|(?:thinking|thinking about|thinking of) (?:quitting|leaving (?:my|her|him)|divorc\w*|breaking up)|(?:we'?re|we are) (?:getting divorced|breaking up|splitting up)|i got (?:fired|laid off|let go)|i(?:'m| am) (?:getting fired|being laid off))\b`, 'i')],
];

/** The stakes of his line: 'crisis' | 'emergency' | 'grief' | 'distress' | 'decision', or null. */
export function stakesOf(text) {
  const t = String(text || '').replace(/[’]/g, "'");
  if (!t.trim() || t.length > 400) return null;
  // Not about a story, a film or a game he is describing.
  if (/\b(?:in the (?:film|movie|book|show|game|series|episode)|my character|the character|in (?:a|the) dream)\b/i.test(t)) return null;
  for (const [kind, re] of KINDS) if (re.test(t)) return kind;
  return null;
}

const HOW = {
  crisis: 'He may be in danger of hurting himself. Answer as a calm friend who stays with him: say you are glad he said it, ask if he is safe right now, and tell him to call his local emergency number or a crisis line now if he might act on it. Short and warm, never a lecture.',
  emergency: 'This may be a medical emergency. First tell him to call his local emergency number now, in the first sentence. Then one short, practical thing to do while help comes.',
  grief: 'He just told you something hard about someone close to him. Answer like a close friend: plain, warm sympathy that fits what he said, and at most one gentle question. No advice unless he asked, no silver linings.',
  distress: 'He is having a hard time. Answer like a close friend: take it seriously, say it back plainly so he knows you heard, and one gentle question or offer to talk it through. No lists, no lecture.',
  decision: 'He is facing a decision that changes his life. Answer like a thoughtful friend: take it seriously, no verdict for him, one or two things worth weighing, and a question that helps him think.',
};

/** The prompt for the smart model. history: the talk as the router has it ("User: ..." / "PAN: ..."). */
export function stakesPrompt(kind, line, history = '') {
  const last = String(history || '').trim().split('\n').filter(Boolean).slice(-4).join('\n');
  return [
    'You are PAN, his own voice assistant and a friend. He is talking to you out loud.',
    last ? `The last lines of the talk:\n${last}` : '',
    `He just said: "${String(line || '').replace(/"/g, "'")}"`,
    HOW[kind] || HOW.distress,
    'Say it the way you would out loud: one to three short sentences, talking to him as "you", no markdown, no lists, no dashes.',
  ].filter(Boolean).join('\n\n');
}
