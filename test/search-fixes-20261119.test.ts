import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { zipSync, strToU8 } from 'fflate';
import { parseRelease } from '../src/parse/release.js';
import { decodeMediaId, parseSubtitlePath, createApp } from '../src/server.js';
import { extractSubtitle, EpisodeNotInArchive, UnsupportedArchive, is7z } from '../src/archive.js';
import { anidbTarget } from '../src/animetosho.js';
import { filenameYearConflict } from '../src/video-year.js';
import { ProviderHub } from '../src/providers.js';
import { loadConfig } from '../src/config.js';
import { WyzieFallback } from '../src/wyzie-fallback.js';
import { VideoTimingService } from '../src/video-sync/service.js';
import { videoHash } from '../src/video-sync/range.js';
import { fallbackPipeline, runPipeline } from '../src/pipeline.js';
import { mockNetwork } from './mock-network.js';

const srt = (text: string) => Array.from({ length: 6 }, (_, i) => `${i + 1}\n00:00:0${i},000 --> 00:00:0${i},900\n${text} ${i}\n`).join('\n');

describe('1.1 audio channels and codecs are not episode numbers', () => {
  it('keeps a scene season pack episode-less', async () => {
    for (const name of ['Severance.S02.2160p.ATVP.WEB-DL.DDP5.1.H.265-FLUX', 'Show.Name.S02.1080p.WEB-DL.DDP5.1.H.264-NTb']) {
      const p = await parseRelease(name);
      expect(p.season).toBe(2);
      expect(p.episode).toBeUndefined();
    }
  });
  it('still reads explicit and fansub episodes', async () => {
    expect(await parseRelease('Severance.S02E07.2160p.ATVP.WEB-DL.DDP5.1.H.265-FLUX')).toMatchObject({ season: 2, episode: 7 });
    expect((await parseRelease('[SubsPlease] Show - 07 (1080p)')).episode).toBe(7);
    expect((await parseRelease('Show - 07 [1080p] AAC2.0')).episode).toBe(7);
  });
});

describe('1.2 double-encoded media ids', () => {
  it('decodes an id encoded twice, once only otherwise', () => {
    expect(decodeMediaId('tt2243973%253A2%253A7')).toBe('tt2243973:2:7');
    expect(decodeMediaId('tt2243973%3A2%3A7')).toBe('tt2243973:2:7');
    expect(decodeMediaId('tt2243973:2:7')).toBe('tt2243973:2:7');
    expect(parseSubtitlePath('/subtitles/series/tt2243973%253A2%253A7/filename=a.mkv.json')?.id).toBe('tt2243973:2:7');
  });

  it('sends upstreams the plain id', async () => {
    const seen: string[] = [];
    const transport = globalThis.fetch;
    mockNetwork(async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith('http://127.0.0.1:')) return transport(url, init);
      if (u.startsWith('https://up.example')) { seen.push(new URL(u).pathname); return Response.json({ subtitles: [] }); }
      return new Response('not found', { status: 404 });
    });
    const server = createServer(createApp(loadConfig({ UPSTREAM_BASE: 'https://up.example', VERIFY: 'false' })));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    try {
      const res = await fetch('http://127.0.0.1:' + (server.address() as AddressInfo).port + '/subtitles/series/tt2243973%253A2%253A7.json');
      expect(res.status).toBe(200);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((p) => p.includes('tt2243973:2:7') && !p.includes('%25'))).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }, 30000);
});

describe('1.3 neighbour-season fetch', () => {
  async function run(imdb: string) {
    const seen: string[] = [];
    const transport = globalThis.fetch;
    const title = 'Some Long Episode Title';
    mockNetwork(async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith('http://127.0.0.1:')) return transport(url, init);
      if (u.includes('cinemeta')) return Response.json({ meta: { name: 'Show', videos: [1, 2, 3].flatMap((season) => [1, 2, 3].map((episode) => ({ season, episode, name: season === 2 && episode === 3 ? title : `Other Episode ${season}x${episode}` }))) } });
      if (u.startsWith('https://up.example')) {
        const path = decodeURIComponent(new URL(u).pathname); seen.push(path);
        const se = /:(\d+):(\d+)\.json$/.exec(path)!;
        if (se[1] === '2') return Response.json({ subtitles: [{ id: 'main', url: 'https://files.example/main.srt', lang: 'eng', releaseName: 'Show.Episode.WEB' }] });
        return Response.json({ subtitles: [
          { id: 'anchor' + se[1], url: `https://files.example/anchor${se[1]}.srt`, lang: 'eng', releaseName: 'Show - ' + title },
          { id: 'other' + se[1], url: `https://files.example/other${se[1]}.srt`, lang: 'eng', releaseName: 'Show.Other.WEB' },
        ] });
      }
      return new Response('not found', { status: 404 });
    });
    const server = createServer(createApp(loadConfig({ UPSTREAM_BASE: 'https://up.example', VERIFY: 'false', LANG_PREF: 'en' })));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    try {
      const res = await fetch('http://127.0.0.1:' + (server.address() as AddressInfo).port + `/subtitles/series/${imdb}:2:3.json`);
      const body = await res.json() as { subtitles: Array<{ url: string }> };
      return { seen, urls: body.subtitles.map((s) => s.url) };
    } finally {
      vi.unstubAllGlobals();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }

  it('is skipped for live action', async () => {
    const { seen, urls } = await run('tt9999991');
    expect(seen.some((p) => /:(1|3):3\.json$/.test(p))).toBe(false);
    expect(urls).toEqual(['https://files.example/main.srt']);
  }, 30000);

  it('for anime, keeps only the neighbour rows that carry the anchor', async () => {
    const { seen, urls } = await run('tt0388629');
    expect(seen.some((p) => p.endsWith(':1:3.json'))).toBe(true);
    expect(urls).toContain('https://files.example/anchor1.srt');
    expect(urls).toContain('https://files.example/main.srt');
    expect(urls.some((u) => u.includes('/other'))).toBe(false);
  }, 30000);
});

