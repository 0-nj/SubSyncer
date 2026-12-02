import {mockNetwork} from './mock-network.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkLimiter } from '../src/work-limit.js';
import { ResponseCache } from '../src/response-cache.js';
import { ProviderHub } from '../src/providers.js';
import { loadConfig } from '../src/config.js';
import { runPipeline, consensusTimeline } from '../src/pipeline.js';
import { buildLabel, buildRowLabel } from '../src/label/label.js';
import type { Candidate } from '../src/types.js';
import { zipSync, strToU8 } from 'fflate';
// These tests watch one provider's requests through a mock fetch; the keyless sources would add their own.
beforeEach(()=>vi.stubEnv('DISABLED_SOURCES','gestdown,tvsubtitles,animetosho,tsukihime,aninzb,thesubtitledb,moviesubtitles,subtitulamos,altyazidb'));
afterEach(()=>vi.unstubAllEnvs());

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
const json = (value: unknown) => new Response(JSON.stringify(value));
const srt = '1\n00:00:10,000 --> 00:00:12,000\n[DOOR CREAKS]\n\n2\n00:00:20,000 --> 00:00:22,000\nHello there\n\n3\n00:00:35,000 --> 00:00:37,000\nGood morning\n\n4\n00:00:53,000 --> 00:00:55,000\nHow are you\n\n5\n00:01:17,000 --> 00:01:19,000\nSee you tomorrow\n';
const config = (extra = {}) => ({ ...loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example', LANG_PREF: 'en' }), ...extra });
const tokenOf = (url: string) => new URL(url).pathname.split('/')[2]!.replace('.srt', '');

describe('bounded public work', () => {
  it('bounds concurrency, serves waiting work in order, and releases failed work', async () => {
    const gate = new WorkLimiter(2, 2);
    let active = 0, peak = 0;
    const order: number[] = [], releases: Array<() => void> = [];
    const jobs = [0, 1, 2, 3].map(i => gate.run(async () => {
      order.push(i); peak = Math.max(peak, ++active);
      await new Promise<void>(r => releases.push(r)); active--;
      if (i === 0) throw Error('upstream failed');
      return i;
    }));
    const settled = Promise.allSettled(jobs);
    await expect(gate.run(async () => 4)).rejects.toThrow('Work queue full');
    releases.shift()!(); releases.shift()!();
    await vi.waitFor(() => expect(order).toEqual([0, 1, 2, 3]));
    releases.shift()!(); releases.shift()!();
    expect((await settled).map(x => x.status)).toEqual(['rejected', 'fulfilled', 'fulfilled', 'fulfilled']);
    expect(peak).toBe(2); expect(await gate.run(async () => 5)).toBe(5);
  });

  it('coalesces 100 simultaneous identical misses and retries failed loads', async () => {
    const cache = new ResponseCache();
    const load = vi.fn(async () => ({ body: 'result', ttlMs: 60000 }));
    expect(await Promise.all(Array.from({ length: 100 }, () => cache.getOrLoad('movie', load)))).toEqual(Array(100).fill('result'));
    expect(load).toHaveBeenCalledTimes(1);
    await expect(cache.getOrLoad('failure', async () => { throw Error('offline'); })).rejects.toThrow('offline');
    expect(await cache.getOrLoad('failure', load)).toBe('result');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('expires responses and evicts by UTF-8 byte size and least recent use', async () => {
    const cache = new ResponseCache(2, 6);
    const arabic = vi.fn(async () => ({ body: 'أب', ttlMs: 1000 })); // four UTF-8 bytes
    const other = vi.fn(async () => ({ body: 'xyz', ttlMs: 1000 }));
    await cache.getOrLoad('ar', arabic); await cache.getOrLoad('en', other);
    await cache.getOrLoad('ar', arabic); expect(arabic).toHaveBeenCalledTimes(2);
    const now = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(now + 1001);
    await cache.getOrLoad('ar', arabic); expect(arabic).toHaveBeenCalledTimes(3);
    const lru = new ResponseCache(2);
    const load = vi.fn(async () => ({ body: 'x', ttlMs: 60000 }));
    await lru.getOrLoad('a', load); await lru.getOrLoad('b', load); await lru.getOrLoad('a', load);
    await lru.getOrLoad('c', load); await lru.getOrLoad('b', load); expect(load).toHaveBeenCalledTimes(4);
  });
});

describe('public download reuse and isolation', () => {
  it('reuses a subtitle across searches while separating credentials and episode packs', async () => {
    let downloads = 0;
    const zip = zipSync({ 'Show.S01E01.srt': strToU8(srt), 'Show.S01E02.srt': strToU8(srt.replace('Hello there', 'Episode two')) });
    const hub = new ProviderHub((async url => {
      if (String(url).includes('api.subdl.com')) return json({ subtitles: [{ url: '/subtitle/12-13.zip', language: 'en' }] });
      downloads++; return new Response(zip);
    }) as typeof fetch);
    const c = config({ subdlApiKey: 'first-key' });
    const one = (await hub.search(c, 'series', 'tt1:1:1')).subtitles[0]!;
    const again = (await hub.search(c, 'series', 'tt1:1:1')).subtitles[0]!;
    expect(again.url).toBe(one.url);
    await Promise.all([hub.download(tokenOf(one.url)), hub.download(tokenOf(again.url))]); expect(downloads).toBe(1);
    const two = (await hub.search(c, 'series', 'tt1:1:2')).subtitles[0]!;
    expect(two.url).not.toBe(one.url); expect(await hub.download(tokenOf(two.url))).toContain('Episode two');
    const privateCopy = (await hub.search(config({ subdlApiKey: 'second-key' }), 'series', 'tt1:1:1')).subtitles[0]!;
    expect(privateCopy.url).not.toBe(one.url); expect(JSON.stringify(privateCopy)).not.toContain('second-key');
  });

  it('does not cut off the included sources after 100 shared downloads', async () => {
    vi.stubEnv('COMMUNITY_SUBTITLES_BASE', 'https://community.example/token-path');
    let n = 0;
    const hub = new ProviderHub((async url => String(url).includes('/subtitles/') ? json({ subtitles: [{ id: String(++n), lang: 'eng', url: `https://cdn.example/${n}.srt` }] }) : new Response(srt)) as typeof fetch);
    for (let i = 0; i < 105; i++) {
      const sub = (await hub.search(config({ communityToken: 'shared' }), 'movie', 'tt1')).subtitles[0]!;
      expect(await hub.download(tokenOf(sub.url))).toContain('Hello there');
    }
  });

  it('allows paid downloads beyond the removed local daily cap', async () => {
    let id = 0;
    const hub = new ProviderHub((async url => String(url).includes('/search?') ? json([{ id: ++id, language: 'en', url: `https://cdn.example/${id}.srt` }]) : new Response(srt)) as typeof fetch);
    const c = config({ wyzieApiKey: 'paid-key' });
    for (let i = 0; i < 100; i++) {
      const sub = (await hub.search(c, 'movie', 'tt1')).subtitles[0]!; await hub.download(tokenOf(sub.url));
    }
    const last = (await hub.search(c, 'movie', 'tt1')).subtitles[0]!;
    await expect(hub.download(tokenOf(last.url))).resolves.toContain('Hello there');
    const other = (await hub.search(config({ wyzieApiKey: 'other-key' }), 'movie', 'tt1')).subtitles[0]!;
    expect(await hub.download(tokenOf(other.url))).toContain('Hello there');
  });

  it('shares an OpenSubtitles login among simultaneous searches', async () => {
    let logins = 0;
    const hub = new ProviderHub((async url => {
      if (String(url).endsWith('/login')) { logins++; await Promise.resolve(); return json({ token: 'login-token' }); }
      return json({ data: [] });
    }) as typeof fetch);
    const c = config({ opensubtitlesApiKey: 'key', opensubtitlesUsername: 'user', opensubtitlesPassword: 'password' });
    await Promise.all(Array.from({ length: 8 }, () => hub.search(c, 'movie', 'tt1')));
    expect(logins).toBe(1);
    await hub.search({ ...c, opensubtitlesPassword: 'new-password' }, 'movie', 'tt1'); expect(logins).toBe(2);
  });
});

describe('honest timing and independent cleanup', () => {
  it('cleans a lone verified subtitle even when timing repair is disabled', async () => {
    mockNetwork( async () => new Response(srt));
    const out = await runPipeline([{ id: 'one', lang: 'en', url: 'https://cdn.example/one.srt' }], {}, config({ verify: true, autoShift: false, removeHearingImpaired: true }));
    expect(out.subtitles[0]!.url).toContain('/shift/p0_000/p1_000/h/');
    expect(out.subtitles[0]!.lang).not.toContain('timing confirmed'); expect(out.subtitles[0]!.label).not.toContain('in sync');
    expect(consensusTimeline([[10, 20, 35, 53, 77]]).support).toBe(0);
  });

  it('does not call an uncorrected drift or offset fixed/in sync', () => {
    const c: Candidate = { raw: { id: 'a', lang: 'en', url: 'https://cdn.example/a.srt' }, releaseText: '', parsed: { parser: 'none', confidence: 0, sdh: false, dub: false }, score: 1, reasons: ['timing confirmed'], verification: { ok: true, status: 200, agreement: 0.9, rate: 25 / 24, offset: 3 } };
    expect(buildRowLabel(c, 0, 1)).not.toMatch(/fixed|in sync/);
    const offset = { ...c, verification: { ...c.verification!, rate: 1 } };
    expect(buildRowLabel(offset, 0, 1)).not.toContain('in sync');
    const repaired = { ...c, reasons: ['timing corrected'] };
    expect(buildRowLabel(repaired,0,1)).not.toContain('fixed');
    const backed = {...repaired,verification:{...c.verification!,timingAnchored:true,timingSource:'embedded' as const,differentCut:false,runnerUp:0}};
    expect(buildRowLabel(backed, 0, 1)).toContain('drift fixed');
    expect(buildLabel(backed, 0, 1)).not.toContain('drifts');
  });
});
