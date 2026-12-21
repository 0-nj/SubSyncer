import { afterEach, describe, expect, it, vi } from 'vitest';
import {markSourceBusy,NO_SOURCE_MESSAGE} from '../src/ai/source-timing.js';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { LibraryMetadata } from '../src/library-metadata.js';
import { AISubtitleHTTP, partialSubtitle } from '../src/ai-http.js';
import { parseAISubtitles } from '../src/ai/subtitles.js';
import { AITranslationService } from '../src/ai/service.js';
import { loadConfig, type Config } from '../src/config.js';
import { ProviderHub } from '../src/providers.js';
import {parseTimeline} from '../src/verify/cues.js';
import type { RawSubtitle } from '../src/types.js';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const owner = 'a'.repeat(32), other = 'b'.repeat(32);
const subtitle = '1\n00:00:01,000 --> 00:00:02,000\nHello\n\n2\n00:00:03,000 --> 00:00:04,000\nWorld\n';
const config = (): Config => ({ ...loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example' }), ai: { provider: 'gemini', apiKey: 'never-return-this-secret', model: 'gemini-test', sourceLanguage: 'en', targetLanguage: 'ar', sharePublic: false } });

it('reports processing while a selected subtitle is still loading rather than marking the job failed',async()=>{
 const f=await fixture();let resume!:(source:string)=>void;
 f.download.mockImplementationOnce(()=>new Promise<string>(resolve=>{resume=resolve;}));
 const {path}=offer(f.handler),pending=call(f.handler,path);
 await vi.waitFor(async()=>{const result=await call(f.handler,path.replace('.srt','.json'));expect(result.json()).toMatchObject({status:'in-progress',message:expect.stringContaining('still processing'),startedAt:expect.any(Number)});});
 resume(subtitle);const result=await pending;expect(result.status).toBe(200);expect(result.headers['x-subsyncer-status-url']).toBe(path.replace('.srt','.json'));
 expect((await call(f.handler,path.replace('.srt','.json'))).json().status).toBe('completed');
});
it.each([['en','AI translation in progress'],['ar','جارٍ الترجمة بالذكاء الاصطناعي']])('answers a slow pick with one %s "translating" line, then the file once ready',async(locale,line)=>{
 const f=await fixture();let resume!:(source:string)=>void;
 (f.handler as unknown as {options:{selectionWaitMs:number}}).options.selectionWaitMs=20;
 f.download.mockImplementationOnce(()=>new Promise<string>(resolve=>{resume=resolve;}));
 const c={...config(),resultLocale:locale as 'en'|'ar'};f.current.set(owner,c);
 const {path}=offer(f.handler,c),first=await call(f.handler,path);
 expect(first.status).toBe(200);expect(first.headers['cache-control']).toBe('no-store');
 expect(first.text).toContain(line);expect(first.text.match(/-->/g)).toHaveLength(1);
 resume(subtitle);await completed(f.handler,path.replace('.srt','.json'));
 const second=await call(f.handler,path);expect(second.status).toBe(200);expect(second.text).not.toContain(line);expect(second.text.match(/-->/g)).toHaveLength(2);
});
it.each([['en','The rest is still translating'],['ar','باقي الترجمة قيد التنفيذ']])('partial file ends with one %s "more is coming" cue after the last line',(locale,line)=>{
 const body=partialSubtitle(subtitle,locale),cues=parseAISubtitles(body);
 expect(cues).toHaveLength(3);expect(cues[2]!.text).toContain(line);expect(cues[2]!.start).toBe(cues[1]!.end+1000);expect(cues[2]!.end).toBe(4*3600000);
});
/** Fake translator output: Arabic script, so results pass the public catalog's language check. */
const ARABIC_LETTERS = 'ابتثجحخدذرزسشصضطظعغفقكلمنهو';
const translated = (text: string) => 'مترجم ' + text.replace(/[A-Za-z]/g, ch => ARABIC_LETTERS[(ch.toLowerCase().charCodeAt(0) - 97) % ARABIC_LETTERS.length]!);
function reply(init: RequestInit | undefined): Response {
  const body = JSON.parse(String(init?.body));
  const cues = JSON.parse(body.contents[0].parts[0].text).cues;
  return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ translations: cues.map((cue: { id: number; text: string }) => ({ id: cue.id, text: translated(cue.text) })) }) }] } }] });
}
async function fixture(dailyLimit = 20) {
  const dir = await mkdtemp(join(tmpdir(), 'subsyncer-ai-http-')); dirs.push(dir);
  const current = new Map<string, Config>([[owner, config()], [other, config()]]);
  const aiFetch = vi.fn<typeof fetch>(async (_url, init) => reply(init));
  const download = vi.fn(async (_token: string): Promise<string | null> => subtitle);
  const provider = new ProviderHub(vi.fn<typeof fetch>());
  provider.download = download;
  const sourceFetch = vi.fn<typeof fetch>(async () => new Response(subtitle));
  const service = new AITranslationService({ cacheDir: dir, fetch: aiFetch, sleep: async () => {} });
  const handler = new AISubtitleHTTP(config(), provider, { service, fetch: sourceFetch, resolve: token => current.get(token) ?? null, dailyLimit });
  return { handler, current, aiFetch, sourceFetch, download, service };
}
async function call(handler: AISubtitleHTTP, path: string, method = 'GET', body?: unknown, extraHeaders: Record<string, string> = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
  req.method = method; req.headers = { host: 'subs.example', ...extraHeaders };
  let status = 0, text = '';
  const headers: Record<string, string> = {};
  const res = {
    setHeader: (name: string, value: string) => { headers[name.toLowerCase()] = value; },
    writeHead: (code: number, values: Record<string, string>) => { status = code; for (const [name, value] of Object.entries(values)) headers[name.toLowerCase()] = value; },
    end: (value?: string) => { text = value ?? ''; },
  } as unknown as ServerResponse;
  const handled = await handler.handle(req, res, new URL(path, 'https://subs.example'));
  return { handled, status, text, headers, json: () => JSON.parse(text) as any };
}
function offer(handler: AISubtitleHTTP, c = config(), id = 'source-one', url = 'https://subs.example/file/' + 'c'.repeat(32) + '.srt') {
  const raw: RawSubtitle = { id, url, lang: 'eng', releaseName: 'Example.WEB-DL-A', upstream: 'subdl' };
  const result = handler.offer(owner, c, [{ id, url }], [raw], { id: 'tt123:1:2', type: 'series' });
  return { row: result[0]!, raw, path: new URL(result[0]!.url).pathname };
}
async function completed(handler: AISubtitleHTTP, path: string) {
  let response = await call(handler, path);
  await vi.waitFor(async () => { response = await call(handler, path); expect(response.json().status).toBe('completed'); });
  return response;
}

