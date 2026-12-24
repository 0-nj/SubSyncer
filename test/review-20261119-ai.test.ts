// Fixes from the 2026-11-19 review, section 2 (failed AI translations).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AIProviderError, busyWaitMs, geminiErrorKind, openRouterMaxTokens, translateBatch } from '../src/ai/provider.js';
import { problemOf } from '../src/ai/provider-problem.js';
import { publicRejection } from '../src/ai/public-filter.js';
import { parseAISubtitles } from '../src/ai/subtitles.js';
import { AITranslationService } from '../src/ai/service.js';
import { AISubtitleHTTP, MAX_JOB_RESTARTS } from '../src/ai-http.js';
import { loadConfig, type Config } from '../src/config.js';
import { ProviderHub } from '../src/providers.js';
import { ProviderError } from '../src/provider-error.js';
import type { RawSubtitle } from '../src/types.js';

const dirs: string[] = [];
afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const keys = ['first-private-key', 'second-private-key'];
const gemini = { provider: 'gemini' as const, apiKey: keys[0]!, apiKeys: keys, model: 'gemini-test', sourceLanguage: 'en', targetLanguage: 'ar' };
const cues = [{ id: 1, text: 'Hello', start: 1000, end: 2000 }];
const success = (text = 'مرحبا') => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ translations: [{ id: 1, text }] }) }] }, finishReason: 'STOP' }] });
const keyOf = (call: Parameters<typeof fetch>) => new Headers(call[1]?.headers).get('x-goog-api-key');
const modelOf = (call: Parameters<typeof fetch>) => String(call[0]).split('/models/')[1]!.split(':')[0];
const geminiError = (status: number, error: unknown) => new Response(JSON.stringify({ error }), { status });

describe('2.1 a busy provider is waited out while the job has time', () => {
  it('backs off 5, 10, 20, 40, then 60 s (with jitter) and honours a longer Retry-After', () => {
    expect([0, 1, 2, 3, 4, 5].map(round => busyWaitMs(round, 0, () => 0.5))).toEqual([5000, 10000, 20000, 40000, 60000, 60000]);
    expect(busyWaitMs(0, 30_000, () => 0.5)).toBe(30000);
    expect(busyWaitMs(0, 0, () => 0)).toBeGreaterThanOrEqual(4000);
  });
  it('keeps retrying a 503 instead of failing the batch after ~12 s, but only with a job deadline far enough away', async () => {
    const waits: number[] = [];
    const busy = () => new Response('{}', { status: 503 });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(busy()).mockResolvedValueOnce(busy()).mockResolvedValueOnce(busy()).mockResolvedValueOnce(busy()).mockResolvedValueOnce(success());
    const one = { ...gemini, apiKeys: undefined };
    expect(await translateBatch(cues, one, { fetch: fetcher, retries: 1, deadlineAt: Date.now() + 15 * 60_000, sleep: async ms => { waits.push(ms); } })).toEqual(['مرحبا']);
    // a normal retry (3 s), then a busy round (~5 s), a normal retry, then the second busy round (~10 s)
    expect(waits[0]).toBe(3000);
    expect(waits[1]).toBeGreaterThanOrEqual(4000); expect(waits[1]).toBeLessThanOrEqual(6000);
    expect(waits[3]).toBeGreaterThanOrEqual(8000);
    const quick = vi.fn<typeof fetch>(async () => busy());
    await expect(translateBatch(cues, one, { fetch: quick, retries: 0, deadlineAt: Date.now() + 30_000, sleep: async () => {} })).rejects.toMatchObject({ status: 503 });
    expect(quick).toHaveBeenCalledTimes(1);
  });
  it('restarts a job that failed on a busy provider at its retry time, without the viewer picking it again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
    const f = await httpFixture(async () => new Response('{}', { status: 503 }));
    const path = offer(f.handler, config());
    expect((await call(f.handler, path)).text).toContain('busy');
    const calls = f.aiFetch.mock.calls.length;
    f.aiFetch.mockImplementation(async (_url, init) => reply(init));
    await vi.advanceTimersByTimeAsync(16_000);
    await vi.waitFor(() => expect(f.handler.activity(owner)[0]?.status).toBe('completed'));
    expect(f.aiFetch.mock.calls.length).toBeGreaterThan(calls);
  });
});

