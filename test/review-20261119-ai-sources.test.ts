// Fixes from the 2026-11-19 review, section 2: where the text to translate comes from (2.5, 2.11).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

vi.mock('../src/pipeline.js', async importOriginal => ({ ...await importOriginal<typeof import('../src/pipeline.js')>(), runPipeline: vi.fn() }));
vi.mock('../src/ai/source-timing.js', async importOriginal => ({ ...await importOriginal<typeof import('../src/ai/source-timing.js')>(), checkAISource: vi.fn() }));
vi.mock('../src/video-sync/sources.js', async importOriginal => ({ ...await importOriginal<typeof import('../src/video-sync/sources.js')>(), findVideoFiles: vi.fn() }));
vi.mock('../src/video-sync/text.js', async importOriginal => ({ ...await importOriginal<typeof import('../src/video-sync/text.js')>(), embeddedText: vi.fn() }));
vi.mock('../src/video-sync/range.js', async importOriginal => {
  const real = await importOriginal<typeof import('../src/video-sync/range.js')>();
  class FakeReader { bytesRead = 0; requestCount = 0; static size = 1_000_000;
    async read(from: number, to: number) { this.requestCount++; this.bytesRead += to - from + 1; return { bytes: Buffer.alloc(to - from + 1, 7), size: FakeReader.size, url: 'https://video.example/v.mkv' }; }
    close() {} }
  return { ...real, VideoReader: FakeReader };
});

import { runPipeline } from '../src/pipeline.js';
import { checkAISource } from '../src/ai/source-timing.js';
import { findVideoFiles } from '../src/video-sync/sources.js';
import { embeddedText } from '../src/video-sync/text.js';
import { videoHash } from '../src/video-sync/range.js';
import { TimingError } from '../src/video-sync/diagnostics.js';
import { MediaWorkflow } from '../src/media-workflow.js';
import { AISubtitleHTTP } from '../src/ai-http.js';
import { AITranslationService } from '../src/ai/service.js';
import { ProviderHub } from '../src/providers.js';
import { ProviderError } from '../src/provider-error.js';
import { normalizeSubtitle } from '../src/shift/formats.js';
import { loadConfig, type Config } from '../src/config.js';

const dirs: string[] = [];
afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const owner = 'a'.repeat(32);
const srt = (text: string) => `1\n00:00:01,000 --> 00:00:02,000\n${text}\n\n2\n00:00:03,000 --> 00:00:04,000\n${text} again\n`;
const config = (): Config => ({ ...loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example' }), verify: true, autoShift: true, ai: { provider: 'gemini', apiKey: 'secret-key', model: 'gemini-test', sourceLanguage: 'en', targetLanguage: 'ar', sharePublic: false } });
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'subsyncer-review-sources-')); dirs.push(dir);
  const c = config(), service = new AITranslationService({ cacheDir: dir, fetch: vi.fn<typeof fetch>() });
  const ai = new AISubtitleHTTP(c, new ProviderHub(vi.fn<typeof fetch>()), { service, stateDir: join(dir, 'state'), resolve: token => token === owner ? c : null });
  return { dir, c, service, ai };
}