describe('AI subtitle HTTP integration', () => {
  it('offers external subtitles lazily for a connected video without extracting embedded text', async () => {
    const {handler,current,service,download,sourceFetch,aiFetch}=await fixture();
    const c={...config(),torboxApiKey:'private-video-key',ai:{...config().ai!,sourceLanguage:'auto'}};
    current.set(owner,c);
    const extraction=vi.spyOn(handler as any,'loadEmbedded').mockResolvedValue({subtitle,language:'ko',videoHash:'0123456789abcdef'});
    const fallback=vi.fn(async()=>subtitle);handler.setQueueResolver(fallback);
    handler.setSourceTimingService({prepare:vi.fn(async()=>({extras:{},reference:null,status:'unavailable' as const}))});
    const translate=vi.spyOn(service,'translate');
    const hint={filename:'Example.S01E02.mkv'},media={id:'tt123:1:2',type:'series',originalLanguage:'ko'};
    const rows=handler.offerExternalPreferred(owner,c,hint,media),path=new URL(rows[0]!.url).pathname;
    expect(handler.offerExternalPreferred(owner,c,hint,media)[0]!.url).toBe(rows[0]!.url);
    await call(handler,path,'HEAD');await call(handler,path.replace('.srt','.json'));
    expect(extraction).not.toHaveBeenCalled();expect(fallback).not.toHaveBeenCalled();expect(aiFetch).not.toHaveBeenCalled();
    await call(handler,path);await completed(handler,path.replace('.srt','.json'));
    expect(extraction).not.toHaveBeenCalled();
    expect(translate.mock.calls[0]![0].config.sourceLanguage).toBe('auto');
    expect(fallback).toHaveBeenCalledOnce();expect(download).not.toHaveBeenCalled();expect(sourceFetch).not.toHaveBeenCalled();
    expect(handler.offerExternalPreferred(owner,config(),hint,media)).toEqual([]);
  });

  it('gives the played video (hash included) to the voice and oracle readers for a preferred-source job',async()=>{
    // 2026-12-14: preferred jobs keep the video as embeddedTarget; voice pitch read only externalTarget and never ran.
    const {handler,current}=await fixture();
    const c={...config(),torboxApiKey:'private-video-key',ai:{...config().ai!,sourceLanguage:'auto'}};current.set(owner,c);
    handler.setQueueResolver(vi.fn(async()=>subtitle));
    handler.setSourceTimingService({prepare:vi.fn(async()=>({extras:{},reference:null,status:'unavailable' as const}))});
    const voice=vi.fn(async()=>null),oracle=vi.fn(async()=>undefined);handler.setVoiceResolver(voice);handler.setOracleResolver(oracle);
    const hint={filename:'Example.S01E03.mkv',videoSize:5_000_000,videoHash:'0123456789abcdef'},media={id:'tt123:1:3',type:'series'};
    const path=new URL(handler.offerExternalPreferred(owner,c,hint,media)[0]!.url).pathname;
    await call(handler,path);await completed(handler,path.replace('.srt','.json'));
    expect(voice).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({mediaId:'tt123:1:3',extras:expect.objectContaining({videoHash:'0123456789abcdef'})}));
    expect(oracle).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({extras:expect.objectContaining({filename:'Example.S01E03.mkv'})}));
  });

  it('uses the external English/original/broad resolver without attempting embedded extraction',async()=>{
    const {handler,current,service}=await fixture();
    const c={...config(),streamAddons:['https://video.example/manifest.json']};current.set(owner,c);
    vi.spyOn(handler as any,'loadEmbedded').mockRejectedValue(Error('No text tracks'));
    const fallback=vi.fn(async()=>subtitle);handler.setQueueResolver(fallback);
    handler.setSourceTimingService({prepare:vi.fn(async()=>({extras:{},reference:null,status:'unavailable' as const}))});
    const translate=vi.spyOn(service,'translate');
    const row=handler.offerExternalPreferred(owner,c,{filename:'Example.mkv'},{id:'tt123',type:'movie',title:'Example',originalLanguage:'ru'})[0]!;
    expect(fallback).not.toHaveBeenCalled();
    await call(handler,new URL(row.url).pathname);await completed(handler,new URL(row.url).pathname.replace('.srt','.json'));
    expect(fallback).toHaveBeenCalledTimes(1);expect(fallback).toHaveBeenCalledWith(c,{mediaId:'tt123',type:'movie',extras:{filename:'Example.mkv'}});
    expect(translate.mock.calls[0]![0].config.sourceLanguage).toBe('auto');
    expect(translate.mock.calls[0]![0].metadata?.release).toBe('Example.mkv');
  });

  it('tries a job without a source again when a source was down, and gives up after two more tries',async()=>{
    // 2026-12-21: 54 jobs in two days ended here for good, some only because TorBox answered 500 or a source timed out.
    for(const busy of [false,true]){
      const {handler,current}=await fixture();
      const conf={...config(),torboxApiKey:'private-video-key'};current.set(owner,conf);
      vi.spyOn(handler as any,'loadEmbedded').mockRejectedValue(Error('No text tracks'));
      const search=vi.fn(async()=>{const none=Error(NO_SOURCE_MESSAGE);throw busy?markSourceBusy(none):none;});handler.setQueueResolver(search);
      handler.setSourceTimingService({prepare:vi.fn(async()=>({extras:{},reference:null,status:'unavailable' as const}))});
      const offer=()=>handler.offerExternalPreferred(owner,conf,{filename:'Example.mkv'},{id:'tt123',type:'movie',title:'Example',originalLanguage:'ko'});
      const path=new URL(offer()[0]!.url).pathname;await call(handler,path);
      await vi.waitFor(async()=>expect((await call(handler,path.replace('.srt','.json'))).json().status).toBe('failed'));
      expect(offer()).toHaveLength(busy?1:0);
      if(!busy)continue;
      const job=[...(handler as any).jobs.values()].find((j:any)=>j.status==='failed');
      for(let i=0;i<2;i++){expect(job.retryAt).toBeGreaterThan(Date.now());job.retryAt=0;await (handler as any).run(job).catch(()=>{});}
      expect(search).toHaveBeenCalledTimes(3);expect(offer()).toEqual([]);
    }
  });

  it('uses embedded text only when no external subtitle loads, even when the external timing does not fit',async()=>{
    const ts=(t:number)=>new Date(t*1000).toISOString().slice(11,23).replace('.',',');
    let at=60;const starts=Array.from({length:120},(_,i)=>at+=2.5+((i*7919)%113)/9);
    const long=starts.map((t,i)=>(i+1)+'\n'+ts(t)+' --> '+ts(t+1.8)+'\nLine '+(i+1)+'\n').join('\n');
    const reference=(timeline:number[])=>({timeline,cues:timeline.map(t=>({start:t,end:t+1.8})),source:'embedded' as const,method:'mkv-index' as const,bytesRead:1});
    const scattered=Array.from({length:120},(_,i)=>45+((i*i*37)%2400)+i*0.31).sort((x,y)=>x-y);
    const cases=[
      {name:'fits',external:true,ref:reference(starts),embeddedOk:true,expect:{embedded:0,source:'external'}},
      {name:'does not fit',external:true,ref:reference(scattered),embeddedOk:true,expect:{embedded:0,source:'external'}},
      {name:'no external subtitle, no embedded text',external:false,ref:null,embeddedOk:false,expect:{embedded:1,source:'none'}},
      {name:'no embedded timing at all',external:true,ref:null,embeddedOk:true,expect:{embedded:0,source:'external'}},
      {name:'no external subtitle',external:false,ref:null,embeddedOk:true,expect:{embedded:1,source:'embedded'}},
    ];
    for(const c of cases){
      const {handler,current,service}=await fixture();
      const conf={...config(),torboxApiKey:'private-video-key'};current.set(owner,conf);
      const extraction=c.embeddedOk?vi.spyOn(handler as any,'loadEmbedded').mockResolvedValue({subtitle:long.replace(/Line/g,'Native'),language:'ko',videoHash:'0123456789abcdef'}):vi.spyOn(handler as any,'loadEmbedded').mockRejectedValue(Error('No text tracks'));
      handler.setQueueResolver(vi.fn(async()=>{if(!c.external)throw Error('No usable source subtitle found');return long;}));
      handler.setSourceTimingService({prepare:vi.fn(async()=>({extras:{},reference:c.ref,status:c.ref?'ready' as const:'unavailable' as const}))});
      const translate=vi.spyOn(service,'translate');
      const row=handler.offerExternalPreferred(owner,conf,{filename:'Example.mkv'},{id:'tt123',type:'movie',title:'Example',originalLanguage:'ko'})[0]!;
      const path=new URL(row.url).pathname;await call(handler,path);
      if(c.expect.source==='none'){
        await vi.waitFor(async()=>expect((await call(handler,path.replace('.srt','.json'))).json().status).toBe('failed'));
        expect((await call(handler,path.replace('.srt','.json'))).json().err,c.name).toMatch(/^No usable source subtitle found/);
        expect(extraction,c.name).toHaveBeenCalledTimes(1);expect(translate,c.name).not.toHaveBeenCalled();continue;
      }
      await completed(handler,path.replace('.srt','.json'));
      expect(extraction,c.name).toHaveBeenCalledTimes(c.expect.embedded);
      const text=translate.mock.calls[0]![0].subtitle;
      expect(text.includes('Native'),c.name).toBe(c.expect.source==='embedded');
      expect(translate.mock.calls[0]![0].config.sourceLanguage,c.name).toBe(c.expect.source==='embedded'?'ko':'auto');
    }
  });

  it('serves previously extracted embedded text for the exact file without any video request',async()=>{
    const {handler}=await fixture();
    // Updated on purpose (audit 2026-11-27): the shared entry (confirmed by two installs) is keyed by media id too.
    const media={id:'tt123',originalLanguage:'ko'};
    const key=(handler as any).embeddedTextKey('hash','0123456789abcdef',media);
    (handler as any).embeddedText.set(key,{subtitle,language:'ko'});
    const files=vi.fn();
    const result=await (handler as any).loadEmbedded(owner,{...config(),torboxApiKey:'private-video-key'},{videoHash:'0123456789ABCDEF',filename:'Example.mkv'},{id:'tt123',type:'movie',originalLanguage:'ko'});
    expect(result).toMatchObject({subtitle,language:'ko',videoHash:'0123456789abcdef',trusted:true});expect(files).not.toHaveBeenCalled();
    // The same hash for another title is not that entry.
    await expect((handler as any).loadEmbedded(owner,config(),{videoHash:'0123456789abcdef'},{id:'tt999',type:'movie',originalLanguage:'ko'})).rejects.toThrow();
    // Text extracted by one owner is visible to that owner only, and never shared.
    (handler as any).embeddedText.set((handler as any).embeddedTextKey('hash','fedcba9876543210',media,other),{subtitle,language:'ko'});
    expect(await (handler as any).loadEmbedded(other,config(),{videoHash:'fedcba9876543210'},{id:'tt123',type:'movie',originalLanguage:'ko'})).toMatchObject({trusted:false});
    await expect((handler as any).loadEmbedded(owner,config(),{videoHash:'fedcba9876543210'},{id:'tt123',type:'movie',originalLanguage:'ko'})).rejects.toThrow();
  });

  it('offers lazy Stremio rows and HEAD/status polling never invokes a source or AI provider', async () => {
    const { handler, aiFetch, download } = await fixture();
    const { row, path } = offer(handler);
    expect(row.lang).toBe('ara');
    expect(row.id).toContain(row.label);
    expect(row.url).not.toContain(config().ai!.apiKey);
    expect((await call(handler, path, 'HEAD')).status).toBe(200);
    const head=await call(handler,path,'HEAD');expect(head.text).toBe('');expect(head.headers['content-type']).toContain('application/x-subrip');
    expect((await call(handler, path.replace('.srt', '.json'))).json()).toMatchObject({ status: 'pending' });
    expect(download).not.toHaveBeenCalled(); expect(aiFetch).not.toHaveBeenCalled();
  });

  it.each(['gemini', 'openrouter'] as const)('shows localized %s offers in ID-only pickers without starting translation', async provider => {
    const { handler, aiFetch, download } = await fixture();
    for (const resultLocale of ['ar', 'en'] as const) {
      const c = { ...config(), resultLocale, ai: { ...config().ai!, provider } };
      const { row } = offer(handler, c);
      const name = resultLocale === 'ar' ? 'ترجمة آلية' : (provider === 'gemini' ? 'Gemini' : 'OpenRouter');
      expect(row.id).toContain(name);
      expect(row.id).toContain(resultLocale === 'ar' ? 'ترجمة آلية' : 'AI');
      expect(row.lang).toBe('ara');
    }
    expect(download).not.toHaveBeenCalled(); expect(aiFetch).not.toHaveBeenCalled();
  });

  it('deduplicates concurrent lazy GET requests and returns a downloadable validated SRT', async () => {
    const { handler, aiFetch, download } = await fixture();
    const { path } = offer(handler);
    const result = await Promise.all([call(handler, path), call(handler, path)]);
    expect(result.map(response => response.status)).toEqual([200, 200]);
    expect(result[0]?.text).toBe(result[1]?.text);
    expect(aiFetch).toHaveBeenCalledTimes(1); expect(download).toHaveBeenCalledTimes(1);
    const status = (await call(handler, path.replace('.srt', '.json'))).json();
    expect(status.status).toBe('completed');
    const file = await call(handler, status.downloadUrl);
    expect(file.text).toContain('00:00:01,000 --> 00:00:02,000');
    expect(file.headers['content-type']).toContain('application/x-subrip');
    expect(file.headers['content-disposition']).toMatch(/^attachment;/);
    expect(file.headers['x-content-type-options']).toBe('nosniff');
  });

  it('accepts upload POST, reports status without secrets and lists private files only for their installation', async () => {
    const { handler, aiFetch } = await fixture();
    const upload = await call(handler, `/u/${owner}/api/ai/translate`, 'POST', { subtitle, title: 'Uploaded Example' });
    expect(upload.status).toBe(202);
    const done = await completed(handler, upload.json().statusUrl);
    expect(done.text).not.toContain(config().ai!.apiKey);
    expect((await call(handler, '/api/subtitles/latest')).json().items).toEqual([]);
    const mine = await call(handler, `/u/${owner}/api/subtitles/latest`);
    expect(mine.json().items).toHaveLength(1);
    expect(mine.json().items[0].title).toBe('Uploaded Example');
    expect(mine.text).not.toContain(config().ai!.apiKey);
    expect(mine.text).not.toContain('scopeHash');
    expect((await call(handler, `/u/${other}/api/subtitles/latest`)).json().items).toEqual([]);
    expect((await call(handler, done.json().downloadUrl)).status).toBe(200);
    expect(aiFetch).toHaveBeenCalledTimes(1);
  });

  it('keeps uploads private and publishes provider-sourced translations with their sharing metadata', async () => {
    const { handler, current } = await fixture();
    const c = current.get(owner)!; c.ai!.sharePublic = true;
    const upload = await call(handler, `/u/${owner}/api/ai/translate`, 'POST', { subtitle, title: 'Public Example' });
    await completed(handler, upload.json().statusUrl);
    expect((await call(handler, '/api/subtitles/latest')).json().items).toEqual([]);
    expect((await call(handler, `/u/${owner}/api/subtitles/latest`)).json().items).toHaveLength(1);
    // A server-fetched provider ticket is eligible for the shared catalog.
    expect((await call(handler, offer(handler, c).path)).status).toBe(200);
    const listing = (await call(handler, '/api/subtitles/latest')).json();
    expect(listing.items).toHaveLength(1);
    expect(listing.items[0]).toMatchObject({ provider: 'gemini', model: 'gemini-test', targetLanguage: 'ar' });
    expect((await call(handler, listing.items[0].downloadUrl)).status).toBe(200);
  }, 15000);

  it('charges only uncached translations and still serves a durable hit after the daily limit', async () => {
    const { handler, aiFetch, current } = await fixture(1);
    const first = offer(handler).path;
    expect((await call(handler, first)).status).toBe(200);
    // A new URL receives a distinct HTTP ticket but is the same content/release cache identity.
    const same = offer(handler, current.get(owner)!, 'source-one', 'https://subs.example/file/' + 'd'.repeat(32) + '.srt').path;
    expect(same).not.toBe(first);
    expect((await call(handler, same)).status).toBe(200);
    expect(aiFetch).toHaveBeenCalledTimes(1);
    const changed = offer(handler, current.get(owner)!, 'different-source').path;
    const denied = await call(handler, changed);
    expect(denied.status).toBe(502);
    expect(denied.text).toContain('Daily AI translation limit');
    expect(aiFetch).toHaveBeenCalledTimes(1);
  });

  it('checks revocation before a source download and again immediately before spending provider quota', async () => {
    const { handler, current, aiFetch, download } = await fixture();
    const path = offer(handler).path;
    current.delete(owner);
    expect((await call(handler, path)).status).toBe(404);
    expect(download).not.toHaveBeenCalled(); expect(aiFetch).not.toHaveBeenCalled();
    current.set(owner, config());
    const second = offer(handler, current.get(owner)!, 'second-source').path;
    download.mockImplementation(async () => { current.delete(owner); return subtitle; });
    const response = await call(handler, second);
    expect(response.status).toBe(502);
    expect(aiFetch).not.toHaveBeenCalled();
  });

  it('rejects cross-origin upload, invalid subtitle files, disabled AI, unknown capabilities and unexpected methods', async () => {
    const { handler, current, aiFetch } = await fixture();
    expect((await call(handler, `/u/${owner}/api/ai/translate`, 'POST', { subtitle }, { origin: 'https://attacker.example' })).status).toBe(403);
    expect((await call(handler, `/u/${owner}/api/ai/translate`, 'GET')).status).toBe(405);
    expect((await call(handler, '/ai/download/' + 'x'.repeat(32) + '.srt')).status).toBe(404);
    expect((await call(handler, '/unrelated')).handled).toBe(false);
    const uploaded = await call(handler, `/u/${owner}/api/ai/translate`, 'POST', { subtitle: '[Script Info]\nDialogue: invalid' });
    expect(uploaded.status).toBe(400);
    expect(aiFetch).not.toHaveBeenCalled();
    current.set(owner, { ...config(), ai: undefined });
    expect((await call(handler, `/u/${owner}/api/ai/translate`, 'POST', { subtitle })).status).toBe(400);
  });
});