describe('2.2 the Auto chain is a ring and "daily limit" means every model', () => {
  const auto = { ...gemini, apiKeys: undefined, model: 'auto' };
  const daily = () => geminiError(429, { status: 'RESOURCE_EXHAUSTED', details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] });
  it('goes back to a model marked slow before giving up on a daily quota', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 20 * 60_000);
    const busy = () => new Response('{}', { status: 503 });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(busy()).mockResolvedValueOnce(busy()).mockResolvedValueOnce(success())
      .mockResolvedValueOnce(daily()).mockResolvedValueOnce(success());
    expect(await translateBatch(cues, auto, { fetch: fetcher, sleep: async () => {} })).toEqual(['مرحبا']);
    // the next batch starts at Helium (3.8 Flash is marked slow); its daily quota moves on round the ring
    // (3.5, then 3.1 Flash-Lite), and only after their quotas too back to 3.8 Flash
    fetcher.mockReset();
    fetcher.mockResolvedValueOnce(daily()).mockResolvedValueOnce(daily()).mockResolvedValueOnce(daily()).mockResolvedValueOnce(success());
    expect(await translateBatch(cues, auto, { fetch: fetcher, retries: 0, sleep: async () => {} })).toEqual(['مرحبا']);
    expect(fetcher.mock.calls.map(modelOf)).toEqual(['gemini-helium', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.8-flash']);
    clock.mockRestore();
  });
  it('reports a per-minute problem, not the daily limit, while another model still has quota', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('{}', { status: 503 })).mockResolvedValueOnce(daily()).mockResolvedValueOnce(daily()).mockResolvedValueOnce(daily());
    await expect(translateBatch(cues, auto, { fetch: fetcher, retries: 0, sleep: async () => {} })).rejects.toMatchObject({ status: 429, daily: false });
    const all = vi.fn<typeof fetch>(async () => daily());
    await expect(translateBatch(cues, auto, { fetch: all, retries: 0 })).rejects.toMatchObject({ status: 429, daily: true });
  });
});

describe('2.3 only the request timer counts as a slow model', () => {
  it('does not mark the model slow when the job deadline cuts the request short', async () => {
    const auto = { ...gemini, apiKeys: undefined, model: 'auto' };
    const hang = vi.fn<typeof fetch>(async (_url, init) => new Promise((_resolve, reject) => { init?.signal?.addEventListener('abort', () => reject(Object.assign(Error('aborted'), { name: 'AbortError' })), { once: true }); }));
    await expect(translateBatch(cues, auto, { fetch: hang, timeoutMs: 60_000, deadlineAt: Date.now() + 30 })).rejects.toThrow('job timed out');
    expect(hang).toHaveBeenCalledTimes(1);
    const next = vi.fn<typeof fetch>(async () => success());
    await translateBatch(cues, auto, { fetch: next });
    expect(modelOf(next.mock.calls[0]!)).toBe('gemini-3.8-flash');
  });
  it('records the concrete model behind Auto in providersUsed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'subsyncer-review-model-')); dirs.push(dir);
    const service = new AITranslationService({ cacheDir: dir, fetch: async () => success() });
    const artifact = await service.translate({ subtitle: '1\n00:00:01,000 --> 00:00:02,000\nHello\n', config: { ...gemini, apiKeys: undefined, model: 'auto' }, scope: 'model-user' });
    expect(artifact.providersUsed).toEqual([{ provider: 'gemini', model: 'gemini-3.8-flash' }]);
  });
});

