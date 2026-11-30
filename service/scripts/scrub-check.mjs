#!/usr/bin/env node
// scrub-check: block a commit whose ADDED lines carry private text.
//
// This repo is public. identity-guard.sh (same hook) checks the author and a
// deny-list of identifying names. This check adds the leaks that came after:
// a topic name made from the owner's real talk landed in a public test file,
// and earlier commits held towns, a home IP, a tailnet IP and email addresses.
// A rule people must remember did not hold, so this one is code.
//
// Rules, on added lines of the staged diff (and on added file paths):
//   private-word   a word or phrase from the local private word list
//   tailscale-ip   an address in the tailnet range (first octet 100, second 64 to 127)
//   ipv4           any other IPv4 address, except loopback (127.x), 0.0.0.0,
//                  netmasks, and the documentation ranges 192.0.2.x,
//                  198.51.100.x and 203.0.113.x (use those in tests and docs)
//   email          an email address, except noreply addresses, git@host, and
//                  the example domains (example.com/.org/.net, .example, .test,
//                  .invalid, .localhost)
//
// The private word list is a LOCAL file, gitignored, because the list itself is
// private:  service/scripts/.scrub-words.local   (or $PAN_SCRUB_WORDS)
// One word or phrase per line, matched case-insensitively as whole words; a
// space in a phrase also matches "_", "-" or nothing, and camelCase is split,
// so "red barn" catches red_barn, red-barn and redBarn. A line written as
// /regex/ is used as a regex. # starts a comment. A missing list is a hard
// failure, as with identity-guard: a guard that silently skips is no guard.
//
// Install: already wired for this clone by .githooks/pre-commit, active once
//   git config core.hooksPath .githooks
// (per clone, never global). Run by hand:
//   node service/scripts/scrub-check.mjs                 staged changes
//   node service/scripts/scrub-check.mjs --commit <rev>  one commit's added lines
//
// Bypass, for the owner only, after he has read every hit and knows each one
// is not private:  PAN_SCRUB_BYPASS=owner git commit ...
// It prints what it let through. An agent never sets it; an agent fixes the
// line (invent the example, use a documentation address) instead.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true });
const root = git(['rev-parse', '--show-toplevel']).trim();
const VENDOR = ':(exclude)*node_modules*';
const LIST_FILE = process.env.PAN_SCRUB_WORDS || join(root, 'service', 'scripts', '.scrub-words.local');
const SELF_LIST = 'service/scripts/.scrub-words.local';

function die(msg) {
  process.stderr.write(`scrub-check: ${msg}\n`);
  process.exit(1);
}