describe('1.6 archive episode picking', () => {
  const pack = (files: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));

  it('finds an episode inside a multi-episode file name', async () => {
    const zip = pack({ 'Show.S01E01E02.srt': srt('one-two'), 'Show.S01E03.srt': srt('three') });
    expect(await extractSubtitle(zip, { season: 1, episode: 2 })).toContain('one-two');
  });

  it('never takes another season\'s file through the loose fallbacks', async () => {
    const zip = pack({ 'Show.S02E07.srt': srt('s2'), 'Show.S02E08.srt': srt('s2e8') });
    await expect(extractSubtitle(zip, { season: 1, episode: 7 })).rejects.toBeInstanceOf(EpisodeNotInArchive);
  });

  it('falls back to the absolute episode for absolutely numbered packs', async () => {
    const zip = pack({ 'Show - 18.srt': srt('eighteen'), 'Show - 19.srt': srt('nineteen') });
    await expect(extractSubtitle(zip, { season: 2, episode: 7 })).rejects.toBeInstanceOf(EpisodeNotInArchive);
    expect(await extractSubtitle(zip, { season: 2, episode: 7, absoluteEpisode: 19 })).toContain('nineteen');
  });

  it('skips macOS resource forks and prefers the language-named, larger file', async () => {
    expect(await extractSubtitle(pack({ '__MACOSX/._Movie.srt': 'junk', 'Movie.srt': srt('real') }))).toContain('real');
    expect(await extractSubtitle(pack({ 'Movie.forced.srt': srt('x'), 'Movie.Full.srt': srt('full dialogue line') }))).toContain('full dialogue');
    expect(await extractSubtitle(pack({ 'Movie.en.srt': srt('english text here'), 'Movie.ar.srt': srt('عربي') }), { language: 'ar' })).toContain('عربي');
  });

  it('reports a 7z archive clearly instead of decoding its bytes', async () => {
    const bytes = new Uint8Array([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 4, 1, 2, 3]);
    expect(is7z(bytes)).toBe(true);
    await expect(extractSubtitle(bytes)).rejects.toBeInstanceOf(UnsupportedArchive);
  });
});

