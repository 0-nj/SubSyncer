import {mockNetwork} from './mock-network.js';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { runPipeline } from '../src/pipeline.js';
import { loadConfig } from '../src/config.js';
import { ProviderHub } from '../src/providers.js';
import { ProviderError, providerError } from '../src/provider-error.js';
import { SubtitleDiskCache } from '../src/subtitle-cache.js';
// the new keyless sources would ask these tests' fetch mocks for every title
beforeEach(()=>vi.stubEnv('DISABLED_SOURCES','tsukihime,aninzb,thesubtitledb,moviesubtitles,subtitulamos,altyazidb'));afterEach(()=>vi.unstubAllEnvs());

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const config = (extra = {}) => ({ ...loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example', LANG_PREF: 'en', VERIFY_LIMIT: '12' }), relabel: false, removeHearingImpaired: false, fixUppercase: false, fixOcr: false, fixOverlaps: false, ...extra });
function srt(offset = 0, name = 'Dialogue', count = 120) {
  let t = 10, seed = 7;
  const stamp = (n: number) => { const ms = Math.round(n * 1000); return `${String(Math.floor(ms / 3600000)).padStart(2,'0')}:${String(Math.floor(ms / 60000)%60).padStart(2,'0')}:${String(Math.floor(ms / 1000)%60).padStart(2,'0')},${String(ms%1000).padStart(3,'0')}`; };
  return Array.from({ length: count }, (_, i) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; t += 1.5 + seed / 2 ** 31 * 6; return `${i+1}\n${stamp(t+offset)} --> ${stamp(t+offset+1)}\n${name} ${i+1} حوار المشهد\n`; }).join('\n');
}
const row = (id: string, more = {}) => ({ id, lang: 'en', url: `https://cdn.example/${id}.srt`, ...more });
const tokenOf = (url: string) => new URL(url).pathname.split('/')[2]!.replace('.srt','');
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('usable subtitle results', () => {
  it('prefers first-tier providers over a fallback with a better release name', async () => {
    const filename='The.Crow.Girl.S01E02.1080p.WEB-DL-WIKI.mkv';
    mockNetwork( async (url: string) => new Response(srt(0,url)));
    const result=await runPipeline([row('cat',{upstream:'subtitlecat',releaseName:filename}),row('subdl',{upstream:'subdl'}),row('ss',{upstream:'subsource'}),row('os',{upstream:'opensubtitles-api'}),row('wyzie',{upstream:'wyzie-charlie'})],{filename},config({maxResults:6}));
    expect(result.subtitles).toHaveLength(5);expect(result.subtitles.at(-1)!.id).toBe('cat');
  });
  it('keeps the fallback when first-tier downloads fail or name the wrong episode', async () => {
    mockNetwork( async (url: string) => url.includes('bad') ? new Response('Error',{status:502}) : new Response(srt()));
    const result=await runPipeline([row('bad',{upstream:'subdl'}),row('wrong',{upstream:'subsource',releaseName:'The.Crow.Girl.S01E03'}),row('cat',{upstream:'subtitlecat',releaseName:'The.Crow.Girl.S01E02'})],{},config(),{season:1,episode:2});
    expect(result.subtitles.map(s=>s.id)).toEqual(['cat']);
  });
  it('keeps a full fallback ahead of a forced first-tier track', async () => {
    mockNetwork( async (url: string) => new Response(srt(0,url)));
    const result=await runPipeline([row('signs',{upstream:'subdl',releaseName:'Movie.Forced.Signs'}),row('full',{upstream:'subtitlecat'})],{},config());
    expect(result.subtitles[0]!.id).toBe('full');
  });
  it('lets a provider hash claim decide between preferred providers', async () => {
    mockNetwork( async (url: string) => new Response(srt(0,url)));
    const result=await runPipeline([row('primary',{upstream:'subdl'}),row('hash',{upstream:'opensubtitles-api',moviehash:true,origin:'first-party' as const})],{videoHash:'abcdef'},config());
    expect(result.subtitles[0]!.id).toBe('hash');
  });
  it('keeps provider preference above a fallback addon hash claim', async () => {
    mockNetwork( async (url: string) => new Response(srt(0,url)));
    const result=await runPipeline([row('primary',{upstream:'subdl'}),row('v3',{upstream:'opensubtitles-v3',moviehash:true,origin:'first-party' as const})],{videoHash:'abcdef'},config());
    expect(result.subtitles[0]!.id).toBe('primary');
  });
  it('keeps detailed results visible to clients filtering by subtitle language', async () => {
    mockNetwork( async () => new Response(srt()));
    const result = await runPipeline([row('arabic', { lang: 'ar', releaseName: 'Movie.2026.1080p.WEB-DL-WIKI' })], {}, config({ langPref: ['ar'], relabel: true, resultLocale: 'ar' }));
    const arabicTracks = result.subtitles.filter(subtitle => subtitle.lang === 'ara');
    expect(arabicTracks).toHaveLength(1);
    expect(arabicTracks[0]!.label).toMatch(/^١\./);
    expect(arabicTracks[0]!.label).not.toContain('ويب ديل');
    expect(arabicTracks[0]!.id).toBe(arabicTracks[0]!.label);
    expect(arabicTracks[0]!.id).toContain('🟡 غير مؤكد');
  });
  it('returns a standard language code without detailed labels when details are disabled', async () => {
    mockNetwork( async () => new Response(srt()));
    const result = await runPipeline([row('english')], {}, config({ relabel: false }));
    expect(result.subtitles).toHaveLength(1);
    expect(result.subtitles[0]!.lang).toBe('eng');
    expect(result.subtitles[0]).not.toHaveProperty('label');
    expect(result.subtitles[0]!.id).toBe('english');
  });
  it('finds playable tracks past the initial failed downloads and returns no unchecked links', async () => {
    mockNetwork( async (url: string) => url.includes('bad') ? json({ err: 'quota' }, 502) : new Response(srt(0,url.includes('good1')?'First translation':'Second translation')));
    const rows = [...Array.from({ length: 16 }, (_, i) => row('bad'+i,{upstream:'same-source'})), row('good1',{upstream:'same-source'}), row('good2',{upstream:'same-source'})];
    const result = await runPipeline(rows,{},config({maxResults:8,verifyScanLimit:24}));
    expect(result.subtitles.map(s=>s.id)).toEqual(['good1','good2']);
    expect(result.stats.verified).toBe(2); expect(result.stats.inspected).toBe(18);
  });
  it('rejects a one-cue placeholder, HTTP failures and downloads refused to the server', async () => {
    mockNetwork( async (url: string) => url.includes('placeholder') ? new Response(srt(0,'No subtitles available',1)) : url.includes('blocked') ? new Response('Blocked',{status:403}) : new Response(srt()));
    const result = await runPipeline([row('placeholder'),row('blocked'),row('good')],{},config());
    expect(result.subtitles.map(s=>s.id)).toEqual(['good']);
  });
  it('enforces the scan ceiling and deduplicates identical subtitle bodies', async () => {
    mockNetwork( async () => new Response(srt()));
    const result = await runPipeline(Array.from({length:20},(_,i)=>row(String(i))),{},config({verifyScanLimit:4,maxResults:8}));
    expect(result.stats.inspected).toBe(4); expect(result.subtitles).toHaveLength(1);
  });
  it('samples independent providers rather than spending the whole budget on one failed provider', async () => {
    const calls: string[] = [];
    mockNetwork(async (url:string)=>{calls.push(url);return url.includes('bad')?new Response('Error',{status:502}):new Response(srt());});
    const result = await runPipeline([...Array.from({length:30},(_,i)=>row('bad'+i,{upstream:'bad',downloadLimited:true})),row('good',{upstream:'good'})],{},config({maxResults:4,verifyScanLimit:4}));
    expect(result.subtitles.map(s=>s.id)).toEqual(['good']);expect(calls.slice(0,4).some(u=>u.includes('good'))).toBe(true);
  });
});

describe('video-specific timing', () => {
  it('never shifts or claims in-sync timing from subtitle consensus alone', async () => {
    mockNetwork(async (url:string)=>new Response(srt(url.includes('bluray')?24:0,url.includes('bluray')?'Blu-ray translation':'Web translation')));
    const result=await runPipeline([row('web1'),row('web2'),row('bluray')],{},config({autoShift:true}));
    expect(result.subtitles.every(s=>!s.url.includes('/shift/'))).toBe(true);
    expect(result.subtitles.every(s=>!s.lang.includes('timing confirmed') && !s.label?.includes('in sync'))).toBe(true);
  });
  it('aligns against a hash-matched video reference while leaving that reference unchanged', async () => {
    mockNetwork(async (url:string)=>new Response(srt(url.includes('late')?4:0,url.includes('late')?'Late translation':'Reference translation')));
    const result=await runPipeline([row('reference',{moviehash:true,origin:'first-party' as const}),row('late')],{videoHash:'abcdef'},config({autoShift:true}));
    expect(result.subtitles.find(s=>s.id==='reference')!.url).not.toContain('/shift/');
    expect(result.subtitles.find(s=>s.id==='late')!.url).toContain('/shift/n4_000/p1_000/');
  });
  it('ranks the matching Blu-ray release without treating its timing as video evidence', async () => {
    const filename='The.Gentlemen.2019.UHD.BluRay.2160p.TrueHD.Atmos.7.1.HEVC.REMUX-FraMeSToR.mkv';
    mockNetwork(async (url:string)=>new Response(srt(url.includes('reference')?24:0,url.includes('reference')?'Blu-ray translation':'Web translation')));
    const result=await runPipeline([row('web1',{releaseName:'The.Gentlemen.2019.1080p.WEB-DL-YIFY'}),row('web2',{releaseName:'The.Gentlemen.2019.720p.WEB-DL-YIFY'}),row('reference',{releaseName:filename})],{filename},config({autoShift:true}));
    expect(result.subtitles[0]!.id).toBe('reference');expect(result.subtitles[0]!.url).not.toContain('/shift/');
    expect(result.subtitles.find(s=>s.id==='web1')!.url).not.toContain('/shift/');
    expect(result.stats.timingReady).toBe(0);
  });
});

describe('quota protection and persistent downloads', () => {
  it('recognizes account quota responses and their UTC reset without retaining provider messages', async () => {
    const reset = new Date(Date.now()+3600000).toISOString();
    const subdl=await providerError(json({error:'api_download_limit_exceeded',resetAt:reset,message:'private account details'},429));
    expect(subdl.code).toBe('download_quota');expect(subdl.retryAt).toBe(Date.parse(reset));expect(subdl.message).not.toContain('private');
    const os=await providerError(json({remaining:0,message:'Quota renewed at 2026-10-12 00:00:00 UTC'},406));
    expect(os.code).toBe('download_quota');
    expect((await providerError(json({message:'Rate limited'},429))).code).toBe('upstream_http');
  });
  it('keeps cached paid subtitles across restarts, isolates credentials, and persists quota cooldowns', async () => {
    const dir=mkdtempSync(join(tmpdir(),'subsyncer-subtitle-cache-'));
    let downloads=0,quota=false;
    const zip=zipSync({'Movie.srt':strToU8(srt())});
    const fetcher=(async(url: string|URL)=>{
      if(String(url).includes('api.subdl.com'))return json({subtitles:[{url:'/subtitle/12-13.zip',language:'en'}]});
      downloads++;return quota?json({error:'api_download_limit_exceeded',retryAfterSeconds:3600},429):new Response(zip);
    }) as typeof fetch;
    try{
      const c=config({subdlApiKey:'first-test-key'});
      const one=new ProviderHub(fetcher,dir);const sub=(await one.search(c,'movie','tt1')).subtitles[0]!;
      await one.download(tokenOf(sub.url));expect(downloads).toBe(1);
      quota=true;
      const reopened=new ProviderHub(fetcher,dir);const restored=(await reopened.search(c,'movie','tt1')).subtitles[0]!;
      expect(await reopened.download(tokenOf(restored.url))).toContain('Dialogue');expect(downloads).toBe(1);
      const other={...c,subdlApiKey:'different-test-key'};const otherSub=(await reopened.search(other,'movie','tt1')).subtitles[0]!;
      await expect(reopened.download(tokenOf(otherSub.url))).rejects.toMatchObject({code:'download_quota',status:429});expect(downloads).toBe(2);
      const afterRestart=await new ProviderHub(fetcher,dir).search(other,'movie','tt1');expect(afterRestart.subtitles).toHaveLength(0);expect(afterRestart.errors[0]).toContain('download quota exhausted');expect(afterRestart.stableErrors).toBe(true);
      expect(readdirSync(dir).every(name=>name==='tickets'||name==='search-usage'||name==='search-library'||/^[a-f0-9]{64}\.(srt|quota\.json)$/.test(name))).toBe(true);
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
  it('bounds disk bytes, expires old files, and rejects unsafe cache keys', async () => {
    const dir=mkdtempSync(join(tmpdir(),'subsyncer-cache-bounds-'));
    try{
      const cache=new SubtitleDiskCache(dir,8,1000),a='a'.repeat(64),b='b'.repeat(64);
      await cache.set('../invalid','abc');expect(readdirSync(dir)).toHaveLength(0);
      await cache.set(a,'abcde');await cache.set(b,'vwxyz');expect(await cache.get(a)).toBeUndefined();expect(await cache.get(b)).toBe('vwxyz');
      const now=Date.now();vi.spyOn(Date,'now').mockReturnValue(now+1001);expect(await cache.get(b)).toBeUndefined();
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
});

describe('download-limited sources during playback', () => {
  const limited = (id: string) => row(id, { upstream: 'opensubtitles-api', downloadLimited: true });
  it('checks only free sources without file details and lists the limited rows unchecked', async () => {
    const calls: string[] = [];
    mockNetwork(async (url: string) => { calls.push(url); return new Response(srt()); });
    const result = await runPipeline([limited('os1'), limited('os2'), row('free1', { upstream: 'free' })], {}, config({ maxResults: 6, playbackDeadlineAt: Date.now() + 9000 }), { budgetScope: 'install-a|tt1' });
    expect(calls.some(u => u.includes('/os'))).toBe(false);
    expect(result.subtitles.map(s => s.id).sort()).toEqual(['free1', 'os1', 'os2']);
  });
  it('keeps keyed sources ahead of free ones even when only the free ones were checked', async () => {
    mockNetwork(async (url: string) => new Response(srt(0, 'Line from ' + url)));
    const keyed = ['subdl', 'opensubtitles-api', 'subdl'].map((upstream, i) => row('key' + i, { upstream, downloadLimited: true, origin: 'first-party' as const }));
    const free = Array.from({ length: 6 }, (_, i) => row('free' + i, { upstream: i % 2 ? 'subtitlecat' : 'yify', origin: 'first-party' as const }));
    let picked = 0;const seen: Array<{ unchecked?: boolean; backupUrls?: string[] }> = [];
    const onSelection = (file: { unchecked?: boolean; backupUrls?: string[] }) => { seen.push(file); return 'https://subs.example/pick/' + (++picked) + '.srt'; };
    const result = await runPipeline([...free, ...keyed], {}, config({ maxResults: 6, playbackDeadlineAt: Date.now() + 9000 }), { budgetScope: 'install-d|tt3', onSelection });
    expect(result.subtitles.slice(0, 3).map(s => s.id).sort()).toEqual(['key0', 'key1', 'key2']);
    // the unchecked keyed rows go through the check-when-picked link, so they are cleaned and checked like the others
    expect(result.subtitles.slice(0, 3).every(s => s.url.startsWith('https://subs.example/pick/'))).toBe(true);
    // each is marked unchecked and carries the other keyed rows as backups, in list order
    expect(seen.slice(0, 3).every(f => f.unchecked === true && (f.backupUrls ?? []).length === 2)).toBe(true);
    expect(result.subtitles).toHaveLength(6);
  });
  it('takes backups from other sites first: a site that refuses one file refuses its others too', async () => {
    mockNetwork(async () => new Response(srt()));
    const rows = ['opensubtitles-api', 'opensubtitles-api', 'opensubtitles-api', 'subdl', 'subsource'].map((upstream, i) => row('k' + i, { upstream, downloadLimited: true, origin: 'first-party' as const }));
    const seen: Array<{ sourceUrl?: string; backupUrls?: string[] }> = [];
    const onSelection = (file: { sourceUrl?: string; backupUrls?: string[] }) => { seen.push(file); return 'https://subs.example/pick/' + seen.length + '.srt'; };
    await runPipeline(rows, {}, config({ maxResults: 6, playbackDeadlineAt: Date.now() + 9000 }), { budgetScope: 'install-e|tt4', onSelection });
    const site = (url: string) => (rows.find(r => r.url === url) as { upstream?: string }).upstream;
    const os = seen.filter(f => site(f.sourceUrl!) === 'opensubtitles-api');
    expect(os).toHaveLength(3);
    for (const file of os) expect(file.backupUrls!.slice(0, 2).map(site).sort()).toEqual(['subdl', 'subsource']);
  });
  it('shares one budget of limited checks between requests for the same install and title', async () => {
    const calls: string[] = [];
    mockNetwork(async (url: string) => { calls.push(url); return url.includes('/os') ? new Response('Error', { status: 502 }) : new Response(srt()); });
    const rows = Array.from({ length: 6 }, (_, i) => limited('os' + i));
    const ask = (scope: string) => runPipeline(rows, { filename: 'Movie.2020.1080p.WEB-DL-GROUP.mkv' }, config({ maxResults: 6, playbackDeadlineAt: Date.now() + 9000 }), { budgetScope: scope });
    await ask('install-b|tt2'); const first = calls.length;
    await ask('install-b|tt2'); expect(calls.length).toBe(first);           // the second request has no checks left
    expect(first).toBeLessThanOrEqual(3);
    await ask('install-c|tt2'); expect(calls.length).toBeGreaterThan(first);  // another install has its own budget
  });
  it('checks files it already holds without spending or needing the limited budget', async () => {
    const calls: string[] = [];
    mockNetwork(async (url: string) => { calls.push(url); return new Response('Error', { status: 502 }); });
    const rows = Array.from({ length: 6 }, (_, i) => limited('os' + i));
    const body = srt(), held = new Set<string>();
    const readLocal = async (url: string) => held.has(url) ? body : undefined;
    const isStored = async (url: string) => held.has(url);
    const ask = () => runPipeline(rows, { filename: 'Movie.2020.1080p.WEB-DL-GROUP.mkv' }, config({ maxResults: 6, playbackDeadlineAt: Date.now() + 9000 }), { budgetScope: 'install-e|tt4', readLocal, isStored });
    await ask(); const spentCalls = calls.length; expect(spentCalls).toBeGreaterThan(0);
    const before = await ask(); expect(calls.length).toBe(spentCalls); expect(before.stats.verified).toBe(0);  // budget used up
    held.add(rows[5]!.url);
    const after = await ask();
    expect(after.stats.inspected).toBe(1);          // the held file is checked although the budget is gone
    expect(calls.length).toBe(spentCalls);          // and nothing else is downloaded
  });
});
