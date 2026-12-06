import { describe, it, expect } from 'vitest';
import { mkdtempSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { openRouterRows, pullOpenRouter, searchCatalog, mergeCatalog, due, benchFor, refreshCatalog, keptCatalog, inCatalog, DAY_MS } from '../model-catalog.js';
import { openRouterTarget } from '../llm.js';

// A made-up OpenRouter list in its own shape: prices per token as strings.
const LIST = [
  { id: 'deepseek/deepseek-v4.1-flash', name: 'DeepSeek: V4.1 Flash', context_length: 128000, pricing: { prompt: '0.0000002', completion: '0.0000008' }, architecture: { output_modalities: ['text'] } },
  { id: 'x-ai/grok-4.7', name: 'xAI: Grok 4.7', context_length: 256000, pricing: { prompt: '0.000003', completion: '0.000015' }, architecture: { output_modalities: ['text'] } },
  { id: 'meta/llama-5-70b', name: 'Meta: Llama 5 70B', context_length: 131072, pricing: { prompt: '0.0000006', completion: '0.0000006' }, architecture: { modality: 'text->text' } },
  { id: 'openai/gpt-image-3', name: 'OpenAI: GPT Image 3', pricing: { prompt: '0.00001' }, architecture: { output_modalities: ['image'] } },
  { id: 'openrouter/auto', name: 'Auto Router', pricing: { prompt: '-1', completion: '-1' }, architecture: { output_modalities: ['text'] } },
];

const fakeFetch = (lists) => async (url) => {
  const u = new URL(url);
  const p = u.searchParams.get('providers');
  const body = p ? { data: (lists[p] || []).map((id) => ({ id })) } : { data: LIST };
  return { ok: true, status: 200, json: async () => body };
};

describe('model catalog', () => {
  it('makes rows from OpenRouter: text models only, prices per million, our numbers when we have them', () => {
    const rows = openRouterRows(LIST);
    expect(rows.map((r) => r.id)).toEqual(['openrouter:deepseek/deepseek-v4.1-flash', 'openrouter:x-ai/grok-4.7', 'openrouter:meta/llama-5-70b', 'openrouter:openrouter/auto']);
    const ds = rows[0];
    expect(ds.name).toBe('V4.1 Flash');
    expect(ds.price_in).toBe(0.2);
    expect(ds.price_out).toBe(0.8);
    expect(ds.context).toBe(128000);
    expect(ds.bench.right_pct).toBe(96);
    expect(rows[1].bench.right_pct).toBe(92);        // Grok with a K: an ordinary OpenRouter row
    expect(rows[2].bench).toBeNull();
    expect(rows[3].price_in).toBeNull();               // OpenRouter's -1 is not a price
  });

  it('adds Cerebras and Groq rows for the models OpenRouter runs on their chips', async () => {
    const { rows, counts } = await pullOpenRouter({ fetchImpl: fakeFetch({ Cerebras: ['meta/llama-5-70b'], Groq: ['meta/llama-5-70b', 'x-ai/grok-4.7'] }) });
    expect(counts).toEqual({ openrouter: 5, cerebras: 1, groq: 2 });
    const chip = rows.filter((r) => r.chip);
    expect(chip.map((r) => r.id)).toEqual(['openrouter:meta/llama-5-70b@cerebras', 'openrouter:meta/llama-5-70b@groq', 'openrouter:x-ai/grok-4.7@groq']);
    expect(chip[0].name).toBe('Llama 5 70B on Cerebras');
    expect(chip[0].price_in).toBeNull();
  });

  it('ignores a chip list that is the whole list (the filter was not applied)', async () => {
    const { counts, rows } = await pullOpenRouter({ fetchImpl: fakeFetch({ Cerebras: LIST.map((m) => m.id), Groq: [] }) });
    expect(counts.cerebras).toBe(0);
    expect(rows.some((r) => r.chip)).toBe(false);
  });

  it('searches by every word, ready and tested first', () => {
    const kept = { at: 1, rows: openRouterRows(LIST) };
    const own = [{ id: 'anthropic:claude-sonnet-5-5', name: 'Claude Sonnet', kind: 'terminal', bench: 'Our test: 20 of 20 project questions right.' },
      { id: 'anthropic:claude-haiku-5-5', name: 'Claude Haiku', kind: 'terminal' }];
    const rows = mergeCatalog(own, kept, { connected: false });
    expect(rows.find((r) => r.id.includes('grok')).needs).toBe('openrouter');
    const all = searchCatalog(rows);
    expect(all.slice(0, 2).map((r) => r.name)).toEqual(['Claude Sonnet', 'Claude Haiku']);   // the person's own, in their order
    expect(all[2].id).toBe('openrouter:deepseek/deepseek-v4.1-flash');                        // tested before untested
    expect(searchCatalog(rows, 'GROK').map((r) => r.id)).toEqual(['openrouter:x-ai/grok-4.7']);
    expect(searchCatalog(rows, 'llama 70b').length).toBe(1);
    expect(searchCatalog(rows, 'nothing like this')).toEqual([]);
    // One letter off finds it when nothing else does (he typed "Quen").
    expect(searchCatalog(rows, 'Lama').map((r) => r.id)).toEqual(searchCatalog(rows, 'llama').map((r) => r.id));
    expect(searchCatalog(rows, 'deepsek').length).toBeGreaterThan(0);
    expect(searchCatalog(rows, 'xyzq')).toEqual([]);
    expect(rows.find((r) => r.id.includes('llama')).bench_text).toBe('Not tested by ΠAN yet.');
    const on = mergeCatalog(own, kept, { connected: true });
    expect(on.every((r) => r.ready)).toBe(true);
  });

  it('a choice the person already has wins over the same OpenRouter id', () => {
    const kept = { rows: openRouterRows(LIST) };
    const rows = mergeCatalog([{ id: 'openrouter:deepseek/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash (OpenRouter)', kind: 'openrouter' }], kept, { connected: true });
    expect(rows.filter((r) => r.id === 'openrouter:deepseek/deepseek-v4.1-flash').length).toBe(1);
    expect(rows[0].bench.right_pct).toBe(96);
  });

  it('is due once a day', () => {
    expect(due(null)).toBe(true);
    expect(due({ at: 1000, ollama: [] }, 1000 + 60_000)).toBe(false);
    expect(due({ at: 1000, ollama: [] }, 1000 + DAY_MS)).toBe(true);
  });

  it('keeps the last good list when a pull fails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'catalog-'));
    const path = join(dir, 'model-catalog.json');
    const ok = await refreshCatalog({ fetchImpl: fakeFetch({}), path, now: () => 5 });
    expect(ok.ok).toBe(true);
    expect(keptCatalog(path).at).toBe(5);
    expect(inCatalog('openrouter:x-ai/grok-4.7', keptCatalog(path))).toBe(true);
    const bad = await refreshCatalog({ fetchImpl: async () => ({ ok: false, status: 503 }), path, now: () => 9 });
    expect(bad.ok).toBe(false);
    expect(keptCatalog(path).at).toBe(5);
    expect(existsSync(`${path}.new`)).toBe(false);
  });

  it('our numbers ignore the chip on the id', () => {
    expect(benchFor('deepseek/deepseek-v4.1-flash@groq').right_pct).toBe(96);
    expect(benchFor('someone/unknown')).toBeNull();
  });

  it('a chip row asks OpenRouter for that chip first, a plain one for the fastest', () => {
    expect(openRouterTarget('meta/llama-5-70b@cerebras')).toEqual({ model: 'meta/llama-5-70b', provider: { order: ['cerebras'], allow_fallbacks: true } });
    expect(openRouterTarget('deepseek/deepseek-v4.1-flash')).toEqual({ model: 'deepseek/deepseek-v4.1-flash', provider: { sort: 'throughput' } });
  });
});