it('serves compact Browse and replaces Translate with FAQ and makes latest API Arabic-only with movie/series filters', async () => {
  const {handler}=await fixture();
  const browse=await call(handler,'/latest');expect(browse.status).toBe(200);expect(browse.headers['content-type']).toContain('text/html');
  expect(browse.text).toContain('trending-movie-list');expect(browse.text).not.toContain('library-language');expect(browse.text).not.toContain('upload-form');
  expect((await call(handler,`/u/${owner}/translate`)).text).toContain('Questions, answered.');
  expect((await call(handler,'/translate')).text).toContain('Questions, answered.');
  const page=await call(handler,'/api/subtitles/latest?language=en&type=movie');expect(page.headers['content-type']).toContain('application/json');expect(page.json().items).toEqual([]);
});

it('cleans styled Arabic intro and English support outro before sending an uploaded file to AI', async () => {
  const {handler,aiFetch}=await fixture();
  const sample=String.raw`1
00:00:00,001 --> 00:00:50,001
{\3c&H00C5D2&\fnArabic Typesetting\b1\4c&H000170&\c&H000000&\fs28}ترجمة وتعديل
{\3c&HAA9600&\4c&H00003E&\c&H000000&}|| د.علي طلال & فؤاد الخفاجي ||

2
00:02:00,001 --> 00:02:03,001
Hello there

3
00:20:00,000 --> 00:20:03,000
Please support this subtitle
`;
  const response=await call(handler,`/u/${owner}/api/ai/translate`,'POST',{subtitle:sample,title:'Cleanup Test'});
  const done=await completed(handler,response.json().statusUrl);
  const file=await call(handler,done.json().downloadUrl);
  expect(file.text).toContain('00:02:00,001 --> 00:02:03,001');
  expect(file.text).toContain(translated('Hello there'));
  expect(file.text).not.toContain('طلال');expect(file.text).not.toContain('support');
  const body=String(aiFetch.mock.calls[0]?.[1]?.body);expect(body).not.toContain('طلال');expect(body).not.toContain('support this subtitle');
});

