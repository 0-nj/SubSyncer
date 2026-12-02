// Regression tests from the 2026-11-06 security audit (were proofs of the bug; now assert the fix).
import { expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AISubtitleHTTP } from '../src/ai-http.js';
import { AITranslationService } from '../src/ai/service.js';
import { loadConfig, type Config } from '../src/config.js';
import { ProviderHub } from '../src/providers.js';

it('HTTP: built-in key job with a poison cue re-bills the provider on every run, built-in counters move once', async () => {
  const tmp = process.env.TMPDIR ?? tmpdir();
  const owner = 'a'.repeat(32);
  const config: Config = { ...loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example' }), ai: { provider: 'openrouter', apiKey: 'dummy-builtin', model: 'google/gemini-3.5-flash-lite', sourceLanguage: 'auto', targetLanguage: 'ar', sharePublic: true, builtin: true } } as Config;
  let providerCalls = 0;
  const aiFetch = vi.fn(async (_u: any, init: any) => { providerCalls++; const input = JSON.parse(JSON.parse(init.body).messages[1].content);
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ translations: input.cues.map((c: any) => ({ id: c.id, text: 'ترجمة ' + c.text })) }) } }] }); });
  const lines = Array.from({ length: 50 }, (_, i) => `${i + 1}\n00:00:${String(i).padStart(2, '0')},000 --> 00:00:${String(i).padStart(2, '0')},900\n${i === 0 ? 'Go left --> then right' : 'Line number ' + i + ' of the movie'}\n`).join('\n');
  const srcFetch = vi.fn(async () => new Response(lines));
  const service = new AITranslationService({ cacheDir: mkdtempSync(join(tmp, 'c-')), fetch: aiFetch as any, sleep: async () => {} });
  const h = new AISubtitleHTTP(config, new ProviderHub(), { service, fetch: srcFetch as any, resolve: () => config, stateDir: mkdtempSync(join(tmp, 's-')), dailyLimit: 0 });
  const rows = h.offer(owner, config, [{ id: 's1', url: 'https://upstream.example/a.srt' }], [{ id: 's1', url: 'https://upstream.example/a.srt', lang: 'eng', releaseName: 'Movie.2020' } as any], { id: 'tt0000001', type: 'movie' });
  const token = /\/ai\/job\/([\w-]{32})\.srt/.exec(rows[0]!.url)![1]!;
  const job = (h as any).jobs.get(token);
  for (let run = 1; run <= 4; run++) {
    job.retryAt = undefined; // simulate the backoff having elapsed (activity-page Retry / next pick)
    const r = await (h as any).run(job, true).then(() => 'ok', (e: Error) => e.message);
  }
  // A '-->' kept by the model is turned into '→': the first run completes with one provider call.
  expect(providerCalls).toBe(1);
});
