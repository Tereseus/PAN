// Moon phases, worked out by code (no network, no model).
//
// Asked when the next full moon was, the hub model made a date up (Nov 28 2026: it said the
// day he asked). Phase times here follow Meeus, "Astronomical Algorithms" (2nd ed.), chapter 49,
// with the periodic and planetary corrections, good to a minute or two; tonight's phase and how
// much is lit follow chapter 48 (the short form) with the mean arguments of chapter 47.
//
// Pure functions: the caller hands in the moment and his time zone (tools.js hisTimeZone).

const RAD = Math.PI / 180;
const sin = (deg) => Math.sin(deg * RAD);
const cos = (deg) => Math.cos(deg * RAD);
const norm = (deg) => ((deg % 360) + 360) % 360;
const DAY_MS = 86400000;

/** Julian Day of a moment (ms since 1970, UT). */
export const jdOf = (ms) => ms / DAY_MS + 2440587.5;
/** A moment (ms since 1970) from a Julian Day. */
export const msOf = (jd) => (jd - 2440587.5) * DAY_MS;

/**
 * Seconds that dynamical time (TD) runs ahead of UT, for a decimal year. The Espenak and Meeus
 * polynomials (NASA eclipse pages); a few seconds off at most for these years, far inside the
 * minute a phase time is said to.
 */
export function deltaT(year) {
  const y = year;
  if (y >= 2005 && y < 2050) { const t = y - 2000; return 62.92 + 0.32217 * t + 0.005589 * t * t; }
  if (y >= 1986 && y < 2005) { const t = y - 2000; return 63.86 + 0.3345 * t - 0.060374 * t ** 2 + 0.0017275 * t ** 3 + 0.000651814 * t ** 4 + 0.00002373599 * t ** 5; }
  if (y >= 1961 && y < 1986) { const t = y - 1975; return 45.45 + 1.067 * t - t * t / 260 - t ** 3 / 718; }
  if (y >= 1941 && y < 1961) { const t = y - 1950; return 29.07 + 0.407 * t - t * t / 233 + t ** 3 / 2547; }
  if (y >= 1920 && y < 1941) { const t = y - 1920; return 21.20 + 0.84493 * t - 0.076100 * t * t + 0.0020936 * t ** 3; }
  if (y >= 2050 && y < 2150) return -20 + 32 * ((y - 1820) / 100) ** 2 - 0.5628 * (2150 - y);
  return -20 + 32 * ((y - 1820) / 100) ** 2;
}

// The four phases, as the fraction of k (Meeus 49).
export const PHASES = Object.freeze({ new: 0, first: 0.25, full: 0.5, last: 0.75 });

/**
 * The moment of one phase in dynamical time, as a Julian Ephemeris Day (Meeus 49.1 onwards).
 * k is a whole number for a new moon, plus .25 first quarter, .5 full, .75 last quarter;
 * k = 0 is the new moon of 2000 January 6.
 */
