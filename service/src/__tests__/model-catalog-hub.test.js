import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { parseOllamaLibrary, sizeBytes, fitFor, hubRows, searchCatalog, refreshCatalog, keptCatalog, due, SMART_MIN_BYTES } from '../model-catalog.js';

// Ollama's library page in its own shape, cut down: capability chips are indigo, size chips light blue.
const chip = (cls, t) => `<span  class="inline-flex ${cls} px-2">${t}</span>`;
const entry = (name, about, caps, sizes) => `<li class="flex"><a href="/library/${name}" class="group"><div title="${name}"><h2><span class="truncate">${name}</span></h2>
  <p class="max-w-lg">${about}</p></div><div>${caps.map((c) => chip('bg-indigo-50 text-indigo-600', c)).join('')}${sizes.map((s) => chip('bg-[#ddf4ff] text-blue-600', s)).join('')}
  <p class="flex"><span>12.3M</span> Pulls <span>2 weeks ago</span></p></div></a></li>`;
const PAGE = `<ul>${entry('qwen3', 'Qwen3 is the latest generation of large language models &amp; more.', ['tools', 'thinking'], ['0.6b', '8b', '14b', '30b', '235b'])}
${entry('nomic-embed-text', 'An embedding model.', ['embedding'], [])}
${entry('gemma3n', 'Gemma 3n for phones.', [], ['e2b', 'e4b'])}
${entry('mixtral', 'Mixture of experts.', ['tools'], ['8x7b'])}
${entry('kimi-k2', 'Runs on Ollama cloud only.', ['cloud'], [])}</ul>`;

const HW = { totalMem: 28.9e9, freeDisk: 400e9 };

