// Regression tests for the 2026-11-27 audit fixes (agent c): AI queue fairness, preview binding,
// report-hidden public files and metadata admission failures.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AITranslationService, type AIConfig } from '../src/ai/service.js';
import { parseAISubtitles } from '../src/ai/subtitles.js';
import { AISubtitleHTTP, addressQueueLimit } from '../src/ai-http.js';
import { loadConfig, type Config } from '../src/config.js';
import { ProviderHub } from '../src/providers.js';
import { LibraryMetadata } from '../src/library-metadata.js';
import { SubtitleRequests } from '../src/subtitle-requests.js';
import type { RawSubtitle } from '../src/types.js';

const dirs: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); // Background jobs may still write; leftovers stay in the temp directory.
  await Promise.all(dirs.splice(0).map(d => rm(d, { recursive: true, force: true, maxRetries: 3 }).catch(() => {}))); });
const directory = async () => { const dir = await mkdtemp(join(tmpdir(), 'audit-c-')); dirs.push(dir); return dir; };
const subtitle = '1\n00:00:01,000 --> 00:00:02,000\nHello\n\n2\n00:00:03,000 --> 00:00:04,000\nWorld\n';
const config = (): Config => ({ ...loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example' }), ai: { provider: 'gemini', apiKey: 'dummy-key', model: 'gemini-test', sourceLanguage: 'en', targetLanguage: 'ar', sharePublic: false } });
const victim = 'v'.repeat(32);
const L = 'ابتثجحخدذرزسشصضطظعغفقكلمنهو';
function reply(init: RequestInit | undefined): Response {
  const input = JSON.parse(JSON.parse(String(init?.body)).contents[0].parts[0].text).cues;
  return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ translations: input.map((c: { id: number; text: string }) => ({ id: c.id, text: 'مترجم ' + c.text.replace(/[A-Za-z]/g, ch => L[(ch.toLowerCase().charCodeAt(0) - 97) % L.length]!) })) }) }] } }] });
}
async function fixture(delay: number) {
  const dir = await directory();
  const aiFetch = vi.fn<typeof fetch>(async (_u, init) => reply(init));
  const provider = new ProviderHub(vi.fn<typeof fetch>());
  provider.download = vi.fn(async () => subtitle);
  const service = new AITranslationService({ cacheDir: dir, fetch: aiFetch, sleep: async () => {} });
  const handler = new AISubtitleHTTP(config(), provider, { service, stateDir: join(dir, 'state'), resolve: () => config(), selectionWaitMs: 1500 });
  // Stand-in for queueSource(): a slow search (an install's own addon answering at its deadline).
  handler.setQueueResolver(() => new Promise(resolve => setTimeout(() => resolve({ subtitle, trusted: false }), delay).unref()));
  return { handler, aiFetch };
}
async function call(handler: AISubtitleHTTP, path: string, ip = '198.51.100.7', method = 'GET', body = '') {
  const req = Readable.from(body ? [Buffer.from(body)] : []) as unknown as IncomingMessage; req.method = method; req.headers = { host: 'subs.example' };
  let status = 0, text = '';
  const res = { setHeader() {}, writeHead: (c: number) => { status = c; }, end: (v?: string) => { text = v ?? ''; } } as unknown as ServerResponse;
  await handler.handle(req, res, new URL(path, 'https://subs.example'), ip);
  return { status, text };
}
function pick(handler: AISubtitleHTTP, owner = victim, n = 1) {
  const url = 'https://subs.example/file/' + 'c'.repeat(32) + '.srt';
  const raw: RawSubtitle = { id: 'src', url, lang: 'eng', releaseName: 'Example.WEB-DL', upstream: 'subdl' };
  return new URL(handler.offer(owner, config(), [{ id: 'src', url }], [raw], { id: 'tt999:1:' + n, type: 'series' })[0]!.url).pathname;
}
const queue = (h: AISubtitleHTTP, owner: string, n: number, ip?: string) => { for (let i = 1; i <= n; i++) h.enqueueTarget(owner, config(), { mediaId: 'tt123:1:' + i, mediaType: 'series', title: 'Show' }, ip); };
async function waitDone(h: AISubtitleHTTP, path: string, limitMs: number) {
  const t0 = Date.now();
  while (Date.now() - t0 < limitMs) {
    const s = JSON.parse((await call(h, path.replace('.srt', '.json'))).text);
    if (s.status === 'completed' || s.status === 'failed') return { status: s.status, ms: Date.now() - t0 };
    await new Promise(r => setTimeout(r, 20));
  }
  return { status: 'timeout', ms: Date.now() - t0 };
}