it('preserves disabled intro/outro cleanup on both playback and durable AI download links', async () => {
  const {handler,current}=await fixture();current.get(owner)!.removeCredits=false;
  const source='1\n00:00:00,001 --> 00:00:02,001\nSubtitles by Someone\n\n2\n00:02:00,000 --> 00:02:02,000\nHello\n';
  const response=await call(handler,`/u/${owner}/api/ai/translate`,'POST',{subtitle:source,title:'Keep Credits'});
  const done=await completed(handler,response.json().statusUrl);
  const file=await call(handler,done.json().downloadUrl);
  expect(file.text).toContain(translated('Subtitles by Someone'));expect(file.text.match(/-->/g)).toHaveLength(2);
});

it('associates media-page uploads with the exact episode so they enter subtitle discovery',async()=>{
 const {handler,service}=await fixture();
 const upload=await call(handler,`/u/${owner}/api/ai/translate`,'POST',{subtitle,title:'dialogue.srt',mediaId:'tt123:2:3',type:'series'});
 const ready=await completed(handler,upload.json().statusUrl);
 const id=/\/([\w-]{32})\.srt$/.exec(ready.json().downloadUrl)![1]!;
 expect((await service.lookup(id))?.metadata).toMatchObject({mediaId:'tt123:2:3',mediaType:'series',season:2,episode:3});
});

