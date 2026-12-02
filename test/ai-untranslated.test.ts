import { describe, expect, it, vi } from 'vitest';
import { translateBatch, untranslatedCues } from '../src/ai/provider.js';
import type { AIConfig } from '../src/ai/types.js';

const config: AIConfig = { provider: 'gemini', apiKey: 'test-api-secret', model: 'gemini-test', sourceLanguage: 'auto', targetLanguage: 'ar' };
const cues = [
  { id: 1, start: 0, end: 1000, text: 'Where are you going?' },
  { id: 2, start: 1000, end: 2000, text: 'I told you not to come back here.' },
  { id: 3, start: 2000, end: 3000, text: 'Agent Smith, FBI.' },
];
const answer = (rows: Array<{ id: number; text: string }>) =>
  Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ translations: rows }) }] } }] });
const systemPrompt = (init: RequestInit | undefined) => JSON.parse(String(init?.body)).systemInstruction.parts[0].text as string;
const askedIds = (init: RequestInit | undefined) => JSON.parse(JSON.parse(String(init?.body)).contents[0].parts[0].text).cues.map((cue: { id: number }) => cue.id);

describe('lines left in the source language', () => {
  it('finds an English sentence left in an Arabic subtitle, but not names, acronyms or translated lines', () => {
    expect(untranslatedCues(cues, ['إلى أين أنت ذاهب؟', 'I told you not to come back here.', 'Agent Smith, FBI.'], config)).toEqual([2]);
    expect(untranslatedCues(cues, ['إلى أين أنت ذاهب؟', 'قلت لك ألا تعود OK', 'العميل Smith من FBI'], config)).toEqual([]);
  });

  it('leaves a line alone when its source was already in the target language', () => {
    expect(untranslatedCues([{ id: 1, start: 0, end: 1, text: 'مرحبا, how are you doing?' }], ['how are you doing today'], config)).toEqual([]);
  });

  it('for Latin targets, catches a line returned unchanged only when the source language is fixed', () => {
    const french = { ...config, targetLanguage: 'fr' };
    const out = ['Où vas-tu ?', 'I told you not to come back here.', 'Agent Smith, FBI.'];
    expect(untranslatedCues(cues, out, { ...french, sourceLanguage: 'en' })).toEqual([2]);
    expect(untranslatedCues(cues, out, french)).toEqual([]);
    expect(untranslatedCues([{ id: 1, start: 0, end: 1, text: 'أين تذهب يا صديقي؟' }], ['أين تذهب يا صديقي؟'], french)).toEqual([1]);
  });

  it('sends only the leftover lines back once, and keeps the rest of the first answer', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(answer([{ id: 1, text: 'إلى أين أنت ذاهب؟' }, { id: 2, text: 'I told you not to come back here.' }, { id: 3, text: 'العميل سميث، FBI.' }]))
      .mockResolvedValueOnce(answer([{ id: 2, text: 'قلت لك ألا تعود إلى هنا.' }]));
    const out = await translateBatch(cues, config, { fetch: fetcher, sleep: async () => {} });
    expect(out).toEqual(['إلى أين أنت ذاهب؟', 'قلت لك ألا تعود إلى هنا.', 'العميل سميث، FBI.']);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(askedIds(fetcher.mock.calls[1]?.[1])).toEqual([2]);
    expect(systemPrompt(fetcher.mock.calls[1]?.[1])).toContain('untranslated');
  });

  it('keeps the first answer when the second pass fails or is still untranslated', async () => {
    const first = [{ id: 1, text: 'إلى أين أنت ذاهب؟' }, { id: 2, text: 'I told you not to come back here.' }, { id: 3, text: 'العميل سميث' }];
    const failing = vi.fn<typeof fetch>().mockResolvedValueOnce(answer(first)).mockResolvedValueOnce(new Response('bad', { status: 400 }));
    expect(await translateBatch(cues, config, { fetch: failing, sleep: async () => {} })).toEqual(first.map(row => row.text));
    const stubborn = vi.fn<typeof fetch>().mockResolvedValueOnce(answer(first)).mockResolvedValueOnce(answer([{ id: 2, text: 'I told you not to come back here.' }]));
    expect(await translateBatch(cues, config, { fetch: stubborn, sleep: async () => {} })).toEqual(first.map(row => row.text));
    expect(stubborn).toHaveBeenCalledTimes(2);
  });

  it('makes no second call when everything came back translated', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(answer([{ id: 1, text: 'إلى أين؟' }, { id: 2, text: 'قلت لك' }, { id: 3, text: 'العميل سميث' }]));
    await translateBatch(cues, config, { fetch: fetcher, sleep: async () => {} });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
