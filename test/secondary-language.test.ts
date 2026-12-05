import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {closeStorageIndexes} from '../src/storage-index.js';
import {createServer,type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../src/server.js';
import {loadConfig} from '../src/config.js';
import {UserConfigStore,validateUserConfig,applyUserConfig} from '../src/user-config.js';
import {ProviderHub} from '../src/providers.js';
import type {AISubtitleHTTP} from '../src/ai-http.js';
import {buildShiftPath} from '../src/shift/route.js';

const PUBLIC='https://subs.example';
const bodies:Record<string,string>={
 'https://dl.example/ar.srt':'1\n00:00:01,000 --> 00:00:03,000\nمرحبا\n',
 'https://dl.example/en.srt':'1\n00:00:01,000 --> 00:00:03,000\nHello\n',
};
vi.mock('../src/upstream/fetch.js',()=>({fetchForRequest:vi.fn(async(_bases,_path,_timeout,resolvedPath)=>({subtitles:[],ok:['test'],failed:[],resolvedPath}))}));
vi.mock('../src/shift/route.js',async original=>{
 const actual=await original<typeof import('../src/shift/route.js')>();
 return {...actual,fetchShifted:vi.fn(async(req:{url:string})=>bodies[req.url]??null)};
});
// Every row comes back as a synced link on this server, as the real pipeline returns them.
vi.mock('../src/pipeline.js',async original=>{
 const actual=await original<typeof import('../src/pipeline.js')>();
 return {...actual,runPipeline:vi.fn(async(subs:any[],_extras:unknown,config:any)=>{
  const rows=subs.filter(s=>config.langPref.includes(s.lang)).map(s=>({id:s.id,url:PUBLIC+buildShiftPathFor(s.url),lang:s.lang}));
  return {readyUrls:rows.map(r=>r.url),subtitles:rows,stats:{received:subs.length,verified:rows.length,timingReady:rows.length,returned:rows.length,dropped:0,target:{sdh:false,dub:false,parser:'none',confidence:0}}};
 })};
});
const buildShiftPathFor=(url:string)=>buildShiftPath({url,offset:0,rate:1});

let server:Server|undefined,dir:string;
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),'secondary-http-'));vi.stubEnv('CONFIG_DIR',join(dir,'configs'));vi.stubEnv('AI_CACHE_DIR',join(dir,'ai'));});
afterEach(async()=>{if(server)await new Promise<void>(resolve=>server!.close(()=>resolve()));server=undefined;closeStorageIndexes();vi.unstubAllEnvs();vi.restoreAllMocks();rmSync(dir,{recursive:true,force:true});});

async function fixture(config:Record<string,unknown>){
 const users=new UserConfigStore(join(dir,'configs')),owner=users.save(validateUserConfig({language:'ar',...config}));
 const providers=new ProviderHub(vi.fn<typeof fetch>());
 vi.spyOn(providers,'search').mockResolvedValue({subtitles:[
  {id:'ar-1',lang:'ar',url:'https://dl.example/ar.srt',releaseName:'Film.2020.1080p',upstream:'subdl'},
  {id:'en-1',lang:'en',url:'https://dl.example/en.srt',releaseName:'Film.2020.1080p',upstream:'subdl'},
  {id:'en-2',lang:'en',url:'https://dl.example/en2.srt',releaseName:'Film.2020.720p',upstream:'subdl'},
  {id:'es-1',lang:'es',url:'https://dl.example/es.srt',releaseName:'Film.2020.1080p',upstream:'subdl'},
 ] as any,errors:[]});
 const ai={setSourceTimingService(){},setQueueResolver(){},setRequestCompletionHandler(){},handle:async()=>false,publicRevision:()=>0,shared:async()=>({subtitles:[],localSubtitles:new Map()}),mediaMetadata:async()=>null,offer:()=>[],offerExternalPreferred:()=>[],builtinRemaining:()=>false} as unknown as AISubtitleHTTP;
 server=createServer(createApp(loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:PUBLIC}),{users,providers,ai}));await new Promise<void>(r=>server!.listen(0,'127.0.0.1',r));
 const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 return {origin,get:()=>fetch(origin+'/u/'+owner+'/subtitles/movie/tt1234567.json').then(r=>r.json()) as Promise<any>};
}

it('lists the secondary language after the primary language',async()=>{
 const f=await fixture({secondaryLanguage:'en'});
 const {subtitles}=await f.get();
 const langs=subtitles.map((s:any)=>s.lang);
 expect(langs.filter((l:string)=>/^ar/.test(l)).length).toBe(1);
 expect(langs.filter((l:string)=>/^en/.test(l)).length).toBe(2);
 expect(langs.findIndex((l:string)=>/^en/.test(l))).toBeGreaterThan(langs.findIndex((l:string)=>/^ar/.test(l)));
 expect(langs.some((l:string)=>/^es/.test(l))).toBe(false);
});

it('caps each language at Maximum results on its own',async()=>{
 const f=await fixture({secondaryLanguage:'en',maxResults:2});
 const {subtitles}=await f.get();
 expect(subtitles.filter((s:any)=>/^en/.test(s.lang))).toHaveLength(2);
 expect(subtitles.filter((s:any)=>/^ar/.test(s.lang))).toHaveLength(1);
});

it('lists only the primary language without a secondary language',async()=>{
 const f=await fixture({});
 const {subtitles}=await f.get();
 expect(subtitles.every((s:any)=>/^ar/.test(s.lang))).toBe(true);
});

it('validates the secondary language and keeps it empty by default',()=>{
 expect(validateUserConfig({language:'es'}).secondaryLanguage).toBeUndefined();
 expect(validateUserConfig({language:'es',secondaryLanguage:''}).secondaryLanguage).toBeUndefined();
 expect(validateUserConfig({language:'es',secondaryLanguage:'en'}).secondaryLanguage).toBe('en');
 expect(()=>validateUserConfig({language:'es',secondaryLanguage:'es'})).toThrow(/other than the primary/);
 expect(()=>validateUserConfig({language:'es',secondaryLanguage:'xx-nope'})).toThrow(/secondary language/);
 const base=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:PUBLIC});
 expect(applyUserConfig(base,validateUserConfig({language:'es',secondaryLanguage:'en'})).secondaryLanguage).toBe('en');
 expect(applyUserConfig(base,{...validateUserConfig({language:'es'}),secondaryLanguage:'es'}).secondaryLanguage).toBeUndefined();
});

it('setup page: primary and secondary pickers (secondary empty), formatter guide link',async()=>{
 const {configureAssets}=await import('../src/configure.js');
 const {html,js}=configureAssets({} as any);
 expect(html).toContain('data-i="subtitleLanguage">Primary language</label>');
 expect(html).toMatch(/<select id="secondary-language"[^>]*><option value="" selected data-i="secondaryNone">None<\/option>/);
 expect(html).toContain('href="/formatter"');
 expect(html).not.toContain('aiostreams.org/reference/custom-formatter');
 expect(html).toContain("Don't know how to create your formatter?");
 expect(js).toContain("c.secondaryLanguage=");
 expect(()=>new Function(js)).not.toThrow();
});