describe('global AI queue admission', () => {
  it('bulk queues from four installs leave room for another install\'s pick and upload', async () => {
    const f = await fixture(45_000);
    for (const ch of ['a', 'b', 'c', 'd']) queue(f.handler, ch.repeat(32), 50);
    // Bulk targets stop at 80 % of the server queue.
    expect(f.handler.activeCount()).toBe(160);
    const r = await call(f.handler, pick(f.handler));
    expect(r.status).toBe(200); expect(r.text).not.toContain('queue is full');
    expect(JSON.parse((await call(f.handler, pick(f.handler).replace('.srt', '.json'))).text).status).toBe('in-progress');
    const up = await call(f.handler, '/u/' + victim + '/api/ai/translate', '203.0.113.9', 'POST', JSON.stringify({ subtitle, title: 'Up.S01E01' }));
    expect(up.status).toBe(202);
  });
  it('caps one client address across its installs', async () => {
    const f = await fixture(45_000), ip = '192.0.2.44', cap = addressQueueLimit();
    queue(f.handler, 'a'.repeat(32), 50, ip); queue(f.handler, 'b'.repeat(32), 50, ip);
    expect(f.handler.activeCount()).toBe(cap);
    // A third install on the same address gets nothing more; the same address's pick is refused too.
    queue(f.handler, 'c'.repeat(32), 5, ip);
    expect(f.handler.activeCount()).toBe(cap);
    const own = await call(f.handler, pick(f.handler, 'c'.repeat(32)), ip);
    expect(own.status).toBe(502); expect(own.text).toContain('from your network');
    // Another address (IPv6 /64 is one subject) is unaffected.
    const other = await call(f.handler, pick(f.handler), '2001:db8::1');
    expect(other.status).toBe(200);
  });
});

describe('source loading is owner-fair', () => {
  it('a pick does not wait behind other installs\' bulk loads', async () => {
    const D = 200, f = await fixture(D);
    // Three installs queue 10 slow loads each: FIFO admission would make the pick wait 30 x 200 / 2 = 3 s.
    for (const ch of ['a', 'b', 'c']) queue(f.handler, ch.repeat(32), 10);
    const p = pick(f.handler); void call(f.handler, p);
    const r = await waitDone(f.handler, p, 20000);
    expect(r.status).toBe('completed');
    expect(r.ms).toBeLessThan(1200);
  });
});

const srt = (n: number) => Array.from({ length: n }, (_, i) => `${i + 1}\n00:${String(Math.floor(i / 30)).padStart(2, '0')}:${String(i * 2 % 60).padStart(2, '0')},000 --> 00:${String(Math.floor(i / 30)).padStart(2, '0')}:${String(i * 2 % 60 + 1).padStart(2, '0')},000\nHello there friend ${i + 1}\n`).join('\n');
describe('opening-batch preview', () => {
  it('is taken only by the same install, key and context title', async () => {
    const calls: Array<{ key: string; title?: string; cues: number }> = [];
    const fetcher = vi.fn<typeof fetch>(async (_u, init) => {
      const key = String((init!.headers as Record<string, string>)['x-goog-api-key']);
      const input = JSON.parse(JSON.parse(String(init!.body)).contents[0].parts[0].text);
      calls.push({ key, title: input.context?.title, cues: input.cues.length });
      const tag = input.context?.title === 'A-TITLE' ? 'الف ' : 'باء ';
      const text = JSON.stringify({ translations: input.cues.map((c: any) => ({ id: c.id, text: tag + 'مرحبا يا صديقي ' + c.id })) });
      return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] });
    });
    const service = new AITranslationService({ cacheDir: await directory(), fetch: fetcher });
    const A: AIConfig = { provider: 'gemini', apiKey: 'dummy-A', model: 'gemini-test', sourceLanguage: 'en', targetLanguage: 'ar' };
    const B: AIConfig = { ...A, apiKey: 'dummy-B' };
    await service.preview(srt(200), A, { scope: 'scope-A', title: 'A-TITLE' });
    expect(calls).toHaveLength(1);
    // Another install (same model and text): translates everything with its own key and context.
    const b = await service.translate({ subtitle: srt(400), config: B, scope: 'scope-B', metadata: { title: 'B-TITLE', mediaId: 'tt1', mediaType: 'movie' } });
    expect(parseAISubtitles(b.srt).filter(c => c.text.startsWith('الف'))).toHaveLength(0);
    expect(calls.slice(1).every(c => c.key === 'dummy-B' && c.title === 'B-TITLE')).toBe(true);
    const afterB = calls.length;
    // The same install with another title does not take it either.
    await service.translate({ subtitle: srt(400), config: A, scope: 'scope-A', metadata: { title: 'OTHER', mediaId: 'tt1', mediaType: 'movie' } });
    expect(calls.length - afterB).toBe(3);
    const afterOther = calls.length;
    // The producing install's own job reuses its preview: only the two later batches are requested.
    const a = await service.translate({ subtitle: srt(400), config: A, scope: 'scope-A', metadata: { title: 'A-TITLE', mediaId: 'tt1', mediaType: 'movie' } });
    expect(calls.length - afterOther).toBe(2);
    expect(parseAISubtitles(a.srt).filter(c => c.text.startsWith('الف'))).toHaveLength(400);
  });
});

