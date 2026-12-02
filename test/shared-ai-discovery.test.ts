import {arabicRtl} from '../src/shift/rtl.js';
import {mockNetwork} from './mock-network.js';
import * as outbound from '../src/public-fetch.js';
import {parseShiftPath, sharedSyncBody } from '../src/shift/route.js';
import {SharedSyncLibrary} from '../src/shared-sync.js';
import {formatArabic} from '../src/shift/arabic.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { createApp } from '../src/server.js';
import { AISubtitleHTTP } from '../src/ai-http.js';
import { AITranslationService } from '../src/ai/service.js';
import { AIArtifactCache } from '../src/ai/cache.js';
import { parseAISubtitles, sha256, timingHash } from '../src/ai/subtitles.js';
import type { AIArtifact } from '../src/ai/types.js';
import { UserConfigStore, validateUserConfig } from '../src/user-config.js';
import { loadConfig } from '../src/config.js';
import { ProviderHub } from '../src/providers.js';
import { fetchForRequest } from '../src/upstream/fetch.js';
import { runPipeline } from '../src/pipeline.js';

vi.mock('../src/upstream/fetch.js', () => ({ fetchForRequest: vi.fn() }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const sourceUrl=(url:string)=>parseShiftPath(new URL(url).pathname)?.url??url;
const onsets: number[] = []; let t = 10, seed = 314159;
for (let i = 0; i < 90; i++) { seed = seed * 16807 % 2147483647; t += 2 + seed % 500 / 100; onsets.push(t); }
const clock = (seconds: number) => {
  const ms = Math.round(seconds * 1000);
  return [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60].map(n => String(n).padStart(2, '0')).join(':') + ',' + String(ms % 1000).padStart(3, '0');
};
const srt = (text = 'حوار عربي', offset = 0) => onsets.map((t, i) => `${i + 1}\n${clock(t + offset)} --> ${clock(t + offset + 1)}\n${text} ${i + 1}`).join('\n\n') + '\n';

async function fixture(run: (f: Awaited<ReturnType<typeof setup>>) => Promise<void>, limit = 4, aiEnabled = false,verifyEnabled=false) {
  const f = await setup(limit, aiEnabled,verifyEnabled);
  try { await run(f); } finally { await new Promise<void>(resolve => f.server.close(() => resolve())); await rm(f.dir, { recursive: true, force: true }); }
}
async function setup(limit: number, aiEnabled: boolean,verifyEnabled=false) {
  // Older fixtures disabled verification; automatic processing now needs real cue bodies.
  if(!verifyEnabled)vi.spyOn(outbound,'remoteFetch').mockImplementation(async (url,init)=>{
    const target=new URL(String(url));
    if(target.hostname==='subs.example')return fetch(origin+target.pathname,init);
    return new Response(srt('حوار من المصدر '+target.pathname));
  });
  const dir = await mkdtemp(join(tmpdir(), 'subsyncer-shared-ai-'));
  const cacheDir = join(dir, 'ai'), cache = new AIArtifactCache({ cacheDir });
  const users = new UserConfigStore(join(dir, 'users'));
  const userConfig = { maxResults: limit, verify: verifyEnabled, ...(aiEnabled ? { aiEnabled: true, aiProvider: 'gemini', aiApiKey: 'private-key-never-shared', aiModel: 'gemini-test', aiSourceLanguage: 'en' } : {}) };
  const arabic = users.save(validateUserConfig({ ...userConfig, resultLocale: 'ar', resultFormat: 'full' }));
  const english = users.save(validateUserConfig({ ...userConfig, resultLocale: 'en', resultFormat: 'full' }));
  const providerFetch = vi.fn<typeof fetch>(async () => { throw Error('No paid calls'); });
  const providers = new ProviderHub(providerFetch);
  vi.spyOn(providers, 'search').mockResolvedValue({ subtitles: [], errors: [] });
  const base = loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example', LANG_PREF: 'ar' });
  const service = new AITranslationService({ cacheDir, fetch: providerFetch });
  const translate = vi.spyOn(service, 'translate');
  const ai = new AISubtitleHTTP(base, providers, { service, resolve: () => base });
  const syncLibrary=new SharedSyncLibrary(join(dir,'shared-sync'));
  const server = createServer(createApp(base, { users, providers, ai,syncLibrary }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  let nativeCount=limit,englishCount=1;
  vi.mocked(fetchForRequest).mockReset().mockImplementation(async (_bases, path, _timeout) => ({
    subtitles: /langs=eng/.test(path)
      ? Array.from({length:englishCount},(_,i)=>({ id: 'english-source-'+i, lang: 'eng', url: 'https://cdn.example/en'+i+'.srt', releaseName: 'Movie.2026.WEB-DL-A', origin: 'builtin' as const }))
      : Array.from({ length: nativeCount }, (_, i) => ({ id: 'native-' + i, lang: 'ara', url: `https://cdn.example/${i}.srt`, releaseName: 'Movie.2026.WEB-DL-A', origin: 'builtin' as const })),
    ok: [], failed: [], resolvedPath: null,
  }));
  const publish = async (overrides: Partial<AIArtifact> = {}) => {
    const content = overrides.srt ?? srt();
    const cues = parseAISubtitles(content);
    const artifact: AIArtifact = {
      id: randomBytes(24).toString('base64url'), key: randomBytes(32).toString('hex'), srt: content, createdAt: Date.now(), provider: 'openrouter', model: 'cached-model', sourceLanguage: 'en', targetLanguage: 'ar', public: true,
      metadata: { mediaId: 'tt123', mediaType: 'movie', title: 'Movie', release: 'Movie.2026.WEB-DL-A' }, cueCount: cues.length, contentHash: sha256(content), timingHash: timingHash(cues), scopeHash: sha256('another-user'), cacheHit: false, ...overrides,
    };
    await cache.put(artifact);
    // Publish through the same service cache so discovery cache revisions change.
    const serviceCache = (service as unknown as { cache: AIArtifactCache }).cache;
    await serviceCache.put(artifact);
    return artifact;
  };
  const call = async (type = 'movie', id = 'tt123', owner = arabic, hash?:string) => {
    const response = await fetch(`${origin}/u/${owner}/subtitles/${type}/${encodeURIComponent(id)}${hash?'/filename=Movie.2026.2160p.WEB-DL-A.mkv&videoHash='+hash:''}.json`);
    expect(response.status).toBe(200);
    return await response.json() as { subtitles: Array<{ id: string; label?: string; lang: string; url: string }> };
  };
  return { dir, cacheDir, cache, ai, service, translate, providerFetch, providers, base, server, origin, arabic, english, publish, call,syncLibrary,setEnglishCount:(count:number)=>englishCount=count,setNativeCount:(count:number)=>nativeCount=count };
}

describe('public completed AI subtitles in Stremio discovery', () => {
  it('serves the exact public episode to another user without an AI key and excludes private and other-episode files', async () => fixture(async f => {
    const metadata = { mediaId: 'tt10233448:1:1', mediaType: 'series' as const, title: 'Vinland Saga', release: 'Vinland.Saga.S01E01.WEBRip-A' };
    f.setNativeCount(3);
    const shared = await f.publish({ metadata });
    await f.publish({ metadata, public: false, srt: srt('ترجمة خاصة') });
    await f.publish({ metadata: { ...metadata, mediaId: 'tt10233448:1:2', release: 'Vinland.Saga.S01E02.WEBRip-A' }, srt: srt('حلقة أخرى') });
    await f.publish({ metadata, targetLanguage: 'en', srt: srt('English') });
    for (const owner of [f.arabic, f.english]) {
      const result = await f.call('series', metadata.mediaId, owner);
      const rows = result.subtitles.filter(row => sourceUrl(row.url).includes('/ai/download/'));
      expect(result.subtitles).toHaveLength(4); expect(rows).toHaveLength(1);
      expect(sourceUrl(rows[0]!.url)).toContain(shared.id); expect(rows[0]!.lang).toBe('ara');
      expect(rows[0]!.id).toContain(owner === f.arabic ? 'ترجمة آلية' : 'OpenRouter');
      expect(rows[0]!.id).toContain(owner === f.arabic ? 'محفوظة' : 'cached');
      expect(JSON.stringify(result)).not.toContain(shared.scopeHash);
      const file = await fetch(f.origin + new URL(rows[0]!.url).pathname);
      expect(file.status).toBe(200); expect(await file.text()).toBe(arabicRtl(formatArabic(shared.srt,{punctuation:true,diacritics:true,numerals:true})));
    }
    expect(f.translate).not.toHaveBeenCalled(); expect(f.providerFetch).not.toHaveBeenCalled();
  }));

  it.each([4, 6, 8])('ranks completed AI files in the %i ordinary slots including lazy AI offers in the configured total', async limit => fixture(async f => {
    f.setNativeCount(limit-4);
    for (let i = 0; i < 3; i++) await f.publish({ srt: srt('ترجمة ' + i), provider: i === 0 ? 'gemini' : 'openrouter' });
    const result = await f.call();
    expect(result.subtitles).toHaveLength(limit);
    expect(result.subtitles.filter(row => sourceUrl(row.url).includes('/ai/download/'))).toHaveLength(3);
    expect(result.subtitles.filter(row => row.url.includes('/ai/job/'))).toHaveLength(1);
    expect(vi.mocked(fetchForRequest).mock.calls.some(call => /langs=eng/.test(String(call[1])))).toBe(true);
    expect(f.translate).not.toHaveBeenCalled(); expect(f.providerFetch).not.toHaveBeenCalled();
  }, limit, true), 15000);

  it('preserves a completed AI result alongside new translation offers', async () => fixture(async f => {
    f.setNativeCount(2);
    await f.publish();
    const result = await f.call();
    expect(result.subtitles).toHaveLength(4);
    expect(result.subtitles.filter(row => sourceUrl(row.url).includes('/ai/download/'))).toHaveLength(1);
    const lazy = result.subtitles.filter(row => row.url.includes('/ai/job/'));
    expect(lazy).toHaveLength(1); expect(lazy[0]!.id).toContain('ترجمة آلية');
    expect(f.translate).not.toHaveBeenCalled(); expect(f.providerFetch).not.toHaveBeenCalled();
  }, 4, true));

  it('invalidates a cached result list immediately when a new public translation completes', async () => fixture(async f => {
    f.setNativeCount(3);
    expect((await f.call()).subtitles).toHaveLength(3);
    await f.publish();
    expect((await f.call()).subtitles).toHaveLength(4);
    expect(fetchForRequest).toHaveBeenCalledTimes(2);
    await f.publish({ public: false, srt: srt('ترجمة خاصة') });
    expect((await f.call()).subtitles).toHaveLength(4);
    expect(fetchForRequest).toHaveBeenCalledTimes(2);
  }));

  it('does not discover corrupt, future-dated, or unlinked uploaded files', async () => fixture(async f => {
    const corrupt = await f.publish(), future = await f.publish({ srt: srt('مستقبلية') });
    for (const [item, change] of [[corrupt, { contentHash: '0'.repeat(64) }], [future, { createdAt: Date.now() + 86400000 }]] as const) {
      const path = join(f.cacheDir, item.key + '.json');
      const value = JSON.parse(await readFile(path, 'utf8')); await writeFile(path, JSON.stringify({ ...value, ...change }));
    }
    await f.publish({ metadata: { title: 'Uploaded subtitle', release: 'Movie.WEB-DL-A' }, srt: srt('مرفوعة') });
    expect((await f.call()).subtitles).toHaveLength(4);
  }));

  it('aligns cached Arabic subtitles against verified video timing without downloading them again', async () => fixture(async f => {
    await f.publish({ srt: srt('حوار عربي', -2.5) });
    const shared = await f.ai.shared(f.base, { id: 'tt123', type: 'movie' });
    const network = vi.fn(async () => { throw Error('Cached verification must stay local'); });
    mockNetwork( network);
    const result = await runPipeline(shared.subtitles, {}, { ...f.base, verify: true, autoShift: true, resultLocale: 'ar' }, {
      localSubtitles: shared.localSubtitles, timingReference: { timeline: onsets, source: 'embedded', method: 'mkv-index', bytesRead: 100 },
    });
    expect(result.subtitles).toHaveLength(1);
    expect(result.subtitles[0]!.id).toContain('ترجمة آلية'); expect(result.subtitles[0]!.id).toContain('محفوظة');
    expect(result.subtitles[0]!.id).toContain('تمت المزامنة'); expect(result.subtitles[0]!.url).toContain('/shift/');
    expect(network).not.toHaveBeenCalled(); expect(f.translate).not.toHaveBeenCalled();
  }));
});

it('keeps both new AI slots inside the configured four-result total',async()=>fixture(async f=>{
 f.setNativeCount(1);f.setEnglishCount(2);for(let i=0;i<3;i++)await f.publish({srt:srt('ترجمة '+i)});
 const result=await f.call();expect(result.subtitles).toHaveLength(4);expect(result.subtitles.filter(row=>sourceUrl(row.url).includes('/ai/download/'))).toHaveLength(1);expect(result.subtitles.filter(row=>row.url.includes('/ai/job/'))).toHaveLength(2);expect(f.translate).not.toHaveBeenCalled();
},4,true));
it('reuses a verified hash and offers other hashes only as unconfirmed candidates',async()=>fixture(async f=>{
 const hash='1234567890abcdef';expect((await f.call('movie','tt123',f.english,hash)).subtitles.some(row=>row.id.includes('SubSyncer Sync'))).toBe(false);
 const row={mediaId:'tt123',mediaType:'movie' as const,videoHash:hash,release:'Movie.2026.2160p.WEB-DL-A.mkv',body:srt(),agreement:1,corrected:true};f.syncLibrary.publish({...row,owner:'install-1'});const item=f.syncLibrary.publish({...row,owner:'install-2'});
 const result=await f.call('movie','tt123',f.english,hash),shared=result.subtitles.filter(row=>row.id.includes('SubSyncer Sync'));
 expect(result.subtitles).toHaveLength(4);expect(shared).toHaveLength(1);expect(shared[0]!.id).toContain('SubSyncer Sync');expect(shared[0]!.id).toContain('100%');expect(parseShiftPath(new URL(shared[0]!.url).pathname)?.url).toContain(item!.id);
 expect((await f.call()).subtitles.some(row=>row.id.includes('SubSyncer Sync'))).toBe(false);
 const fallback=(await f.call('movie','tt123',f.english,'abcdef1234567890')).subtitles.filter(row=>row.id.includes('SubSyncer Sync'));
 expect(fallback).toHaveLength(1);expect(fallback[0]!.id).toContain('timing unconfirmed');expect(fallback[0]!.id).not.toContain('sync fixed');expect(fallback[0]!.id).toContain('100% filename match');expect(fallback[0]!.id).not.toContain('100% timing match');
 const response=await fetch(f.origin+new URL(shared[0]!.url).pathname);expect(response.status).toBe(200);expect(await response.text()).toContain('حوار عربي');expect(f.translate).not.toHaveBeenCalled();
}));

it('publishes a verified automatic Stremio correction only after GET, then reuses it for another viewer',async()=>fixture(async f=>{
 const {VideoTimingService}=await import('../src/video-sync/service.js');
 vi.spyOn(VideoTimingService.prototype,'reference').mockResolvedValue({timeline:onsets,source:'embedded',method:'mkv-index',bytesRead:131072,trusted:true});
 vi.spyOn(f.ai,'mediaMetadata').mockResolvedValue({id:'tt123',type:'movie',title:'Movie'});
 const transport=globalThis.fetch,original=srt('حوار عربي',3);
 const network=vi.fn<typeof fetch>(async(url,init)=>String(url).startsWith(f.origin)?transport(url,init):new Response(original));mockNetwork(network);
 const hash='1234567890abcdef',list=await f.call('movie','tt123',f.english,hash);
 const corrected=list.subtitles.find(row=>row.id.includes('sync fixed'))!;expect(corrected).toBeDefined();expect(f.syncLibrary.latest('movie')).toEqual([]);
 const path=new URL(corrected.url).pathname;
 expect((await transport(f.origin+path,{method:'HEAD'})).status).toBe(200);expect(f.syncLibrary.latest('movie')).toEqual([]);
 const publish=vi.spyOn(f.syncLibrary,'publish');publish.mockImplementationOnce(()=>{throw Error('Storage unavailable');});const warning=vi.spyOn(console,'warn').mockImplementation(()=>{});
 const first=await transport(f.origin+path);expect(first.status).toBe(200);expect(f.syncLibrary.latest('movie')).toEqual([]);expect(warning).toHaveBeenCalledWith(JSON.stringify({event:'automatic_sync_publish_failed',stage:'download',reason:'storage_or_validation_error'}));
 const response=await transport(f.origin+path);expect(response.status).toBe(200);const body=await response.text();expect(body).toContain(clock(onsets[0]!));
 // Changed on purpose (2026-11-27 audit): one install's correction waits until a second install's matching correction.
 expect(f.syncLibrary.latest('movie')).toEqual([]);
 const secondList=await f.call('movie','tt123',f.arabic,hash),secondRow=secondList.subtitles.find(row=>{const shift=parseShiftPath(new URL(row.url).pathname);return !!shift&&shift.offset!==0;})!;expect(secondRow).toBeDefined();
 expect((await transport(f.origin+new URL(secondRow.url).pathname)).status).toBe(200);
 expect(f.syncLibrary.latest('movie')).toHaveLength(1);// the library keeps the repaired text before Arabic display formatting (each viewer's own is applied when served)
 expect(f.syncLibrary.get(f.syncLibrary.forMedia('tt123')[0]!.id)?.body).toBe(sharedSyncBody(original,parseShiftPath(path)!));
 const next=await f.call('movie','tt123',f.english,hash);expect(next.subtitles.some(row=>row.id.includes('SubSyncer Sync'))).toBe(true);
 const usage=await(await transport(f.origin+`/u/${f.english}/api/subtitles/usage`)).json() as {sync:{used:number;enforced?:boolean}};expect(usage.sync).toMatchObject({used:0,enforced:false});expect(f.translate).not.toHaveBeenCalled();
},4,false,true));
