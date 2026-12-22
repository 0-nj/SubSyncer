import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Config } from '../src/config.js';
import type { RawSubtitle, RequestExtras } from '../src/types.js';

const mocked = vi.hoisted(() => ({ fetch: vi.fn(), pipeline: vi.fn(), imdb: vi.fn() }));
vi.mock('../src/upstream/fetch.js', () => ({ fetchForRequest: mocked.fetch }));
vi.mock('../src/pipeline.js', () => ({ runPipeline: mocked.pipeline, prefetchVerification: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../src/upstream/kitsu.js', () => ({ imdbPathFor: mocked.imdb }));
import { AISubtitleHTTP } from '../src/ai-http.js';
import { createApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { UserConfigStore, validateUserConfig } from '../src/user-config.js';
import { ProviderHub } from '../src/providers.js';
import { AITranslationService } from '../src/ai/service.js';
import { VideoTimingService } from '../src/video-sync/service.js';

const dirs: string[] = [];
beforeEach(() => {
  mocked.fetch.mockReset(); mocked.pipeline.mockReset(); mocked.imdb.mockReset();
  mocked.imdb.mockResolvedValue(null);
  vi.spyOn(AISubtitleHTTP.prototype,'mediaMetadata').mockResolvedValue(null);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  mocked.pipeline.mockImplementation(async (rows: RawSubtitle[], _extras: RequestExtras, c: Config) => ({
    subtitles: rows.slice(0, c.maxResults || rows.length).map(row => ({ ...row, lang: c.relabel ? 'native-labelled-language' : row.lang })),
    stats: { received: rows.length, verified: rows.length, inspected: rows.length, verificationFailures: 0, target: {} },
  }));
});
afterEach(() => { vi.restoreAllMocks(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const row = (id: string, extra: Partial<RawSubtitle> = {}): RawSubtitle => ({ id, url: `https://cdn.example/${encodeURIComponent(id)}.srt`, lang: 'eng', releaseName: 'Example.Movie.WEB-DL-A', upstream: 'aggregator', ...extra });
async function fixture(sourceRows: RawSubtitle[], limit = 4, sourceLanguage='en', extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'subsyncer-ai-discovery-')); dirs.push(dir);
  const users = new UserConfigStore(dir);
  const token = users.save(validateUserConfig({ language: 'ar', maxResults: limit, verify: false, aiEnabled: true, aiProvider: 'gemini', aiApiKey: 'private-ai-secret', aiModel: 'gemini-test', aiSourceLanguage: sourceLanguage, ...extra }));
  const base = loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example', LANG_PREF: 'ar' });
  const providerFetch = vi.fn<typeof fetch>();
  const providers = new ProviderHub(providerFetch);
  const search = vi.spyOn(providers, 'search').mockResolvedValue({ subtitles: [], errors: [] });
  const download = vi.spyOn(providers, 'download');
  const translate = vi.spyOn(AITranslationService.prototype, 'translate');
  mocked.fetch.mockImplementation(async (_bases: string[], path: string, timeout: number) => ({ subtitles: !path.includes('langs=ara') && /langs=/.test(path) ? sourceRows : Array.from({ length: limit }, (_, i) => row(`native-${i}`, { lang: 'ara' })), ok: [], failed: [], resolvedPath: null }));
  const app = createApp(base, { users, providers });
  const call = async (suffix = '') => {
    const req = Readable.from([]) as unknown as IncomingMessage;
    req.method = 'GET'; req.url = `/u/${token}/subtitles/movie/tt123${suffix}.json`; req.headers = { host: 'subs.example' };
    let text = '', status = 0;
    const res = { writeHead: (code: number) => { status = code; }, end: (body: string) => { text = body; }, setHeader: vi.fn() } as unknown as ServerResponse;
    await app(req, res);
    return { status, body: JSON.parse(text) as { subtitles: RawSubtitle[]; providerErrors?: string[] } };
  };
  return { call, token, providerFetch, search, download, translate };
}

describe('AI discovery through the addon server', () => {
  it('offers no AI subtitle for a title already in the target language, and still does for any other or unknown one', async () => {
    for(const [originalLanguage,offered] of [['ar',false],['ja',true],[undefined,true]] as const){
      const { call } = await fixture([row('source-a')]);
      vi.mocked(AISubtitleHTTP.prototype.mediaMetadata).mockResolvedValue({id:'tt123',type:'movie',title:'Example',...(originalLanguage?{originalLanguage}:{})});
      const { body } = await call('/videoHash=abcdef0123456789&filename=Example%20Movie.mkv&langs=ara');
      expect(body.subtitles.some(s=>/\/ai\//.test(s.url)),String(originalLanguage)).toBe(offered);
      expect(body.subtitles.some(s=>/native-/.test(s.url))).toBe(true);
    }
  });
  it('hides the AI subtitle when a finished search found nothing to translate', async () => {
    const name='/filename=Example%20Movie.mkv&langs=ara',hash='/videoHash=abcdef0123456789&filename=Example%20Movie.mkv&langs=ara';
    vi.spyOn(VideoTimingService.prototype,'cached').mockReturnValue(null);vi.spyOn(VideoTimingService.prototype,'peek').mockReturnValue(null);
    vi.spyOn(VideoTimingService.prototype,'prepare').mockImplementation(async(_config,extras)=>({extras,reference:null,status:'unavailable'}));
    const offered=async(sources:RawSubtitle[],path:string,language='auto',broken=false)=>{
      const { call } = await fixture(sources,4,language,{torboxApiKey:'private-video-key'});
      if(!broken)mocked.fetch.mockImplementation(async(_bases:string[],p:string)=>({subtitles:p.includes('langs=ara')?[row('native',{lang:'ara'})]:sources,ok:[],failed:[],resolvedPath:null}));
      if(broken)mocked.fetch.mockImplementation(async(_bases:string[],p:string)=>{if(!p.includes('langs=ara'))throw Error('down');return {subtitles:[row('native',{lang:'ara'})],ok:[],failed:[],resolvedPath:null};});
      const rows=(await call(path)).body.subtitles;expect(rows.some(s=>/native/.test(s.url))).toBe(true);
      return rows.some(s=>s.url.includes('/ai/job/'));
    };
    expect(await offered([],name)).toBe(false);
    expect(await offered([],name,'en')).toBe(false);
    expect(await offered([row('machine',{machineTranslated:true})],name)).toBe(false);
    expect(await offered([row('source-a')],name)).toBe(true);
    expect(await offered([row('source-fr',{lang:'fra'})],name,'en')).toBe(true); // another language can still be translated
    expect(await offered([],hash)).toBe(true); // a known file may hold its own text
    expect(await offered([],name,'auto',true)).toBe(true); // the search failed: not known
  });
  it('queries source-language subtitles while preserving video hash, filename, size and target-language offers', async () => {
    const { call, search, translate, download, providerFetch } = await fixture([row('source-a'), row('source-b')]);
    const response = await call('/videoHash=abcdef0123456789&videoSize=987654&filename=Example%20Movie.mkv&langs=ara');
    expect(response.status).toBe(200);
    const sourceRequest = mocked.fetch.mock.calls.find(call => /langs=eng/.test(String(call[1])))!;
    const path = String(sourceRequest[1]);
    const query = new URLSearchParams(path.slice(path.indexOf('/tt123/') + '/tt123/'.length, -5));
    expect(query.get('langs')).toBe('eng');
    expect(query.get('videoHash')).toBe('abcdef0123456789');
    expect(query.get('videoSize')).toBe('987654');
    expect(query.get('filename')).toBe('Example Movie.mkv');
    const sourceSearch = search.mock.calls.find(call => call[0].langPref.includes('en'))!;
    expect(sourceSearch[0]).toMatchObject({ queryLangs: ['ar', 'en'], relabel: false, maxResults: 2 });
    expect(sourceSearch[3]).toMatchObject({ videoHash: 'abcdef0123456789', videoSize: 987654, filename: 'Example Movie.mkv' });
    const aiRows = response.body.subtitles.filter(row => row.url.includes('/ai/job/'));
    expect(aiRows).toHaveLength(2);
    expect(aiRows.every(row => row.lang === 'ara')).toBe(true);
    expect(aiRows.every(row => /\/ai\/job\/[A-Za-z0-9_-]{32}\.srt$/.test(row.url))).toBe(true);
    expect(response.body.subtitles).toHaveLength(4);
    expect(JSON.stringify(response.body)).not.toContain('private-ai-secret');
    expect(translate).not.toHaveBeenCalled(); expect(download).not.toHaveBeenCalled(); expect(providerFetch).not.toHaveBeenCalled();
  });

  it('excludes YIFY metadata/embedded identities and machine-translated or wrong-language sources before ranking', async () => {
    const { call } = await fixture([
      row('aggregator:yify:1'), row('aggregator:yts:2'),
      row('generic-source', { source: 'YIFY' }), row('machine', { machineTranslated: true }),
      row('wrong-language', { lang: 'spa' }), row('safe-en', { lang: 'en' }), row('safe-eng'),
    ]);
    const response = await call();
    const sourcePipeline = mocked.pipeline.mock.calls.find(call => !(call[2] as Config).ai)!;
    expect((sourcePipeline[0] as RawSubtitle[]).map(row => row.id)).toEqual(['safe-en', 'safe-eng']);
    expect(response.body.subtitles.filter(row => row.url.includes('/ai/job/'))).toHaveLength(2);
    expect(response.body.subtitles).toHaveLength(4);
  });

  it.each([2,4,6,8,10])('keeps %i total results including two own AI offers', async limit => {
    const {call}=await fixture([row('a'),row('b'),row('c')],limit);
    const result=await call();
    expect(result.body.subtitles).toHaveLength(limit);
    expect(result.body.subtitles.filter(r=>!r.url.includes('/ai/job/'))).toHaveLength(limit-2);
    expect(result.body.subtitles.filter(r=>r.url.includes('/ai/job/'))).toHaveLength(2);
  });

  it('keeps all native slots when there are no eligible AI sources and reuses discovery without generation', async () => {
    const { call, translate } = await fixture([]);
    const first = await call(), second = await call();
    expect(first.body.subtitles).toHaveLength(4);
    expect(first.body.subtitles.every(row => !row.url.includes('/ai/job/'))).toBe(true);
    expect(second.body).toEqual(first.body);
    expect(mocked.fetch).toHaveBeenCalledTimes(3);
    expect(translate).not.toHaveBeenCalled();
  });
});

it('Auto uses English human subtitles before searching the original language',async()=>{
 const {call}=await fixture([],4,'auto');
 vi.mocked(AISubtitleHTTP.prototype.mediaMetadata).mockResolvedValue({id:'tt123',type:'movie',title:'Example',originalLanguage:'ja'});
 mocked.fetch.mockImplementation(async (_bases:string[],path:string,timeout:number)=>({subtitles:!path.includes('langs=jpn')&&!path.includes('langs=eng')?[row('native',{lang:'ara'})]:path.includes('langs=jpn')?[row('machine-ja',{lang:'ja',machineTranslated:true})]:[row('human-en')],ok:[],failed:[],resolvedPath:null}));
 const result=await call();expect(result.body.subtitles.filter(r=>r.url.includes('/ai/job/'))).toHaveLength(1);
 const source=mocked.pipeline.mock.calls.find(c=>!(c[2] as Config).ai)!;
 expect((source[0] as RawSubtitle[]).map(r=>r.id)).toEqual(['human-en']);
 expect(mocked.fetch.mock.calls.some(c=>String(c[1]).includes('langs=jpn'))).toBe(false);
});