describe('2.7 the leftover repair never blanks a line', () => {
  it('keeps the first answer when the leftover pass returns an empty SDH marker', async () => {
    const line = [{ id: 1, text: 'Where are you going now?', start: 0, end: 1000 }];
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(success('Where are you going now?'))
      .mockResolvedValueOnce(Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ translations: [{ id: 1, text: '', skip: 'sdh' }] }) }] } }] }));
    expect(await translateBatch(line, { ...gemini, apiKeys: undefined }, { fetch: fetcher, sleep: async () => {} })).toEqual(['Where are you going now?']);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe('2.8 key and model errors are told apart', () => {
  it('reads the reason Gemini gives', () => {
    expect(geminiErrorKind(400, JSON.stringify({ error: { status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.', details: [{ reason: 'API_KEY_INVALID' }] } }))).toBe('key');
    expect(geminiErrorKind(400, JSON.stringify({ error: { details: [{ reason: 'API_KEY_EXPIRED' }] } }))).toBe('key');
    expect(geminiErrorKind(403, JSON.stringify({ error: { status: 'PERMISSION_DENIED', message: 'You do not have access to the model gemini-3.8-flash.' } }))).toBe('model');
    expect(geminiErrorKind(404, '')).toBe('model');
    expect(geminiErrorKind(403, '')).toBe('key');
    expect(geminiErrorKind(400, '{"error":{"message":"Invalid JSON payload"}}')).toBeUndefined();
    expect([problemOf(400, false, 'key'), problemOf(403, false, 'model'), problemOf(400)]).toEqual(['key', 'model', undefined]);
  });
  it('fails an invalid key (HTTP 400 API_KEY_INVALID) over to the next key and skips it for the rest of the job', async () => {
    const invalid = () => geminiError(400, { status: 'INVALID_ARGUMENT', message: 'API key not valid.', details: [{ reason: 'API_KEY_INVALID' }] });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(invalid()).mockImplementation(async () => success());
    const keyState = { bad: new Set<string>(), daily: new Set<string>() };
    expect(await translateBatch(cues, gemini, { fetch: fetcher, retries: 0, keyState })).toEqual(['مرحبا']);
    expect(await translateBatch(cues, gemini, { fetch: fetcher, retries: 0, keyState })).toEqual(['مرحبا']);
    expect(fetcher.mock.calls.map(keyOf)).toEqual([keys[0], keys[1], keys[1]]);
    const only = vi.fn<typeof fetch>(async () => invalid());
    await expect(translateBatch(cues, { ...gemini, apiKeys: undefined }, { fetch: only, retries: 0 })).rejects.toMatchObject({ status: 400, kind: 'key', message: 'AI provider rejected credentials or access' });
  });
  it('moves Auto to the next model on a model-access 403', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(geminiError(403, { status: 'PERMISSION_DENIED', message: 'Permission denied on model gemini-3.8-flash' })).mockResolvedValueOnce(success());
    expect(await translateBatch(cues, { ...gemini, apiKeys: undefined, model: 'auto' }, { fetch: fetcher, retries: 0 })).toEqual(['مرحبا']);
    expect(fetcher.mock.calls.map(modelOf)).toEqual(['gemini-3.8-flash', 'gemini-helium']);
  });
  it('reports busy, not a rejected key, when one key was busy and the other refused', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('{}', { status: 503 })).mockResolvedValueOnce(geminiError(403, {}));
    await expect(translateBatch(cues, gemini, { fetch: fetcher, retries: 0 })).rejects.toMatchObject({ status: 503 });
  });
  it('holds a refused key back for 30 minutes the first time and six hours the second time in a row', async () => {
    const f = await httpFixture(async () => geminiError(401, {}));
    const first = offer(f.handler, config());
    expect((await call(f.handler, first)).text).toContain('key was rejected');
    const job = f.handler.activity(owner)[0]!;
    expect(job.retryAt! - Date.now()).toBeGreaterThan(25 * 60_000); expect(job.retryAt! - Date.now()).toBeLessThan(35 * 60_000);
    f.handler.adminJobAction(job.id!, 'retry');
    await vi.waitFor(() => expect(f.handler.activity(owner)[0]!.retryAt! - Date.now()).toBeGreaterThan(5 * 3600_000));
  });
});

describe('2.9 a held-back key still serves cached translations', () => {
  it('answers a cached result although the key is held back', async () => {
    const f = await httpFixture(async (_url, init) => reply(init));
    expect((await call(f.handler, offer(f.handler, config(), 'source-one', 'tt123:1:2', 'c'))).text).toContain('مترجم');
    f.aiFetch.mockImplementation(async () => geminiError(401, {}));
    expect((await call(f.handler, offer(f.handler, config(), 'source-two', 'tt999:1:1', 'c'))).text).toContain('key was rejected');
    const calls = f.aiFetch.mock.calls.length;
    // the same file under another link: a new job, the same cached translation
    const again = await call(f.handler, offer(f.handler, config(), 'source-one', 'tt123:1:2', 'd'));
    expect(again.text).toContain('مترجم'); expect(again.text).not.toContain('key was rejected');
    expect(f.aiFetch.mock.calls.length).toBe(calls);
  });
});

describe('2.4 a refused source download', () => {
  it('falls back to the best other source for the same video', async () => {
    const f = await httpFixture(async (_url, init) => reply(init));
    f.download.mockRejectedValue(Object.assign(new ProviderError(401), { provider: 'subdl' }));
    const resolver = vi.fn(async () => ({ subtitle: '1\n00:00:01,000 --> 00:00:02,000\nAnother source\n', trusted: true }));
    f.handler.setQueueResolver(resolver);
    const result = await call(f.handler, offer(f.handler, config()));
    expect(result.text).toContain('مترجم'); expect(resolver).toHaveBeenCalledTimes(1);
  });
  it('says the site refused it and does not restart the job on its own when nothing else loads', async () => {
    const f = await httpFixture(async (_url, init) => reply(init));
    f.download.mockRejectedValue(new ProviderError(401));
    const path = offer(f.handler, config());
    await call(f.handler, path);
    const status = (await call(f.handler, path.replace('.srt', '.json'))).text;
    expect(JSON.parse(status).err).toBe('The subtitle site refused the download; pick another subtitle.');
    expect((f.handler as unknown as { jobs: Map<string, { failures?: number }> }).jobs.values().next().value!.failures).toBe(MAX_JOB_RESTARTS);
    expect(f.download).toHaveBeenCalledTimes(1);
  });
});

describe('2.10 OpenRouter is asked only for the tokens a batch can need', () => {
  it('sends a bounded max_tokens and retries once with the amount a 402 says the credit covers', async () => {
    const router = { provider: 'openrouter' as const, apiKey: 'router-key', model: 'vendor/model', sourceLanguage: 'en', targetLanguage: 'ar' };
    const bodies: any[] = [];
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => { bodies.push(JSON.parse(String(init?.body)));
      return bodies.length === 1 ? Response.json({ error: { code: 402, message: 'This request requires more credits, or fewer max_tokens. You requested up to 1000 tokens, but can only afford 400.' } }, { status: 402 })
        : Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ translations: [{ id: 1, text: 'مرحبا' }] }) } }] }); });
    expect(await translateBatch(cues, router, { fetch: fetcher, retries: 0 })).toEqual(['مرحبا']);
    expect(bodies.map(body => body.max_tokens)).toEqual([openRouterMaxTokens(cues), 400]);
    expect(openRouterMaxTokens(cues)).toBeLessThan(1024);
    expect(openRouterMaxTokens(Array.from({ length: 2000 }, () => ({ text: 'x'.repeat(40) })))).toBe(16384);
    const broke = vi.fn<typeof fetch>(async () => Response.json({ error: { message: 'Insufficient credits' } }, { status: 402 }));
    await expect(translateBatch(cues, router, { fetch: broke, retries: 0 })).rejects.toMatchObject({ status: 402 });
    expect(broke).toHaveBeenCalledTimes(1);
  });
});