it('keeps an Arabic dialect translation private even when sharing is on, and Fusha still shares',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'subsyncer-dialect-'));dirs.push(dir);let now=1000;
 const service=new AITranslationService({cacheDir:dir,now:()=>++now,fetch:async(_url,init)=>reply(init)});
 const saudi=await service.translate({subtitle,config:{...config().ai!,dialect:'sa'},scope:'dialect-test',sharePublic:true,metadata:{mediaId:'tt900',mediaType:'movie',title:'Dialect'}});
 expect(saudi.public).toBe(false);
 const fusha=await service.translate({subtitle,config:config().ai!,scope:'dialect-test',sharePublic:true,metadata:{mediaId:'tt900',mediaType:'movie',title:'Dialect'}});
 expect(fusha.cacheHit).toBe(false);expect(fusha.id).not.toBe(saudi.id);
});

it('serves a dialect translation from memory only: nothing saved, Fusha saved and shared',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'subsyncer-dialect-mem-'));dirs.push(dir);let now=1000,calls=0;
 const make=()=>new AITranslationService({cacheDir:dir,now:()=>++now,fetch:async(_url,init)=>{calls++;return reply(init);}});
 const service=make(),meta={mediaId:'tt901',mediaType:'movie' as const,title:'Dialect'};
 const saudi=await service.translate({subtitle,config:{...config().ai!,dialect:'sa'},scope:'dialect-mem',sharePublic:true,metadata:meta});
 // Served: the download link and the install's own list find it, and asking again does not translate again.
 expect((await service.lookup(saudi.id))?.srt).toBe(saudi.srt);
 expect((await service.ownForMedia('dialect-mem','tt901','movie')).map(a=>a.id)).toContain(saudi.id);
 const before=calls;expect((await service.translate({subtitle,config:{...config().ai!,dialect:'sa'},scope:'dialect-mem',sharePublic:true,metadata:meta})).id).toBe(saudi.id);expect(calls).toBe(before);
 // Other installs never see it.
 expect(await service.ownForMedia('someone-else','tt901','movie')).toEqual([]);
 // Not saved: a restarted server (same cache folder) no longer has it.
 const restarted=make();
 expect(await restarted.lookup(saudi.id)).toBeNull();
 expect(await restarted.ownForMedia('dialect-mem','tt901','movie')).toEqual([]);
 // Fusha is saved and shared as before.
 const fusha=await restarted.translate({subtitle,config:config().ai!,scope:'dialect-mem',sharePublic:true,metadata:meta});
 expect(fusha.public).toBe(true);
 expect((await make().lookup(fusha.id))?.public).toBe(true);
});