describe('2.5 the queued source search', () => {
  it('moves on after a slow ranking, logs why a candidate failed, and hands over the aligned text', async () => {
    const { dir, c, service, ai } = await setup();
    const metadata = { resolve: vi.fn(async () => ({ id: 'tt1', type: 'movie', title: 'Film', originalLanguage: 'fr' })) };
    const workflow = new MediaWorkflow(c, new ProviderHub(vi.fn<typeof fetch>()), ai, () => c, { service, metadata: metadata as any, syncBudgetDir: join(dir, 'sync'), requestsDir: join(dir, 'requests') });
    (workflow as any).timing = { prepare: vi.fn(async () => ({ reference: { timeline: [1000] } })) };
    const sources = [{ id: 'en1', url: 'https://x.example/en1.srt', lang: 'eng', source: 'subdl' }, { id: 'fr1', url: 'https://x.example/fr1.srt', lang: 'fre', source: 'subdl' }, { id: 'fr2', url: 'https://x.example/fr2.srt', lang: 'fre', source: 'subdl' }];
    vi.spyOn(workflow as any, 'searchSources').mockResolvedValue([{ subtitles: sources, ok: [], failed: [], resolvedPath: null }, { subtitles: [], errors: [] }]);
    vi.mocked(runPipeline).mockReset().mockReturnValueOnce(new Promise(() => {}) as any)
      .mockResolvedValueOnce({ subtitles: [{ id: 'fr1', url: 'https://x.example/fr1.srt' }, { id: 'fr2', url: 'https://x.example/fr2.srt' }], origins: {} } as any);
    vi.spyOn(ai, 'sourceContent').mockImplementation(async url => { if (url.includes('fr1')) throw Object.assign(new ProviderError(401), { provider: 'subdl' }); return srt('Bonjour'); });
    const aligned = srt('Bonjour').replace('00:00:01,000', '00:00:02,500');
    vi.mocked(checkAISource).mockReset().mockResolvedValue({ body: aligned, status: 'corrected', agreement: 0.9, offset: 1.5, rate: 1 });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const pending = (workflow as any).queueSource(c, { mediaId: 'tt1', type: 'movie', extras: { videoHash: '0123456789abcdef' } });
    await vi.advanceTimersByTimeAsync(13_000);
    const found = await pending;
    expect(found).toMatchObject({ subtitle: aligned, timing: { status: 'corrected', offset: 1.5, rate: 1 } });
    expect(runPipeline).toHaveBeenCalledTimes(2);
    const logged = warn.mock.calls.map(call => String(call[0]));
    expect(logged.some(line => line.includes('"event":"ai_source_ranking_timeout"'))).toBe(true);
    expect(logged.some(line => line.includes('"event":"ai_source_candidate_failed"') && line.includes('"status":401'))).toBe(true);
  });
  it('does not re-check (and possibly lose) the timing of a source the search already aligned', async () => {
    const { c, ai } = await setup();
    const prepare = vi.fn(async () => null);
    ai.setSourceTimingService({ prepare } as any);
    const job: any = { owner, config: c, metadata: {}, externalTarget: { hint: { videoHash: '0123456789abcdef' }, media: { id: 'tt1:1:1', type: 'series' } } };
    ai.setQueueResolver(async () => ({ subtitle: srt('Hello'), trusted: true, timing: { status: 'confirmed', agreement: 0.95, offset: 0, rate: 1 } }));
    const text = await (ai as any).resolveQueued(job, c, { mediaId: 'tt1:1:1', type: 'series' });
    expect(await (ai as any).fitSource(job, normalizeSubtitle(text))).toBe(normalizeSubtitle(text));
    expect(prepare).not.toHaveBeenCalled();
    expect(job.sourceTiming).toMatchObject({ status: 'confirmed' });
    // an unaligned source is still checked against the video
    ai.setQueueResolver(async () => ({ subtitle: srt('Hello'), trusted: true }));
    vi.mocked(checkAISource).mockReset().mockResolvedValue({ body: srt('Hello'), status: 'unconfirmed', offset: 0, rate: 1 });
    const other = await (ai as any).resolveQueued(job, c, { mediaId: 'tt1:1:1', type: 'series' });
    await (ai as any).fitSource(job, normalizeSubtitle(other));
    expect(prepare).toHaveBeenCalledTimes(1);
  });
});

describe('2.11 embedded text that cannot be read', () => {
  const media = { id: 'tt1', type: 'movie' };
  it('is not read again for the same video, and with no external source either the job stops restarting', async () => {
    const { c, ai } = await setup();
    vi.mocked(findVideoFiles).mockReset().mockResolvedValue([{ url: 'https://video.example/v.mkv', name: 'v.mkv', size: 1_000_000, source: 'stream-addon' }] as any);
    vi.mocked(embeddedText).mockReset().mockRejectedValue(new TimingError('Embedded subtitles are not indexed and the video is too large to read in full', 'sample_budget', false));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const load = (hint: Record<string, unknown>) => (ai as any).loadEmbedded(owner, c, hint, media);
    await expect(load({ filename: 'v.mkv' })).rejects.toMatchObject({ code: 'sample_budget', retryable: false });
    await expect(load({ filename: 'v.mkv' })).rejects.toMatchObject({ code: 'sample_budget' });
    const bytes = Buffer.alloc(65536, 7);
    await expect(load({ videoHash: videoHash(1_000_000, bytes, bytes) })).rejects.toMatchObject({ code: 'sample_budget' });
    expect(embeddedText).toHaveBeenCalledTimes(1);
    expect(findVideoFiles).toHaveBeenCalledTimes(2);
    expect(log.mock.calls.filter(call => String(call[0]).includes('ai_embedded_extraction_skipped'))).toHaveLength(2);
    ai.setQueueResolver(async () => { throw Error('No usable source subtitle found to translate yet. Upload a matching subtitle, or retry later.'); });
    const job: any = { owner, config: c, metadata: {}, embeddedTarget: { hint: { filename: 'v.mkv' }, media } };
    await expect((ai as any).loadPreferredSource(job)).rejects.toMatchObject({ sourceExhausted: true, message: expect.stringMatching(/^No usable source/) });
  });
});