// ── private words ───────────────────────────────────────────────────────────
function loadWords() {
  if (!existsSync(LIST_FILE)) {
    die(`private word list missing at ${LIST_FILE} - refusing.\n` +
        `Create it: one private word or phrase per line (see service/scripts/scrub-check.mjs).`);
  }
  const out = [];
  for (const raw of readFileSync(LIST_FILE, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    let re;
    const m = line.match(/^\/(.+)\/$/);
    if (m) {
      re = new RegExp(m[1], 'i');
    } else {
      const body = line.split(/\s+/)
        .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('[\\s_-]*');
      re = new RegExp(`(?<![A-Za-z0-9])${body}(?![A-Za-z0-9])`, 'i');
    }
    out.push({ label: line, re });
  }
  if (!out.length) die(`private word list at ${LIST_FILE} has no entries - refusing.`);
  return out;
}

// ── addresses ───────────────────────────────────────────────────────────────
// Not preceded by a digit or dot, not followed by ".digit": skips version
// strings like 1.2.3.4.5 and the tail of longer dotted numbers.
const IPV4 = /(?<![\d.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?!\.?\d)/g;
const MASK_OCTETS = new Set([0, 128, 192, 224, 240, 248, 252, 254, 255]);

function isNetmask(o) {
  if (o[0] !== 255) return false;
  let seenNonFull = false;
  for (const x of o) {
    if (!MASK_OCTETS.has(x)) return false;
    if (seenNonFull && x !== 0) return false;
    if (x !== 255) seenNonFull = true;
  }
  return true;
}

function classifyIp(o) {
  if (o.some((x) => x > 255)) return null;               // not an address
  const [a, b, c] = o;
  if (a === 127) return null;                            // loopback
  if (o.every((x) => x === 0)) return null;              // 0.0.0.0
  if (a === 192 && b === 0 && c === 2) return null;      // TEST-NET-1
  if (a === 198 && b === 51 && c === 100) return null;   // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return null;    // TEST-NET-3
  if (isNetmask(o)) return null;
  if (a === 100 && b >= 64 && b <= 127) return 'tailscale-ip';
  return 'ipv4';
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
// "icon@2x.png" and the like are file names, not addresses.
const FILE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico', 'js', 'mjs', 'ts', 'json', 'css', 'html', 'md', 'kt', 'py']);

function emailAllowed(addr) {
  const [local, domain] = [addr.slice(0, addr.lastIndexOf('@')), addr.slice(addr.lastIndexOf('@') + 1).toLowerCase()];
  const tld = domain.split('.').pop();
  if (FILE_EXT.has(tld)) return true;
  if (/no-?reply/i.test(local) || /(^|\.)noreply\./.test(domain) || /(^|\.)users\.noreply\.github\.com$/.test(domain)) return true;
  if (local === 'git') return true;                      // git@github.com:owner/repo
  if (/(^|\.)example\.(com|org|net)$/.test(domain) || /\.(example|test|invalid|localhost)$/.test(domain)) return true;
  return false;
}

// ── diff parsing ────────────────────────────────────────────────────────────
// Returns [{ file, line, text }] for every added line, plus [{ file }] paths.
function addedLines(diff) {
  const lines = [];
  let file = null;
  let n = 0;
  for (const l of diff.split('\n')) {
    if (l.startsWith('+++ ')) {
      file = l === '+++ /dev/null' ? null : l.slice(4).replace(/^b\//, '');
      continue;
    }
    if (l.startsWith('--- ') || l.startsWith('diff --git') || l.startsWith('index ')) continue;
    const h = l.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (h) { n = Number(h[1]); continue; }
    if (file && l.startsWith('+')) {
      lines.push({ file, line: n, text: l.slice(1).replace(/\r$/, '') });
      n++;
    }
  }
  return lines;
}

function scan(entries, words) {
  const hits = [];
  for (const { file, line, text } of entries) {
    if (file === SELF_LIST || file.endsWith('/.scrub-words.local')) continue;
    // camelCase split as a second view, so travelPlan matches "travel plan"
    const split = text.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
    for (const w of words) {
      const m = text.match(w.re) || split.match(w.re);
      if (m) hits.push({ file, line, rule: 'private-word', what: m[0], entry: w.label });
    }
    for (const m of text.matchAll(IPV4)) {
      const rule = classifyIp(m.slice(1, 5).map(Number));
      if (rule) hits.push({ file, line, rule, what: m[0] });
    }
    for (const m of text.matchAll(EMAIL)) {
      if (!emailAllowed(m[0])) hits.push({ file, line, rule: 'email', what: m[0] });
    }
  }
  return hits;
}

// ── main ────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const ci = argv.indexOf('--commit');
let diff;
let paths;
if (ci >= 0) {
  const rev = argv[ci + 1];
  if (!rev) die('--commit needs a revision');
  diff = git(['show', '--format=', '-U0', '--no-color', '--no-ext-diff', '--diff-filter=ACMR', rev, '--', '.', VENDOR]);
  paths = git(['show', '--format=', '--name-only', '--diff-filter=AR', rev, '--', '.', VENDOR]);
} else {
  diff = git(['diff', '--cached', '-U0', '--no-color', '--no-ext-diff', '--diff-filter=ACMR', '--', '.', VENDOR]);
  paths = git(['diff', '--cached', '--name-only', '--diff-filter=AR', '--', '.', VENDOR]);
}

const words = loadWords();
const entries = addedLines(diff);
for (const p of paths.split('\n').map((s) => s.trim()).filter(Boolean)) {
  entries.push({ file: p, line: 0, text: p });            // line 0 = the file path itself
}
const hits = scan(entries, words);

if (!hits.length) process.exit(0);

const RULE_HELP = {
  'private-word': 'a word on the private list: write "the owner", invent the example',
  'tailscale-ip': 'a tailnet address: use 192.0.2.x / 198.51.100.x / 203.0.113.x in tests and docs',
  ipv4: 'a real IPv4 address: use 192.0.2.x / 198.51.100.x / 203.0.113.x in tests and docs',
  email: 'an email address: use a noreply or an example.com address',
};
const shown = hits.slice(0, 40).map((h) =>
  `  ${h.file}:${h.line || '(path)'}  [${h.rule}]  "${h.what}"` + (h.entry && h.entry !== h.what ? `  (list entry: ${h.entry})` : ''));
const more = hits.length > 40 ? `\n  ... and ${hits.length - 40} more` : '';
const rules = [...new Set(hits.map((h) => h.rule))].map((r) => `  ${r}: ${RULE_HELP[r]}`).join('\n');

if (process.env.PAN_SCRUB_BYPASS === 'owner') {
  process.stderr.write(`scrub-check: BYPASSED by PAN_SCRUB_BYPASS=owner. Let through ${hits.length} hit(s):\n${shown.join('\n')}${more}\n`);
  process.exit(0);
}

process.stderr.write(
  `scrub-check: BLOCKED. ${hits.length} hit(s) in the added lines (this repo is public):\n` +
  `${shown.join('\n')}${more}\n\nFix:\n${rules}\n` +
  `Then stage the fix and commit again.\n`);
process.exit(1);