export function phaseJDE(k) {
  const T = k / 1236.85;
  const T2 = T * T, T3 = T2 * T, T4 = T3 * T;
  let jde = 2451550.09766 + 29.530588861 * k + 0.00015437 * T2 - 0.000000150 * T3 + 0.00000000073 * T4;
  const E = 1 - 0.002516 * T - 0.0000074 * T2;
  const M = norm(2.5534 + 29.10535670 * k - 0.0000014 * T2 - 0.00000011 * T3);
  const Mp = norm(201.5643 + 385.81693528 * k + 0.0107582 * T2 + 0.00001238 * T3 - 0.000000058 * T4);
  const F = norm(160.7108 + 390.67050284 * k - 0.0016118 * T2 - 0.00000227 * T3 + 0.000000011 * T4);
  const Om = norm(124.7746 - 1.56375588 * k + 0.0020672 * T2 + 0.00000215 * T3);
  const frac = Math.round((k - Math.floor(k)) * 4) / 4;

  let c;
  if (frac === 0 || frac === 0.5) {
    const full = frac === 0.5;
    c = (full ? -0.40614 : -0.40720) * sin(Mp)
      + (full ? 0.17302 : 0.17241) * E * sin(M)
      + (full ? 0.01614 : 0.01608) * sin(2 * Mp)
      + (full ? 0.01043 : 0.01039) * sin(2 * F)
      + (full ? 0.00734 : 0.00739) * E * sin(Mp - M)
      + (full ? -0.00515 : -0.00514) * E * sin(Mp + M)
      + (full ? 0.00209 : 0.00208) * E * E * sin(2 * M)
      - 0.00111 * sin(Mp - 2 * F)
      - 0.00057 * sin(Mp + 2 * F)
      + 0.00056 * E * sin(2 * Mp + M)
      - 0.00042 * sin(3 * Mp)
      + 0.00042 * E * sin(M + 2 * F)
      + 0.00038 * E * sin(M - 2 * F)
      - 0.00024 * E * sin(2 * Mp - M)
      - 0.00017 * sin(Om)
      - 0.00007 * sin(Mp + 2 * M)
      + 0.00004 * sin(2 * Mp - 2 * F)
      + 0.00004 * sin(3 * M)
      + 0.00003 * sin(Mp + M - 2 * F)
      + 0.00003 * sin(2 * Mp + 2 * F)
      - 0.00003 * sin(Mp + M + 2 * F)
      + 0.00003 * sin(Mp - M + 2 * F)
      - 0.00002 * sin(Mp - M - 2 * F)
      - 0.00002 * sin(3 * Mp + M)
      + 0.00002 * sin(4 * Mp);
  } else {
    c = -0.62801 * sin(Mp)
      + 0.17172 * E * sin(M)
      - 0.01183 * E * sin(Mp + M)
      + 0.00862 * sin(2 * Mp)
      + 0.00804 * sin(2 * F)
      + 0.00454 * E * sin(Mp - M)
      + 0.00204 * E * E * sin(2 * M)
      - 0.00180 * sin(Mp - 2 * F)
      - 0.00070 * sin(Mp + 2 * F)
      - 0.00040 * sin(3 * Mp)
      - 0.00034 * E * sin(2 * Mp - M)
      + 0.00032 * E * sin(M + 2 * F)
      + 0.00032 * E * sin(M - 2 * F)
      - 0.00028 * E * E * sin(Mp + 2 * M)
      + 0.00027 * E * sin(2 * Mp + M)
      - 0.00017 * sin(Om)
      - 0.00005 * sin(Mp - M - 2 * F)
      + 0.00004 * sin(2 * Mp + 2 * F)
      - 0.00004 * sin(Mp + M + 2 * F)
      + 0.00004 * sin(Mp - 2 * M)
      + 0.00003 * sin(Mp + M - 2 * F)
      + 0.00003 * sin(3 * M)
      + 0.00002 * sin(2 * Mp - 2 * F)
      + 0.00002 * sin(Mp - M + 2 * F)
      - 0.00002 * sin(3 * Mp + M);
    const W = 0.00306 - 0.00038 * E * cos(M) + 0.00026 * cos(Mp) - 0.00002 * cos(Mp - M) + 0.00002 * cos(Mp + M) + 0.00002 * cos(2 * F);
    c += frac === 0.25 ? W : -W;
  }

  // The planetary arguments, the same for all four phases.
  const A = [
    [299.77 + 0.107408 * k - 0.009173 * T2, 0.000325],
    [251.88 + 0.016321 * k, 0.000165],
    [251.83 + 26.651886 * k, 0.000164],
    [349.42 + 36.412478 * k, 0.000126],
    [84.66 + 18.206239 * k, 0.000110],
    [141.74 + 53.303771 * k, 0.000062],
    [207.14 + 2.453732 * k, 0.000060],
    [154.84 + 7.306860 * k, 0.000056],
    [34.52 + 27.261239 * k, 0.000047],
    [207.19 + 0.121824 * k, 0.000042],
    [291.34 + 1.844379 * k, 0.000040],
    [161.72 + 24.198154 * k, 0.000037],
    [239.56 + 25.513099 * k, 0.000035],
    [331.55 + 3.592518 * k, 0.000023],
  ];
  let extra = 0;
  for (const [arg, amp] of A) extra += amp * sin(norm(arg));
  return jde + c + extra;
}

