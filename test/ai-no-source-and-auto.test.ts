import { afterEach, expect, it, vi } from 'vitest';
import { GEMINI_AUTO_CHAIN, geminiModelChain, markGeminiModelGone } from '../src/ai-models.js';
import { isNoSourceMessage, noSourceSubtitle, NO_SOURCE_MESSAGE } from '../src/ai/source-timing.js';
import { translateBatch } from '../src/ai/provider.js';

afterEach(() => { vi.useRealTimers(); });

it('Auto goes 3.8 Flash, Helium, Flash-Lite, and an older Flash-Lite as last resort', () => {
  expect(GEMINI_AUTO_CHAIN).toEqual(['gemini-3.8-flash', 'gemini-helium', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']);
  expect(geminiModelChain('gemini-3.8-flash')).toEqual(['gemini-3.8-flash']);
});

it('an Auto fallback Google no longer serves is skipped for a day, never the first model', () => {
  const now = Date.now();
  markGeminiModelGone('gemini-3.8-flash', now);
  markGeminiModelGone('gemini-9-unknown', now);
  markGeminiModelGone('gemini-3.1-flash-lite', now);
  expect(geminiModelChain('auto', now + 1000)).toEqual(['gemini-3.8-flash', 'gemini-helium', 'gemini-3.5-flash-lite']);
  expect(geminiModelChain('auto', now + 86_400_001)).toEqual(GEMINI_AUTO_CHAIN);
});

it('the no-source message is generic, matches the old wording, and reaches the player as a subtitle line', () => {
  expect(NO_SOURCE_MESSAGE).toMatch(/^No external subtitle found to translate yet/);
  expect(isNoSourceMessage(NO_SOURCE_MESSAGE)).toBe(true);
  expect(isNoSourceMessage('No usable source subtitle found to translate yet. Upload a matching subtitle, or retry later.')).toBe(true);
  expect(isNoSourceMessage('AI provider request failed (503)')).toBe(false);
  expect(noSourceSubtitle('en')).toContain('No external subtitle found to translate yet.');
  expect(noSourceSubtitle('ar')).toContain('لا توجد ترجمة خارجية');
  expect(noSourceSubtitle('en')).toMatch(/^1\n00:00:00,000 --> 04:00:00,000\n/);
});

it('a busy chain ending on an unknown last-resort model reports busy, not the unknown model', async () => {
  const fetcher = vi.fn<typeof fetch>(async (url) => String(url).includes('3.1-flash-lite')
    ? new Response(JSON.stringify({ error: { status: 'NOT_FOUND', message: 'models/gemini-3.1-flash-lite is not found' } }), { status: 404 })
    : new Response('{"error":{"status":"UNAVAILABLE"}}', { status: 503 }));
  const err = await translateBatch([{ id: 1, start: 0, end: 1, text: 'Hello there' }], { provider: 'gemini', apiKey: 'k', model: 'auto', sourceLanguage: 'en', targetLanguage: 'ar' }, { fetch: fetcher, sleep: async () => {}, retries: 1, deadlineAt: Date.now() + 5000 }).catch(e => e);
  expect(err.status).toBe(503);
  expect(geminiModelChain('auto')).not.toContain('gemini-3.1-flash-lite');
});