describe('report-hidden public files', () => {
  it('are not cache hits for other installs and cannot fulfil requests', async () => {
    const dir = await directory(); let calls = 0;
    const service = new AITranslationService({ cacheDir: dir, fetch: (async () => { calls++; return Response.json({ candidates: [{ content: { parts: [{ text: '{"translations":[{"id":1,"text":"مرحبا بكم جميعا في هذا المكان الجميل"}]}' }] } }] }); }) as any });
    const ai = { provider: 'gemini' as const, apiKey: 'dummy-key', model: 'test-model', targetLanguage: 'ar', sourceLanguage: 'en' };
    const one = '1\n00:00:01,000 --> 00:00:02,500\nWelcome everyone to this beautiful place\n';
    const meta = { mediaId: 'tt7000001', mediaType: 'movie' as const, release: 'Dummy.2024.WEB', source: 'dummy' };
    const a = await service.translate({ subtitle: one, config: ai, scope: 'dummy-install-A', sharePublic: true, metadata: meta });
    expect(a.public).toBe(true);
    for (const r of ['rep-1', 'rep-2', 'rep-3']) service.report(a.id, r);
    expect(service.reportStatus(a.id).hidden).toBe(true);
    const b = await service.translate({ subtitle: one, config: ai, scope: 'dummy-install-B', sharePublic: true, metadata: meta });
    expect(b.id).not.toBe(a.id); expect(b.public).toBe(false); expect(calls).toBe(2);
    // Still found by its link, but marked; the request board refuses it.
    const look = await service.lookup(a.id);
    expect(look?.reportHidden).toBe(true);
    const store = new SubtitleRequests(join(dir, 'requests')), owner = 'r'.repeat(32);
    const created = store.create(owner, { mediaId: 'tt7000001', type: 'movie' } as any, { title: 'Dummy', type: 'movie' } as any) as any;
    const id = created.request?.id ?? created.id;
    expect(() => store.fulfillAvailable(id, look!)).toThrow(/existing public subtitle/);
    // An admin restore brings it back as the shared hit.
    service.clearReports(a.id);
    const c = await service.translate({ subtitle: one, config: ai, scope: 'dummy-install-C', sharePublic: true, metadata: meta });
    expect(c.id).toBe(a.id); expect(c.cacheHit).toBe(true);
    expect(store.fulfillAvailable(id, (await service.lookup(a.id))!).status).toBe('fulfilled');
  });
});

describe('metadata admission failures', () => {
  it('are never cached as a title\'s metadata', async () => {
    let release!: () => void; const gate = new Promise<void>(r => { release = r; });
    const fetcher = vi.fn<typeof fetch>(async input => {
      const u = new URL(String(input));
      if (u.pathname.startsWith('/3/find/tt1') && u.pathname !== '/3/find/tt0111161') await gate;
      if (u.pathname === '/3/find/tt0111161') return Response.json({ movie_results: [{ id: 278 }], tv_results: [] });
      if (u.pathname === '/3/movie/278') return Response.json({ id: 278, title: 'The Shawshank Redemption', release_date: '1994-09-23', imdb_id: 'tt0111161' });
      return Response.json({ movie_results: [], tv_results: [] });
    });
    const meta = new LibraryMetadata({ apiKey: 'dummy', fetch: fetcher });
    // 4 active + 128 waiting fill the limiter.
    const burst = Array.from({ length: 132 }, (_, i) => meta.resolve({ mediaId: 'tt1' + String(i).padStart(6, '0'), mediaType: 'movie' }));
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(4));
    expect(await meta.resolve({ mediaId: 'tt0111161', mediaType: 'movie' })).toBeNull();
    release(); await Promise.all(burst);
    expect((await meta.resolve({ mediaId: 'tt0111161', mediaType: 'movie' }))?.title).toBe('The Shawshank Redemption');
  });
  it('anonymous browse routes use their own metadata instance', () => {
    const handler = new AISubtitleHTTP(config(), new ProviderHub(vi.fn<typeof fetch>()), { resolve: () => config() });
    expect((handler as any).browse()).not.toBe((handler as any).metadata());
  });
});