/** The moment of phase k in UT, ms since 1970. */
export function phaseTime(k) {
  const jde = phaseJDE(k);
  const year = 2000 + (jde - 2451545) / 365.25;
  return msOf(jde - deltaT(year) / 86400);
}

const kNear = (ms) => Math.floor(((jdOf(ms) - 2451545) / 365.25) * 12.3685);

/** The first phase of this kind after the moment: { k, ms }. */
export function nextPhase(ms, phase) {
  const f = PHASES[phase];
  let k = kNear(ms) - 2 + f;
  while (phaseTime(k) <= ms) k += 1;
  while (phaseTime(k - 1) > ms) k -= 1;
  return { k, ms: phaseTime(k) };
}

/** The last phase of this kind at or before the moment: { k, ms }. */
export function prevPhase(ms, phase) {
  const n = nextPhase(ms, phase);
  return { k: n.k - 1, ms: phaseTime(n.k - 1) };
}

/** How much of the moon is lit at a moment, 0 to 1 (Meeus 48.4 with 48.1; arguments from 47). */
export function illumination(ms) {
  const jd = jdOf(ms);
  const T = (jd + deltaT(2000 + (jd - 2451545) / 365.25) / 86400 - 2451545) / 36525;
  const D = norm(297.8501921 + 445267.1114034 * T - 0.0018819 * T * T + T ** 3 / 545868 - T ** 4 / 113065000);
  const M = norm(357.5291092 + 35999.0502909 * T - 0.0001536 * T * T + T ** 3 / 24490000);
  const Mp = norm(134.9633964 + 477198.8675055 * T + 0.0087414 * T * T + T ** 3 / 69699 - T ** 4 / 14712000);
  const i = 180 - D - 6.289 * sin(Mp) + 2.100 * sin(M) - 1.274 * sin(2 * D - Mp) - 0.658 * sin(2 * D) - 0.214 * sin(2 * Mp) - 0.110 * sin(D);
  return (1 + cos(i)) / 2;
}

const NAMES = { new: 'new moon', first: 'first quarter', full: 'full moon', last: 'last quarter' };

/**
 * The phase at a moment: { name, phase, lit, waxing, prev, next }. `phase` is one of new, first,
 * full, last when the nearest of those is less than a day away; else null with `name` a waxing or
 * waning crescent or gibbous. `lit` is 0 to 1.
 */
export function moonNow(ms) {
  const around = Object.keys(PHASES).map((p) => ({ p, prev: prevPhase(ms, p).ms, next: nextPhase(ms, p).ms }));
  let near = null;
  for (const a of around) {
    for (const t of [a.prev, a.next]) {
      const d = Math.abs(t - ms);
      if (d < DAY_MS && (!near || d < near.d)) near = { p: a.p, d };
    }
  }
  const last = around.reduce((best, a) => (!best || a.prev > best.prev ? a : best), null);
  const waxing = last.p === 'new' || last.p === 'first';
  const name = near ? NAMES[near.p]
    : last.p === 'new' ? 'waxing crescent' : last.p === 'first' ? 'waxing gibbous' : last.p === 'full' ? 'waning gibbous' : 'waning crescent';
  return { name, phase: near ? near.p : null, lit: illumination(ms), waxing };
}

// ---- the question --------------------------------------------------------------------------

const plain = (s) => String(s || '').toLowerCase().replace(/[‘’]/g, "'").replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();