it('returns the newest six distinct translated titles per section and still resolves title pages afterwards',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'subsyncer-latest-six-'));dirs.push(dir);let now=1000;
 const service=new AITranslationService({cacheDir:dir,now:()=>++now,fetch:async(_url,init)=>reply(init)});
 for(const type of ['movie','series'] as const)for(let i=0;i<8;i++){
  await service.translate({subtitle,config:config().ai!,scope:'catalog-test',sharePublic:true,metadata:{mediaId:'tt'+(type==='movie'?200+i:100+i),mediaType:type,title:'Title '+i}});
 }
 const metadata=new LibraryMetadata({apiKey:'server-key',fetch:async url=>{
  const path=new URL(String(url)).pathname;
  if(path.includes('/find/')){const id=Number(/tt(\d+)/.exec(path)![1]);return Response.json({movie_results:[{id}],tv_results:[{id}]});}
  const id=Number(path.split('/').pop());return Response.json({id,title:'Title '+id,name:'Title '+id,external_ids:{imdb_id:'tt'+id}});
 }});
 const handler=new AISubtitleHTTP(config(),new ProviderHub(),{service,metadata,resolve:()=>null});
 const pages=await Promise.all(['movie','series'].map(type=>call(handler,'/api/subtitles/latest?grouped=1&type='+type)));
 expect(pages.map(page=>page.status)).toEqual([200,200]);
 expect(pages[0]!.json().items.map((item:{mediaId:string})=>item.mediaId)).toEqual(['tt207','tt206','tt205','tt204','tt203','tt202']);
 expect(pages[1]!.json().items.map((item:{mediaId:string})=>item.mediaId)).toEqual(['tt107','tt106','tt105','tt104','tt103','tt102']);
 const detail=await call(handler,'/api/subtitles/media?type=movie&id=tmdb:999');expect(detail.status).toBe(200);expect(detail.json().tmdbId).toBe(999);
});


