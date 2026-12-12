// "Say that again" (say-again.js, board 1260). Dec 8: a question about what he had said to a person,
// right after a reply about that person, read as a repeat (again 0.62, other 0.58) and his last
// reply was said again. Fixed with near lines of that shape in again-labels.json, not a word list.
// Pure: reads the labels file and scores toy vectors; no hub, no embedder.
// Usage: node --test service/src/__tests__/say-again-labels.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-say-again-'));
process.env.PAN_DEV = '1';
const { againFromScores, AGAIN_BAR, AGAIN_K } = await import('../say-again.js');
const { classScores } = await import('../project-focus.js');
const { cosineSimilarity } = await import('../memory/embeddings.js');

const HERE = dirname(fileURLToPath(import.meta.url));
const labels = JSON.parse(readFileSync(join(HERE, '..', 'again-labels.json'), 'utf8'));
const norm = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

test('every language has both classes, and no line is in both', () => {
  for (const [lang, byClass] of Object.entries(labels.lines)) {
    assert.ok(byClass.again?.length > 0, `${lang} again`);
    assert.ok(byClass.near?.length > 0, `${lang} near`);
    const again = new Set(byClass.again.map(norm));
    for (const l of byClass.near) assert.ok(!again.has(norm(l)), `${lang}: "${l}" is in both classes`);
  }
});

test('no line is written twice', () => {
  const seen = new Set();
  for (const byClass of Object.values(labels.lines)) for (const ls of Object.values(byClass)) for (const l of ls) {
    assert.ok(!seen.has(l), `"${l}" twice`);
    seen.add(l);
  }
});

test('near lines ask what the person said or wrote to someone, in every language', () => {
  const want = {
    en: ['what did I say to him?', 'what did I write to her?', 'yeah, what did I uh what did I say to him?', 'what was the last message I sent to Sam?'],
    en_slang: ["what'd I text him"],
    el: ['Τι του έγραψα;'],
    ja: ['彼に何て書いたっけ？'],
    es: ['¿Qué le escribí?'],
    de: ['Was habe ich ihm geschrieben?'],
    fr: ["Qu'est-ce que je lui ai écrit ?"],
    it: ['Cosa gli ho scritto?'],
  };
  for (const [lang, ls] of Object.entries(want)) for (const l of ls) assert.ok(labels.lines[lang].near.includes(l), `${lang} near: "${l}"`);
  // The asks to repeat ΠAN's own words stay on the again side.
  for (const l of ['what did you just say', 'sorry what did you say', 'what did you tell me just now']) assert.ok(labels.lines.en.again.includes(l), l);
});

// A labelled line at exactly this cosine from the line [1, 0].
const at = (c) => [c, Math.sqrt(1 - c * c)];
const refsAt = (cls, cs) => cs.map((c) => ({ cls, v: at(c) }));
const read = (refs) => againFromScores(classScores([1, 0], refs, { cos: cosineSimilarity, k: AGAIN_K }));

test("the Dec 8 shape: a repeat by the old labels, not once near lines like it are close", () => {
  const again = refsAt('again', [0.62, 0.62, 0.62, 0.62, 0.62]);
  const other = refsAt('other', [0.58, 0.58, 0.58, 0.58, 0.58]);
  assert.equal(read([...again, ...other]), true);   // as on Dec 8: led by 0.04, over the bar
  // Near lines of the same shape (what he said to someone) sit closer to such a line than the again lines do.
  assert.equal(read([...again, ...other, ...refsAt('other', [0.80, 0.78, 0.76])]), false);
});

test("a real ask to repeat still leads by the bar (Dec 6, \"What?\": again 0.72, other 0.65)", () => {
  assert.ok(0.72 - 0.65 >= AGAIN_BAR);
  assert.equal(read([...refsAt('again', [0.72, 0.72, 0.72, 0.72, 0.72]), ...refsAt('other', [0.65, 0.65, 0.65, 0.65, 0.65])]), true);
});