// Named moons and other things that only share the word: an answer about the next full moon
// would be wrong for "the next blood moon" (an eclipse) or "the harvest moon".
const NOT_PHASE = /\b(?:blood|blue|super|harvest|hunter'?s?|wolf|snow|worm|pink|flower|strawberry|buck|sturgeon|cold|beaver|black|micro|sailor|keith|paper) moons?\b|\beclipse|\bmoon (?:landing|landings|walk|walker|river|pie|boots?|bay|unit|base|mission|rocket|shot|knight|sonata)\b|\bhalf moon bay\b|\b(?:party|parties|sonata|song|album|movie|film|tattoo|emoji|pose|yoga|salutation)\b/;

/**
 * What a line asks about the moon, or null.
 *   { kind: 'full'|'new'|'first'|'last'|'quarter'|'now', when: 'next'|'last'|'is'|'now', word }
 * `word` is how he named the phase ("full moon", "half moon"), for the answer.
 */
export function moonAsk(text) {
  const t = plain(text);
  if (!/\b(?:moon|moons|lunar)\b/.test(t)) return null;
  if (NOT_PHASE.test(t)) return null;

  let kind = null, word = '';
  if (/\bfull moons?\b|\bmoon (?:is |be |going to be |gonna be )?full\b/.test(t)) { kind = 'full'; word = 'full moon'; }
  else if (/\bnew moons?\b|\bmoon (?:is |be )?new\b/.test(t)) { kind = 'new'; word = 'new moon'; }
  else if (/\bfirst quarter\b/.test(t)) { kind = 'first'; word = 'first quarter moon'; }
  else if (/\b(?:last|third) quarter\b/.test(t)) { kind = 'last'; word = 'last quarter moon'; }
  else if (/\b(?:half|quarter) moons?\b/.test(t)) { kind = 'quarter'; word = /\bhalf\b/.test(t) ? 'half moon' : 'quarter moon'; }

  // Today's phase: "what phase is the moon", "what's the moon tonight", "how full is the moon".
  const nowAsk = /\b(?:moon ?phase|moon'?s phase|phase of (?:the )?moon|lunar phase|phase (?:is|of) (?:the )?moon|what phase|which phase|phase is it)\b/.test(t)
    || /\b(?:waxing|waning|crescent|gibbous)\b/.test(t)
    || /\bhow (?:full|much of (?:the )?moon|bright|lit)\b/.test(t)
    || /\b(?:what'?s|what is|how'?s|how is|what does) (?:the )?moon (?:like |doing |look like |looking like )?(?:tonight|today|right now|now|this evening)\b/.test(t)
    || /\bwhat'?s (?:the )?moon (?:at|doing)\b/.test(t);

  if (!kind) return nowAsk ? { kind: 'now', when: 'now', word: 'moon' } : null;

  // A phase named, now a question about it: when, is it, how long until.
  const asks = /\b(?:when|what (?:day|date|time|night)|which (?:day|night)|how long|how many days|next|upcoming|coming|is it|is there|is tonight|is today|is the moon|will (?:it|there|the moon|tonight)|are we|tell me|do you know|did we|was there|was it|last|previous|this month|this week|tonight)\b/.test(t)
    || nowAsk;
  if (!asks) return null;

  const rest = t.replace(/\b(?:last|third) quarter\b/g, ' ');
  const past = /\bwhen was\b|\bwhen did\b|\bdid we (?:just )?have\b|\bwas there\b|\bwas it\b|\bhow long ago\b|\bhow many days (?:since|ago)\b|\b(?:last|previous|most recent|latest) (?:full|new|half|quarter|first|moon)\b/.test(rest)
    && !/\bnext\b/.test(rest);
  const yesNo = /^(?:(?:hey|hi|okay|ok|so|um|uh) )*(?:pan |pam )?(?:is it|is there|is tonight|is today|is the moon|will (?:it|there|the moon|tonight)|are we|do we have)\b/.test(t);
  const when = past ? 'last' : yesNo ? 'is' : 'next';
  return { kind, when, word };
}

// ---- the answer ----------------------------------------------------------------------------

function parts(ms, tz) {
  ms = Math.round(ms / 60000) * 60000;   // to the nearest minute, not cut down
  const f = (opts) => {
    try { return new Intl.DateTimeFormat('en-US', { timeZone: tz || undefined, ...opts }).format(new Date(ms)); }
    catch { return new Intl.DateTimeFormat('en-US', opts).format(new Date(ms)); }
  };
  return {
    day: f({ year: 'numeric', month: '2-digit', day: '2-digit' }),
    year: f({ year: 'numeric' }),
    date: f({ weekday: 'long', month: 'long', day: 'numeric' }),
    time: f({ hour: 'numeric', minute: '2-digit' }),
    iso: f({ year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
  };
}

/** "on Friday, December 4, at 1:15 PM"; "today, at 1:15 PM"; "tomorrow, Friday, December 4, at ..." */
function whenWords(ms, nowMs, tz, withTime = true) {
  const p = parts(ms, tz), n = parts(nowMs, tz), tm = parts(nowMs + DAY_MS, tz), ym = parts(nowMs - DAY_MS, tz);
  const year = p.year !== n.year ? `, ${p.year}` : '';
  const at = withTime ? `, at ${p.time}` : '';
  if (p.day === n.day) return `today${at}`;
  if (p.day === tm.day) return `tomorrow, ${p.date}${at}`;
  if (p.day === ym.day) return `yesterday, ${p.date}`;
  return `on ${p.date}${year}${at}`;
}

const pct = (lit) => Math.round(lit * 100);

/** "Tonight the moon is a waxing crescent, about 20 percent lit." */
export function tonightWords(ms) {
  const m = moonNow(ms);
  const lit = pct(m.lit);
  if (m.phase === 'new') return 'Tonight is a new moon, so the moon is dark';
  if (m.phase === 'full') return `Tonight is a full moon, about ${lit} percent lit`;
  if (m.phase) return `Tonight the moon is at its ${m.name}, about ${lit} percent lit`;
  return `Tonight the moon is a ${m.name}, about ${lit} percent lit`;
}

/** The next (or last) phase the ask names: { phase, ms }. 'quarter' takes the nearer quarter. */
function eventFor(kind, ms, past) {
  const pick = (p) => ({ phase: p, ms: (past ? prevPhase(ms, p) : nextPhase(ms, p)).ms });
  if (kind !== 'quarter') return pick(kind);
  const a = pick('first'), b = pick('last');
  return past ? (a.ms > b.ms ? a : b) : (a.ms < b.ms ? a : b);
}

/** The finished sentences for an ask at a moment, in his zone (no full stops). */
export function moonSentences(ask, nowMs, tz) {
  if (!ask) return [];
  if (ask.kind === 'now') return [tonightWords(nowMs)];
  const which = (phase) => (ask.kind === 'quarter' ? `, the ${NAMES[phase]},` : '');
  if (ask.when === 'last') {
    const e = eventFor(ask.kind, nowMs, true);
    return [`The last ${ask.word}${which(e.phase)} was ${whenWords(e.ms, nowMs, tz, false)}`];
  }
  const e = eventFor(ask.kind, nowMs, false);
  // "The next last quarter moon" is hard to follow said out loud.
  const next = `The ${ask.kind === 'last' ? 'coming' : 'next'} ${ask.word}${which(e.phase)} is ${whenWords(e.ms, nowMs, tz)}`;
  if (ask.when === 'is') {
    const m = moonNow(nowMs);
    const yes = ask.kind === 'quarter' ? (m.phase === 'first' || m.phase === 'last') : m.phase === ask.kind;
    const tonight = tonightWords(nowMs);
    const lower = tonight[0].toLowerCase() + tonight.slice(1);
    return yes ? [`Yes, ${lower}`] : [`No, ${lower}`, next];
  }
  // The one he asked about came earlier today: say so as well as the next one.
  const before = eventFor(ask.kind, nowMs, true);
  if (parts(before.ms, tz).day === parts(nowMs, tz).day) {
    return [`The ${ask.word}${which(before.phase)} was today, at ${parts(before.ms, tz).time}`, next];
  }
  return [next];
}

/**
 * The block for the model. Ends each finished sentence with Out loud: "..." (sums.js outLoud),
 * so a reply that gives another date is put back to these words (sums.js keepFigures).
 */
export function moonBlock(ask, nowMs, tz) {
  if (!ask) return '';
  const said = moonSentences(ask, nowMs, tz);
  if (!said.length) return '';
  const m = moonNow(nowMs);
  const facts = [];
  facts.push(`now (${tz || 'local'}): ${m.name}, ${pct(m.lit)} percent lit, ${m.waxing ? 'waxing' : 'waning'}`);
  for (const p of Object.keys(PHASES)) {
    facts.push(`${NAMES[p]}: last ${parts(prevPhase(nowMs, p).ms, tz).iso}, next ${parts(nextPhase(nowMs, p).ms, tz).iso}`);
  }
  return '\nMOON - worked out by code from the moon\'s orbit, it is right to a minute or two. Use the words after "Out loud" as they are: do not work out or change any date.\n'
    + `- ${facts.join('; ')}.\n`
    + said.map((s) => `- Out loud: "${s}"\n`).join('');
}