it('renders activity titles in the viewer locale regardless of the uploaded title language',async()=>{
 const {handler}=await fixture();
 const lookup=vi.spyOn(LibraryMetadata.prototype,'resolve').mockImplementation(async(_media,locale)=>({id:'tt123',type:'series',title:locale==='ar'?'أرض العصابات':'MobLand'}));
 try{
  const started=await call(handler,`/u/${owner}/api/ai/translate`,'POST',{subtitle,title:'أرض العصابات',mediaId:'tt123:1:1',type:'series'});
  await completed(handler,started.json().statusUrl);
  expect((await call(handler,`/u/${owner}/api/ai/activity?locale=en`)).json().items[0]).toMatchObject({title:'MobLand',mediaId:'tt123:1:1',status:'completed'});
  expect((await call(handler,`/u/${owner}/api/ai/activity?locale=ar`)).json().items[0].title).toBe('أرض العصابات');
  expect(handler.activity(owner)[0]?.title).toBe('أرض العصابات');
  expect((await call(handler,`/u/${other}/api/ai/activity?locale=en`)).json().items).toEqual([]);
 }finally{lookup.mockRestore();}
});

it('aligns an external AI offer to embedded timing before translating and preserves the correction',async()=>{
 const f=await fixture();let time=10,seed=314159;
 const times=Array.from({length:90},()=>{seed=(seed*16807)%2147483647;return time+=2+(seed%500)/100;});
 const clock=(t:number)=>{const ms=Math.round(t*1000);return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');};
 const body=times.map((t,i)=>`${i+1}\n${clock(t-2.5)} --> ${clock(t-1.5)}\nDialogue number ${i}`).join('\n\n');
 f.download.mockResolvedValue(body);
 const prepare=vi.fn(async()=>({extras:{videoHash:'0123456789abcdef'},reference:{timeline:times,source:'embedded' as const,method:'mkv-index' as const,bytesRead:300000},status:'ready' as const}));
 f.handler.setSourceTimingService({prepare});
 const cfg=f.current.get(owner)!;cfg.verify=true;cfg.autoShift=true;
 const url='https://subs.example/file/'+ 's'.repeat(32)+'.srt';
 const rows=f.handler.offer(owner,cfg,[{id:'source',url}],[{id:'source',url,lang:'en'}],{id:'tt123:1:4',type:'series'},{videoHash:'0123456789abcdef'});
 const result=await call(f.handler,new URL(rows[0]!.url).pathname);
 expect(result.status).toBe(200);expect(prepare).toHaveBeenCalledOnce();
 const otherVideo=f.handler.offer(owner,cfg,[{id:'source',url}],[{id:'source',url,lang:'en'}],{id:'tt123:1:4',type:'series'},{videoHash:'fedcba9876543210'});
 expect(otherVideo[0]!.url).not.toBe(rows[0]!.url);
 parseTimeline(result.text).forEach((t,i)=>expect(t).toBeCloseTo(times[i]!,3));
 expect(f.handler.activity(owner)[0]?.sourceTiming).toMatchObject({status:'corrected',offset:2.5,rate:1});
});

it('never translates an external source from a different cut and explains it in the player',async()=>{
 const f=await fixture();let time=10,seed=314159;
 const times=Array.from({length:200},()=>{seed=(seed*16807)%2147483647;return time+=2+(seed%500)/100;});
 const clock=(t:number)=>{const ms=Math.round(t*1000);return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');};
 // Same lines, but the second half drifts away (40 s, then half a second more every line): another cut (or film) than
 // the video, which neither one shift nor ad-break steps fit. (A clean 40 s step is retimed: test/far-step-retime.test.ts.)
 const moved=(i:number)=>i<100?0:40+(i-100)*.5;
 f.download.mockResolvedValue(times.map((t,i)=>`${i+1}\n${clock(t+moved(i))} --> ${clock(t+moved(i)+1)}\nDialogue number ${i}`).join('\n\n'));
 const prepare=vi.fn(async()=>({extras:{videoHash:'0123456789abcdef'},reference:{timeline:times,source:'embedded' as const,method:'mkv-index' as const,bytesRead:300000},status:'ready' as const}));
 f.handler.setSourceTimingService({prepare});
 const cfg=f.current.get(owner)!;cfg.verify=true;cfg.autoShift=true;
 const url='https://subs.example/file/'+'m'.repeat(32)+'.srt';
 const rows=f.handler.offer(owner,cfg,[{id:'source',url}],[{id:'source',url,lang:'en'}],{id:'tt123',type:'movie'},{videoHash:'0123456789abcdef'});
 const first=await call(f.handler,new URL(rows[0]!.url).pathname);
 expect(first.status).toBe(200);expect(first.text).toContain('No subtitle matches this video');
 expect(f.aiFetch).not.toHaveBeenCalled();
 const again=await call(f.handler,new URL(rows[0]!.url).pathname);
 expect(again.status).toBe(200);expect(again.text).toContain('No subtitle matches this video');expect(f.aiFetch).not.toHaveBeenCalled();
 expect(f.handler.activity(owner)[0]).toMatchObject({status:'failed',sourceTiming:{status:'mismatch'}});
});

it('refuses a movie whose video file is named with another year',async()=>{
 const f=await fixture();f.download.mockResolvedValue('1\n00:00:01,000 --> 00:00:02,000\nHello\n');
 const lookup=vi.spyOn(LibraryMetadata.prototype,'resolve').mockResolvedValue({id:'tt31450459',type:'movie',title:'Digger',year:'2026'});
 try{
  const cfg=f.current.get(owner)!;const url='https://subs.example/file/'+'y'.repeat(32)+'.srt';
  const rows=f.handler.offer(owner,cfg,[{id:'source',url}],[{id:'source',url,lang:'en'}],{id:'tt31450459',type:'movie'},{filename:'Digger.2020.1080p.WEB-DL.mkv'});
  const result=await call(f.handler,new URL(rows[0]!.url).pathname);
  expect(result.status).toBe(200);expect(result.text).toContain('different film (2020)');expect(f.aiFetch).not.toHaveBeenCalled();
 }finally{lookup.mockRestore();}
});

it('backs off a failed translation instead of re-running it on every player request',async()=>{
 const {handler,aiFetch}=await fixture();
 aiFetch.mockImplementation(async()=>new Response('{"error":{"message":"bad key"}}',{status:400}));
 const {path}=offer(handler);
 expect((await call(handler,path)).status).toBe(502);
 const calls=aiFetch.mock.calls.length;
 const again=await call(handler,path);
 expect(again.status).toBe(429);
 expect(Number(again.headers['retry-after'])).toBeGreaterThan(0);
 expect(aiFetch.mock.calls.length).toBe(calls);
});

it('pages through shared AI and cached Wyzie rows without skipping or repeating any',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'subsyncer-latest-pages-'));dirs.push(dir);let now=1000;
 const service=new AITranslationService({cacheDir:dir,now:()=>now+=10,fetch:async(_url,init)=>reply(init)});
 for(let i=0;i<30;i++)await service.translate({subtitle,config:config().ai!,scope:'pager-'+i,sharePublic:true,metadata:{mediaId:'tt'+(500+i),mediaType:'movie',title:'Title '+i}});
 const wyzie=Array.from({length:7},(_,i)=>({id:'w'.repeat(63)+i,mediaId:'tt'+(900+i),mediaType:'movie' as const,createdAt:1005+i*40}));
 const wyzieFallback={latest:async()=>wyzie} as unknown as import('../src/wyzie-fallback.js').WyzieFallback;
 const handler=new AISubtitleHTTP(config(),new ProviderHub(),{service,resolve:token=>token===owner?config():null,wyzieFallback,metadata:{resolve:async()=>null} as any});
 const seen:string[]=[];let cursor:string|undefined;let pages=0;
 do{const page=(await call(handler,'/api/subtitles/latest'+(cursor?'?cursor='+encodeURIComponent(cursor):''))).json();seen.push(...page.items.map((item:{id:string})=>item.id));cursor=page.nextCursor;pages++;}while(cursor&&pages<10);
 expect(new Set(seen).size).toBe(seen.length);
 expect(seen).toHaveLength(37);
 expect(seen.filter(id=>id.startsWith('wyzieai:'))).toHaveLength(7);
 const mine=(await call(handler,`/u/${owner}/api/subtitles/latest`)).json();
 expect(mine.items.some((item:{id:string})=>item.id.startsWith('wyzieai:'))).toBe(false);
});

