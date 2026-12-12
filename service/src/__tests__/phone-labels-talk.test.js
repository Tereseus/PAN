// The labelled lines phone-use.js deviceAsk reads (board 1337): plain talk is in "other", the held-out
// lines of the bench are in no labels file, and phone-use.js reads both files. Pure: files only, no
// embedder (the scores are the bench's job: evals/phone/talk_bench.mjs).
// Run with: node --test src/__tests__/phone-labels-talk.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';

const here = new URL('.', import.meta.url);
const read = (p) => JSON.parse(readFileSync(new URL(p, here), 'utf8'));
const base = read('../phone-labels.json');
const talk = read('../phone-labels-talk.json');
const heldOld = read('../evals/phone/heldout.json');
const heldNew = read('../evals/phone/heldout-talk.json');
const CLASSES = ['phone', 'other', 'computer'];
const linesOf = (f, cls) => Object.values(f.lines).flatMap((by) => (cls ? by[cls] || [] : Object.values(by).flat()));

test('phone-use.js reads both labels files for the device asks', () => {
  const src = readFileSync(new URL('../phone-use.js', here), 'utf8');
  assert.match(src, /PHONE_LABEL_FILES = \['phone-labels\.json', 'phone-labels-talk\.json'\]/);
  assert.match(src, /labelSet\('phone-label', PHONE_LABEL_FILES\.map/);
});

test('the talk file only has the three classes the label set knows', () => {
  for (const by of Object.values(talk.lines)) for (const c of Object.keys(by)) assert.ok(CLASSES.includes(c), c);
  assert.deepEqual(Object.keys(talk.classes).sort(), [...CLASSES].sort());
});

test('plain talk goes to "other" in five languages, short ones and near misses too', () => {
  for (const lang of ['en', 'el', 'ja', 'es', 'de']) assert.ok((talk.lines[lang]?.other || []).length >= 8, lang);
  const other = linesOf(talk, 'other');
  assert.ok(other.length >= 100, `${other.length} talk lines`);
  // Short answers like "mhm" (no ask in them at all).
  assert.ok(other.filter((t) => t.split(/\s+/).length <= 2).length >= 10);
  // Near misses: an app, the phone or a computer named in passing.
  const named = other.filter((t) => /WhatsApp|Instagram|Viber|Spotify|YouTube|Maps|LINE|phone|app|laptop|computer|desktop|κινητό|λάπτοπ|スマホ|インスタ|パソコン|Laptop|portátil/i.test(t));
  assert.ok(named.length >= 20, `${named.length} near misses`);
});

test('a language with talk also has asks, so no language sits on one side only', () => {
  const asks = (lang) => [...(talk.lines[lang]?.phone || []), ...(base.lines[lang]?.phone || [])].length;
  for (const lang of Object.keys(talk.lines)) assert.ok(asks(lang) >= 3, lang);
});

test('no line twice, and no held-out line in a labels file', () => {
  const all = [...linesOf(base), ...linesOf(talk)];
  assert.equal(new Set(all).size, all.length, 'a labelled line is there twice');
  const labelled = new Set(all.map((t) => t.trim().toLowerCase()));
  for (const h of [heldOld, heldNew]) for (const t of Object.values(h).flat()) assert.ok(!labelled.has(t.trim().toLowerCase()), `held-out line in the labels: ${t}`);
});

test('the new held-out set has asks that must pass and talk that must not, in five languages', () => {
  assert.ok(heldNew.phone.length >= 15 && heldNew.computer.length >= 5 && heldNew.other.length >= 30);
  for (const re of [/[α-ω]/i, /[ぁ-んァ-ン一-龯]/, /ñ|á|é|í|ó|ú/, /ä|ö|ü|ß|ich|der|die|das/i]) {
    assert.ok(heldNew.phone.some((t) => re.test(t)), `phone ask ${re}`);
    assert.ok(heldNew.other.some((t) => re.test(t)), `talk ${re}`);
  }
});