describe('2.12 a partly untranslated result stays private', () => {
  it('withholds a result with more than 2% of its lines still in English from the shared catalog', () => {
    const srt = (lines: string[]) => lines.map((text, i) => `${i + 1}\n00:00:${String(i * 2 + 1).padStart(2, '0')},000 --> 00:00:${String(i * 2 + 2).padStart(2, '0')},000\n${text}`).join('\n\n') + '\n';
    const arabic = Array.from({ length: 20 }, () => 'مرحبا بك في البيت يا صديقي');
    const clean = srt(arabic), mixed = srt([...arabic.slice(0, 19), 'Where are you going now?']);
    expect(publicRejection(clean, parseAISubtitles(clean), 'ar')).toBeUndefined();
    expect(publicRejection(mixed, parseAISubtitles(mixed), 'ar')).toBe('untranslated');
  });
});

// ---------- HTTP fixture (as in ai-http.test.ts) ----------
const owner = 'a'.repeat(32);
const subtitle = '1\n00:00:01,000 --> 00:00:02,000\nHello\n\n2\n00:00:03,000 --> 00:00:04,000\nWorld\n';
const config = (): Config => ({ ...loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example' }), ai: { provider: 'gemini', apiKey: 'never-return-this-secret', model: 'gemini-test', sourceLanguage: 'en', targetLanguage: 'ar', sharePublic: false } });
const ARABIC_LETTERS = 'ابتثجحخدذرزسشصضطظعغفقكلمنهو';
function reply(init: RequestInit | undefined): Response {
  const input = JSON.parse(JSON.parse(String(init?.body)).contents[0].parts[0].text).cues;
  return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ translations: input.map((cue: { id: number; text: string }) => ({ id: cue.id, text: 'مترجم ' + cue.text.replace(/[A-Za-z]/g, ch => ARABIC_LETTERS[(ch.toLowerCase().charCodeAt(0) - 97) % ARABIC_LETTERS.length]!) })) }) }] } }] });
}
async function httpFixture(ai: (url: Parameters<typeof fetch>[0], init?: RequestInit) => Promise<Response>) {
  const dir = await mkdtemp(join(tmpdir(), 'subsyncer-review-ai-')); dirs.push(dir);
  const aiFetch = vi.fn<typeof fetch>(ai);
  const download = vi.fn(async (_token: string): Promise<string | null> => subtitle);
  const provider = new ProviderHub(vi.fn<typeof fetch>());
  provider.download = download;
  const service = new AITranslationService({ cacheDir: dir, fetch: aiFetch, sleep: async () => {} });
  const handler = new AISubtitleHTTP(config(), provider, { service, stateDir: join(dir, 'state'), resolve: token => token === owner ? config() : null, dailyLimit: 20, selectionWaitMs: 3000 });
  return { handler, aiFetch, download };
}
async function call(handler: AISubtitleHTTP, path: string) {
  const req = Readable.from([]) as unknown as IncomingMessage;
  req.method = 'GET'; req.headers = { host: 'subs.example' };
  let status = 0, text = '';
  const res = { setHeader() {}, writeHead: (code: number) => { status = code; }, end: (value?: string) => { text = value ?? ''; } } as unknown as ServerResponse;
  await handler.handle(req, res, new URL(path, 'https://subs.example'));
  return { status, text };
}
function offer(handler: AISubtitleHTTP, c: Config, id = 'source-one', media = 'tt123:1:2', file = 'c') {
  const url = 'https://subs.example/file/' + file.repeat(32) + '.srt';
  const raw: RawSubtitle = { id, url, lang: 'eng', releaseName: 'Example.WEB-DL-A', upstream: 'subdl' };
  return new URL(handler.offer(owner, c, [{ id, url }], [raw], { id: media, type: 'series' })[0]!.url).pathname;
}