describe('the hub part of the model picker', () => {
  it('reads Ollama\'s library page: names, what they do and their sizes, by how the page draws them', () => {
    const lib = parseOllamaLibrary(PAGE);
    expect(lib.map((e) => e.name)).toEqual(['qwen3', 'nomic-embed-text', 'gemma3n', 'mixtral', 'kimi-k2']);
    expect(lib[0]).toMatchObject({ caps: ['tools', 'thinking'], sizes: ['0.6b', '8b', '14b', '30b', '235b'] });
    expect(lib[0].about).toBe('Qwen3 is the latest generation of large language models & more.');
    expect(lib[1].caps).toEqual(['embedding']);
    // The pull count and date chips are neither.
    expect(lib[0].sizes).not.toContain('12.3M');
  });

  it('estimates download sizes from the size tag, and says when it cannot', () => {
    expect(sizeBytes('8b') / 1e9).toBeCloseTo(5.2, 1);
    expect(sizeBytes('30b') / 1e9).toBeCloseTo(19.5, 1);
    expect(sizeBytes('135m') / 1e9).toBeCloseTo(0.09, 2);
    expect(sizeBytes('8x7b') / 1e9).toBeCloseTo(36.4, 1);
    expect(sizeBytes('e2b')).toBeNull();
  });

  it('says in plain words whether a model fits the hub', () => {
    expect(fitFor(5.2e9, HW)).toEqual({ fit: 'fits', line: 'About 5.2 GB. Fits your hub.' });
    expect(fitFor(19.5e9, HW).fit).toBe('slow');
    expect(fitFor(152e9, HW)).toEqual({ fit: 'too_big', line: 'Not enough memory on your hub: it needs about 152 GB and the hub has 29 GB.' });
    expect(fitFor(5e9, { totalMem: 64e9, freeDisk: 3e9 }).fit).toBe('no_disk');
    expect(fitFor(null, HW).fit).toBe('unknown');
  });

  it('makes rows: models already on the hub once, every other library size a download, no embedding or cloud only ones', () => {
    const lib = parseOllamaLibrary(PAGE);
    const rows = hubRows([{ name: 'qwen3:8b', size: 5.2e9 }, { name: 'gpt-oss:20b', size: 13.8e9 }], lib, HW);
    const ids = rows.map((r) => r.id);
    expect(ids).toContain('ollama:qwen3:8b');
    expect(ids).not.toContain('pull:qwen3:8b');
    expect(ids).toContain('pull:qwen3:14b');
    expect(ids.some((i) => i.includes('nomic'))).toBe(false);
    expect(ids.some((i) => i.includes('kimi'))).toBe(false);

    const small = rows.find((r) => r.id === 'ollama:qwen3:8b');
    expect(small).toMatchObject({ source: 'hub', ready: false, needs: 'small', can_smart: false });
    const big = rows.find((r) => r.id === 'ollama:gpt-oss:20b');
    expect(big).toMatchObject({ source: 'hub', ready: true, can_smart: true });

    const d14 = rows.find((r) => r.id === 'pull:qwen3:14b');
    expect(d14).toMatchObject({ source: 'download', needs: 'download', pull_name: 'qwen3:14b', can_smart: false });
    const d30 = rows.find((r) => r.id === 'pull:qwen3:30b');
    expect(d30.can_smart).toBe(true);
    expect(d30.size_bytes).toBeGreaterThanOrEqual(SMART_MIN_BYTES);
    const d235 = rows.find((r) => r.id === 'pull:qwen3:235b');
    expect(d235).toMatchObject({ needs: 'memory', fit: 'too_big' });
    expect(d235.fit_line).toMatch(/^Not enough memory on your hub/);
    // A size the tag cannot tell: still a download, its size comes when it starts.
    expect(rows.find((r) => r.id === 'pull:gemma3n:e2b')).toMatchObject({ needs: 'download', fit: 'unknown' });
  });

  it('a search keeps every source in sight: at most N of each', () => {
    const lib = parseOllamaLibrary(PAGE);
    const cloud = Array.from({ length: 40 }, (_, i) => ({ id: `openrouter:qwen/q${i}`, name: `Qwen ${i}`, source: 'openrouter', maker: 'qwen', ready: true }));
    const rows = [...cloud, ...hubRows([], lib, HW)];
    const found = searchCatalog(rows, 'qwen', { limit: 100, perSource: 10 });
    expect(found.filter((r) => r.source === 'openrouter')).toHaveLength(10);
    expect(found.filter((r) => r.source === 'download').length).toBeGreaterThan(0);
    // Without perSource the downloads fall off the end of a short list.
    expect(searchCatalog(rows, 'qwen', { limit: 20 }).some((r) => r.source === 'download')).toBe(false);
  });

  it('the daily pull keeps Ollama\'s library beside the OpenRouter list; a failed library read keeps the last one', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'cat-')), 'model-catalog.json');
    const or = { data: [{ id: 'x-ai/grok-4.7', name: 'Grok 4.7', architecture: { output_modalities: ['text'] }, pricing: {} }] };
    const ok = async (url) => (String(url).startsWith('https://ollama.com')
      ? { ok: true, status: 200, text: async () => PAGE.repeat(5).replace(/qwen3/g, (m, i) => m) + Array.from({ length: 20 }, (_, i) => entry(`m${i}`, 'x', [], ['1b'])).join('') }
      : { ok: true, status: 200, json: async () => (new URL(url).searchParams.get('providers') ? { data: [] } : or) });
    const r = await refreshCatalog({ fetchImpl: ok, path });
    expect(r.ok).toBe(true);
    const kept = keptCatalog(path);
    expect(kept.ollama.some((e) => e.name === 'qwen3')).toBe(true);
    expect(due(kept, kept.at + 1000)).toBe(false);
    expect(due({ at: kept.at, rows: [] }, kept.at + 1000)).toBe(true);

    const libDown = async (url) => (String(url).startsWith('https://ollama.com') ? { ok: false, status: 503 } : ok(url));
    await refreshCatalog({ fetchImpl: libDown, path });
    expect(keptCatalog(path).ollama.some((e) => e.name === 'qwen3')).toBe(true);
  });
});
