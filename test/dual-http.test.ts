import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {closeStorageIndexes} from '../src/storage-index.js';
import {createServer,type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../src/server.js';
import {loadConfig} from '../src/config.js';
import {UserConfigStore,validateUserConfig} from '../src/user-config.js';
import {ProviderHub} from '../src/providers.js';
import type {AISubtitleHTTP} from '../src/ai-http.js';
import {buildShiftPath} from '../src/shift/route.js';
import {buildDualPath} from '../src/dual.js';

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
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),'dual-http-'));vi.stubEnv('CONFIG_DIR',join(dir,'configs'));vi.stubEnv('AI_CACHE_DIR',join(dir,'ai'));});
afterEach(async()=>{if(server)await new Promise<void>(resolve=>server!.close(()=>resolve()));server=undefined;closeStorageIndexes();vi.unstubAllEnvs();vi.restoreAllMocks();rmSync(dir,{recursive:true,force:true});});

async function fixture(config:Record<string,unknown>){
 const users=new UserConfigStore(join(dir,'configs')),owner=users.save(validateUserConfig({language:'ar',...config}));
 const providers=new ProviderHub(vi.fn<typeof fetch>());
 vi.spyOn(providers,'search').mockResolvedValue({subtitles:[
  {id:'ar-1',lang:'ar',url:'https://dl.example/ar.srt',releaseName:'Film.2020.1080p',upstream:'subdl'},
  {id:'en-1',lang:'en',url:'https://dl.example/en.srt',releaseName:'Film.2020.1080p',upstream:'subdl'},
 ] as any,errors:[]});
 const ai={setSourceTimingService(){},setQueueResolver(){},setRequestCompletionHandler(){},handle:async()=>false,publicRevision:()=>0,shared:async()=>({subtitles:[],localSubtitles:new Map()}),mediaMetadata:async()=>null,offer:()=>[],offerExternalPreferred:()=>[],builtinRemaining:()=>false} as unknown as AISubtitleHTTP;
 server=createServer(createApp(loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:PUBLIC}),{users,providers,ai}));await new Promise<void>(r=>server!.listen(0,'127.0.0.1',r));
 const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 return {origin,get:()=>fetch(origin+'/u/'+owner+'/subtitles/movie/tt1234567.json').then(r=>r.json()) as Promise<any>};
}

it('offers a dual row first and serves both languages in one file',async()=>{
 const f=await fixture({dualLanguage:'en'});
 const {subtitles}=await f.get();
 expect(subtitles[0].id).toMatch(/^dual:/);
 expect(subtitles[0].label).toContain('↑');
 expect(subtitles[0].lang).toBe(subtitles[1].lang);
 const path=new URL(subtitles[0].url).pathname;
 expect(path).toMatch(/^\/dual\/a\//);
 const res=await fetch(f.origin+path);
 expect(res.status).toBe(200);
 expect(res.headers.get('content-type')).toContain('text/x-ssa');
 const text=await res.text();
 expect(text).toMatch(/,Learning,,0,0,0,,Hello/);
 expect(text).toMatch(/,Main,,0,0,0,,.*مرحبا/);
});

it('uses the SRT layouts when asked',async()=>{
 const f=await fixture({dualLanguage:'en',dualLayout:'stacked'});
 const {subtitles}=await f.get();
 const res=await fetch(f.origin+new URL(subtitles[0].url).pathname);
 expect(res.headers.get('content-type')).toContain('application/x-subrip');
 expect(await res.text()).toContain('Hello\n');
});

it('adds nothing without a dual language',async()=>{
 const f=await fixture({});
 const {subtitles}=await f.get();
 expect(subtitles.some((s:any)=>s.id.startsWith('dual:'))).toBe(false);
});

it('refuses unsigned or foreign dual links',async()=>{
 const f=await fixture({});
 const forged=buildDualPath('https://evil.example/a.srt','https://evil.example/b.srt','a');
 expect((await fetch(f.origin+forged)).status).toBe(502);
 expect((await fetch(f.origin+forged.replace('/dual/a/','/dual/s/'))).status).toBe(404);
});