it('publishes by the source row provenance even when the pipeline rewrote its URL',async()=>{
 const {handler,service,current}=await fixture();
 const c=current.get(owner)!;c.ai!.sharePublic=true;
 const make=(id:string,origin:'first-party'|'user-addon',media:string)=>{const url='https://subs.example/select/'+id.padEnd(32,'x')+'.srt',raw:RawSubtitle={id,url,lang:'eng',releaseName:'Example.WEB-DL-A',origin};return new URL(handler.offer(owner,c,[{id,url}],[raw],{id:media,type:'movie'})[0]!.url).pathname;};
 vi.spyOn(handler as any,'loadSource').mockResolvedValue(subtitle);
 expect((await call(handler,make('provider','first-party','tt701'))).status).toBe(200);
 expect((await call(handler,make('addon','user-addon','tt702'))).status).toBe(200);
 expect((await service.publicForMedia('tt701','movie'))).toHaveLength(1);
 expect((await service.publicForMedia('tt702','movie'))).toEqual([]);
});

it('tells the viewer in the subtitle when the install\'s key hit its provider\'s limit, and waits for the reset',async()=>{
 const {handler,aiFetch}=await fixture();
 aiFetch.mockImplementation(async()=>new Response('{"error":{"code":429,"message":"Quota exceeded for metric: GenerateRequestsPerDayPerProjectPerModel-FreeTier"}}',{status:429}));
 const {path}=offer(handler);
 const first=await call(handler,path);
 expect(first.status).toBe(200);
 expect(first.text).toMatch(/^1\n00:00:00,000 --> 04:00:00,000\n/);
 expect(first.text).toMatch(/daily limit|حدّه اليومي/);
 const calls=aiFetch.mock.calls.length;
 const again=await call(handler,path);
 expect(again.status).toBe(200);expect(again.text).toBe(first.text);expect(aiFetch.mock.calls.length).toBe(calls);
});