describe('provider adapters', () => {
  beforeEach(() => vi.stubEnv('DISABLED_SOURCES', 'gestdown,tvsubtitles,animetosho,tsukihime,aninzb,thesubtitledb,moviesubtitles,subtitulamos,altyazidb'));
  afterEach(() => vi.unstubAllEnvs());
  const config = (r: Record<string, unknown>) => ({ ...loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example', LANG_PREF: 'ar' }), ...r });

  it('1.7 SubSource takes the requested season and keeps season packs', async () => {
    const requests: string[] = [];
    const hub = new ProviderHub((async (url: string | URL) => {
      const u = String(url); requests.push(u);
      if (u.includes('/movies/search')) return Response.json({ data: [{ id: 1, season: 1 }, { id: 2, season: 2 }] });
      if (u.includes('/subtitles?')) return Response.json({ data: [
        { subtitleId: 10, language: 'arabic', releaseInfo: 'Show.S02E03', episode: 3 },
        { subtitleId: 11, language: 'arabic', releaseInfo: 'Show.S02.Pack', episode: null },
        { subtitleId: 12, language: 'arabic', releaseInfo: 'Show.S02E04', episode: 4 },
      ] });
      return new Response('', { status: 404 });
    }) as typeof fetch);
    const result = await hub.search(config({ subsourceApiKey: 'k' }), 'series', 'tt1:2:3');
    expect(requests.find((u) => u.includes('/subtitles?'))).toContain('movieId=2');
    expect(result.subtitles.map((s) => s.id).sort()).toEqual(['subsource:10', 'subsource:11']);
  });

  it('1.8 Wyzie 404 is an empty answer, not a failure', async () => {
    const hub = new ProviderHub((async () => new Response('<html>Not found</html>', { status: 404, headers: { 'content-type': 'text/html' } })) as typeof fetch);
    const result = await hub.search(config({ wyzieApiKey: 'k' }), 'movie', 'tt1');
    expect(result.errors).toEqual([]);
    expect(result.providers?.every((p) => p.status === 'ready')).toBe(true);

    const network = vi.fn<typeof fetch>(async () => new Response('<html>Not found</html>', { status: 404, headers: { 'content-type': 'text/html' } }));
    const fallback = new WyzieFallback({ fetch: network }); fallback.setKey('wyzie-test-key-123456');
    expect((await fallback.search('a'.repeat(32), 'movie', 'tt1', 'https://subs.example', Date.now() + 10000)).regular).toEqual([]);
    await fallback.search('a'.repeat(32), 'movie', 'tt1', 'https://subs.example', Date.now() + 10000);
    expect(network).toHaveBeenCalledTimes(1);
  });
});

describe('1.10 / 1.11', () => {
  it('season 0 never maps to an AniDB long run', () => {
    expect(anidbTarget('series', 'tt0388629', 0, 7)).toBeNull();
  });
  it('ignores years that are part of the title', () => {
    expect(filenameYearConflict('Wonder.Woman.1984.1080p.WEB.mkv', '2020', 'Wonder Woman 1984')).toBeUndefined();
    expect(filenameYearConflict('1917.2019.1080p.mkv', '2019', '1917')).toBeUndefined();
    expect(filenameYearConflict('2001.A.Space.Odyssey.1080p.mkv', '1968', '2001: A Space Odyssey')).toBeUndefined();
    expect(filenameYearConflict('Digger.2020.1080p.WEB-DL.mkv', '2026', 'Digger')).toBe(2020);
  });
});

describe('1.5 / 1.9 pipeline', () => {
  const base = { ...loadConfig({ PUBLIC_MODE: 'true' }), verify: true, maxResults: 3, publicUrl: '' };
  const rows = Array.from({ length: 3 }, (_, i) => ({ id: 'r' + i, url: 'https://example.invalid/' + i + '.srt', lang: 'en', releaseName: 'Movie.2020.1080p.WEB-DL-GRP' + i }));

  afterEach(() => vi.unstubAllGlobals());
  it('lists rows the deadline left unchecked below the checked ones instead of dropping them', async () => {
    const many = Array.from({ length: 6 }, (_, i) => ({ id: 'r' + i, url: 'https://cdn.example/' + (i === 0 ? 'good' : i < 4 ? 'stalled' + i : 'later' + i) + '.srt', lang: 'en' }));
    mockNetwork(async (url: string) => url.includes('good') ? new Response(srt('Hello there')) : new Promise(() => {}));
    const result = await runPipeline(many, {}, { ...loadConfig({ PUBLIC_MODE: 'true', LANG_PREF: 'en' }), maxResults: 3, playbackDeadlineAt: Date.now() + 2000 });
    expect(result.subtitles[0]!.url).toBe('https://cdn.example/good.srt');
    // Stalled downloads stay out; never-attempted rows fill the list.
    expect(result.subtitles.map((s) => s.url).filter((u) => u.includes('stalled'))).toEqual([]);
    expect(result.subtitles.length).toBe(3);
  });

  it('falls back to a name-ranked list', async () => {
    const result = await fallbackPipeline(rows, {}, { ...base, langPref: ['en'] });
    expect(result.subtitles.map((s) => s.url).sort()).toEqual(rows.map((r) => r.url).sort());
  });
});

describe('1.12 video timing no_candidates', () => {
  const head = Buffer.alloc(65536), tail = Buffer.alloc(65536), size = 1000000;
  const hint = { filename: 'Example.mkv', videoSize: size, videoHash: videoHash(size, head, tail) };
  const config = () => ({ ...loadConfig({ PUBLIC_MODE: 'true', AUTO_SHIFT: 'true' }), torboxApiKey: 'no-candidates-key' });
  afterEach(() => vi.useRealTimers());

  it('is not retryable after a full empty round and does not shorten the list cache', async () => {
    vi.useFakeTimers();
    const files = vi.fn(async () => []);
    const s = new VideoTimingService({ findFiles: files });
    const task = s.reference(config(), hint, 'movie', 'tt1');
    await vi.advanceTimersByTimeAsync(10000); expect(await task).toBeNull();
    expect(s.retryDelayMs(config(), hint, 'movie', 'tt1')).toBeUndefined();
    const calls = files.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60000);
    expect(await s.reference(config(), hint, 'movie', 'tt1')).toBeNull();
    expect(files.mock.calls.length).toBe(calls);
  });

  it('stays retryable when discovery never completed a round', async () => {
    vi.useFakeTimers();
    const files = vi.fn(() => new Promise<never>(() => {}));
    const s = new VideoTimingService({ findFiles: files });
    const task = s.reference({ ...config(), playbackDeadlineAt: Date.now() + 9000 }, hint, 'movie', 'tt1');
    await vi.advanceTimersByTimeAsync(10000); expect(await task).toBeNull();
    expect(s.retryDelayMs(config(), hint, 'movie', 'tt1')).toBeGreaterThanOrEqual(0);
  });
});
