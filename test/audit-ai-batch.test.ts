// Regression tests from the 2026-11-06 security audit.
import { describe, expect, it, vi } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AITranslationService } from '../src/ai/service.js';
import { translateBatch } from '../src/ai/provider.js';
import { parseAISubtitles } from '../src/ai/subtitles.js';
import { normalizeSubtitle } from '../src/shift/formats.js';
import { stripAds } from '../src/shift/ads.js';

const orAnswer = (rows: Array<{ id: number; text: string; skip?: string }>) =>
  Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ translations: rows }) } }] });
const gAnswer = (rows: Array<{ id: number; text: string }>) =>
  Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ translations: rows }) }] } }] });

describe('2026-11-06 audit: AI batch fixes', () => {
  it('POISON: a cue containing "-->" is accepted on input, rejected on output; every run re-bills, beforeGenerate charged once', async () => {
    const src = '1\n00:00:01,000 --> 00:00:02,000\nHello there my friend\n\n2\n00:00:03,000 --> 00:00:04,000\nGo left --> then right, he said\n';
    const cleaned = stripAds(normalizeSubtitle(src)).content;
    const cues = parseAISubtitles(cleaned);
    let calls = 0;
    // mock provider: "translates" by prefixing Arabic and keeping punctuation, as models do with arrows
    const fetcher = vi.fn(async (_u: any, init: any) => { calls++; const body = JSON.parse(init.body); const input = JSON.parse(body.messages[1].content); return orAnswer(input.cues.map((c: any) => ({ id: c.id, text: 'ترجمة ' + c.text }))); });
    const service = new AITranslationService({ cacheDir: await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), 'hai-')), fetch: fetcher as any, sleep: async () => {} });
    let charged = 0;
    const request = { subtitle: cleaned, config: { provider: 'openrouter' as const, apiKey: 'dummy-builtin', model: 'google/gemini-3.5-flash-lite', sourceLanguage: 'auto', targetLanguage: 'ar' }, scope: 'install-A', metadata: { mediaId: 'tt0000001', mediaType: 'movie' as const }, sharePublic: true, beforeGenerate: () => { charged++; } };
    for (let run = 1; run <= 3; run++) {
      const err = await service.translate(request).then(() => 'ok', e => (e as Error).message);
    }
    expect(charged).toBe(1);
    // The arrow no longer fails the batch: one call, and later runs are cache hits.
    expect(calls).toBe(1);
  });

  it('LEFTOVER-AFTER-OMISSION: cues accepted from an omission response are never checked for leftovers', async () => {
    const cues = [
      { id: 1, start: 0, end: 1000, text: 'Where are you going?' },
      { id: 2, start: 1000, end: 2000, text: 'I told you not to come back here.' },
    ];
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(gAnswer([{ id: 1, text: '' }, { id: 2, text: 'I told you not to come back here.' }]))
      .mockResolvedValueOnce(gAnswer([{ id: 1, text: 'إلى أين أنت ذاهب؟' }]))
      .mockResolvedValueOnce(gAnswer([{ id: 2, text: 'قلت لك ألا تعود.' }]));
    const out = await translateBatch(cues, { provider: 'gemini', apiKey: 'k', model: 'gemini-test', sourceLanguage: 'auto', targetLanguage: 'ar' }, { fetch: fetcher, sleep: async () => {} });
    // The English line accepted from the first answer now gets the leftover pass too.
    expect(out).toEqual(['إلى أين أنت ذاهب؟','قلت لك ألا تعود.']);expect(fetcher.mock.calls.length).toBe(3);
  });
});
