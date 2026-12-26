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
import {WyzieFallback} from '../src/wyzie-fallback.js';
import type {AISubtitleHTTP} from '../src/ai-http.js';
import {MediaIdResolver} from '../src/media-id.js';
import {buildShiftPath} from '../src/shift/route.js';
import {PLAYBACK_RESPONSE_MS,PLAYBACK_SHARED_FALLBACK_RESERVE_MS} from '../src/playback-budget.js';
const state=vi.hoisted(()=>({confirmed:false,normal:true,cachedConfirmed:false,fallbackReady:false}));
vi.mock('../src/upstream/fetch.js',()=>({fetchForRequest:vi.fn(async(_bases,_path,_timeout,resolvedPath)=>({subtitles:[],ok:['test'],failed:[],resolvedPath}))}));
vi.mock('../src/pipeline.js',async original=>{
 const actual=await original<typeof import('../src/pipeline.js')>();
 return {...actual,runPipeline:vi.fn(async(subs:any[])=>({readyUrls:subs.filter(s=>s.upstream==='Wyzie AI'?state.cachedConfirmed:state.fallbackReady&&String(s.upstream).startsWith('wyzie-')&&s.machineTranslated!==true).map(s=>s.url),subtitles:subs.length?subs.map(s=>({id:s.id,url:s.url,lang:'ara'})):state.normal?[{id:'original unconfirmed',url:'https://normal.example/sub.srt',lang:'ara'}]:[],stats:{received:subs.length,verified:1,timingReady:(subs[0]?.upstream==='Wyzie AI'?state.cachedConfirmed:state.confirmed)?1:0,returned:subs.length,dropped:0,target:{sdh:false,dub:false,parser:'none',confidence:0}}}))};
});
let server:Server|undefined,dir:string;
beforeEach(()=>{state.confirmed=false;state.normal=true;state.cachedConfirmed=false;state.fallbackReady=false;dir=mkdtempSync(join(tmpdir(),'wyzie-http-'));vi.stubEnv('CONFIG_DIR',join(dir,'configs'));vi.stubEnv('AI_CACHE_DIR',join(dir,'ai'));});
// Each app opens its SQLite indexes; close them so ~15 apps in one worker stay under low fd limits.
afterEach(async()=>{if(server)await new Promise<void>(resolve=>server!.close(()=>resolve()));server=undefined;closeStorageIndexes();vi.unstubAllEnvs();vi.restoreAllMocks();rmSync(dir,{recursive:true,force:true});});
async function fixture(rows:any[],options:{provider?:'gemini'|'openrouter';maxResults?:4|6|8;aiEnabled?:boolean;builtin?:boolean;hideAi?:boolean}={}){
 if(options.builtin){vi.stubEnv('BUILTIN_OPENROUTER_KEY','sk-or-test');options={...options,aiEnabled:false};}
 const provider=options.provider??'gemini',name=provider==='gemini'?'Gemini':'OpenRouter';
 const users=new UserConfigStore(join(dir,'configs')),owner=users.save(validateUserConfig({hideProviderAi:options.hideAi===true,maxResults:options.maxResults,aiEnabled:options.aiEnabled??true,aiProvider:provider,aiApiKey:'private-ai-key',aiModel:'gemini-test'}));
 const network=vi.fn<typeof fetch>(async url=>String(url).includes('/search?')?Response.json(rows):new Response('1\n00:00:01,000 --> 00:00:03,000\nمرحبا\n'));
 const shared=new WyzieFallback({dir:join(dir,'wyzie'),fetch:network,active:o=>!!users.get(o)});shared.setKey('wyzie-private-test-key-12345');
 const providers=new ProviderHub(vi.fn<typeof fetch>());vi.spyOn(providers,'search').mockResolvedValue({subtitles:[],errors:[]});
 const offer=vi.fn(()=>[{id:name+' offer',url:'https://example/ai',lang:'ara'}]);
 const ai={setSourceTimingService(){},setQueueResolver(){},setRequestCompletionHandler(){},handle:async()=>false,publicRevision:()=>0,shared:async()=>({subtitles:options.hideAi?[{id:'shared-ai:1',url:'https://subs.example/ai/download/x.srt',lang:'ara',origin:'builtin',machineTranslated:true,sharedAi:true}]:[],localSubtitles:new Map()}),mediaMetadata:async()=>null,offer,offerExternalPreferred:offer,builtinRemaining:()=>true} as unknown as AISubtitleHTTP;
 const ids=new MediaIdResolver();const mapping=vi.spyOn(ids,'imdb').mockResolvedValue('tt123456:2:4');
 const base=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'});
 server=createServer(createApp(base,{users,providers,ai,wyzieFallback:shared,mediaIds:ids}));await new Promise<void>(r=>server!.listen(0,'127.0.0.1',r));
 const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 return {origin,owner,network,shared,providers,mapping,offer,users,get:(id='tt123456')=>fetch(origin+'/u/'+owner+'/subtitles/movie/'+id+'.json').then(r=>r.json()) as Promise<any>};
}
const aiRow={id:'ai-ar',language:'ar',source:'ai',ai:true,url:'https://sub.wyzie.io/translate?id=tt123456&target=Arabic&tk=opaque'};
it('exposes lazy Wyzie and Gemini choices when no human subtitle was found',async()=>{
 state.normal=false;const f=await fixture([aiRow],{builtin:true});const payload=await f.get();
 expect(payload.subtitles).toHaveLength(2);expect(payload.subtitles[0].id).toContain('Wyzie AI');expect(payload.subtitles[0].id).toContain('إنشاء');expect(payload.subtitles[0].id).toContain('٢٥');
 expect(f.offer).toHaveBeenCalled();expect(payload.subtitles[1].id).toBe('Gemini offer');expect(f.network).toHaveBeenCalledTimes(1);expect(f.shared.remaining(f.owner)).toBe(29);
 const path=new URL(payload.subtitles[0].url).pathname;
 expect((await fetch(f.origin+path,{method:'HEAD'})).status).toBe(200);expect(f.network).toHaveBeenCalledTimes(1);
 const shifted=buildShiftPath({url:payload.subtitles[0].url,offset:0,rate:1,flags:'a'});
 expect((await fetch(f.origin+shifted,{method:'HEAD'})).status).toBe(200);expect(f.network).toHaveBeenCalledTimes(1);
 expect((await fetch(f.origin+path)).status).toBe(200);expect(f.shared.remaining(f.owner)).toBe(4);
 expect((await fetch(f.origin+path)).status).toBe(200);expect(f.network).toHaveBeenCalledTimes(2);
 expect(JSON.stringify(payload)).not.toContain('opaque');expect(JSON.stringify(payload)).not.toContain('private-test-key');
});
it('hide AI subtitles removes Wyzie AI, the built-in AI offer and shared AI files',async()=>{
 state.normal=false;const f=await fixture([aiRow],{builtin:true,hideAi:true});
 const payload=await f.get();expect(payload.subtitles).toEqual([]);expect(f.offer).not.toHaveBeenCalled();
});
it('hide AI subtitles keeps the offer of the install\'s own AI key',async()=>{
 state.normal=false;const f=await fixture([aiRow],{hideAi:true});
 const payload=await f.get();expect(payload.subtitles.map((r:any)=>r.id)).toEqual(['Gemini offer']);
});
it('turning hide AI on at the same link is not answered from the earlier list',async()=>{
 state.normal=false;const f=await fixture([aiRow],{builtin:true});
 expect((await f.get()).subtitles).toHaveLength(2);
 f.users.save(validateUserConfig({hideProviderAi:true}),f.owner);
 expect((await f.get()).subtitles).toEqual([]);
});
it('reserves shared Wyzie recovery time inside the 24-second response budget',async()=>{
 const f=await fixture([aiRow]);const requestedAt=Date.now();await f.get();
 const deadlines=vi.mocked(f.providers.search).mock.calls.map(([config])=>config.playbackDeadlineAt).filter((value):value is number=>typeof value==='number');
 expect(deadlines.length).toBeGreaterThan(0);
 expect(deadlines.every(deadline=>deadline<=requestedAt+PLAYBACK_RESPONSE_MS-PLAYBACK_SHARED_FALLBACK_RESERVE_MS+1000)).toBe(true);
});
it('searches built-in Wyzie alongside other providers but hides Wyzie AI when a human subtitle exists',async()=>{
 const f=await fixture([aiRow]);const payload=await f.get();
 expect(f.network).toHaveBeenCalledTimes(1);expect(f.shared.remaining(f.owner)).toBe(29);expect(payload.subtitles.some((r:any)=>r.id.includes('Wyzie AI'))).toBe(false);
 expect(payload.subtitles.map((r:any)=>r.id)).toEqual(['original unconfirmed','Gemini offer']);
 expect(f.offer).toHaveBeenCalled();
});
it('excludes Charlie from built-in Wyzie and still exposes configured and fallback AI',async()=>{
 state.normal=false;const f=await fixture([{id:'1',language:'ar',source:'charlie',release:'Example.WEB-DL',url:'https://sub.wyzie.io/c/1?tok=opaque'},aiRow],{builtin:true});
 const payload=await f.get();expect(payload.subtitles).toHaveLength(2);expect(payload.subtitles.some((r:any)=>r.id.includes('Wyzie AI'))).toBe(true);expect(payload.subtitles.some((r:any)=>r.id.startsWith('wyzie-charlie:'))).toBe(false);expect(payload.subtitles.some((r:any)=>r.id==='Gemini offer')).toBe(true);
 expect(f.network).toHaveBeenCalledTimes(1);expect(f.shared.remaining(f.owner)).toBe(29);expect(f.offer).toHaveBeenCalled();
});
it('keeps both Wyzie and configured AI choices when the normal list is empty',async()=>{
 state.normal=false;const f=await fixture([aiRow],{builtin:true});const payload=await f.get();expect(payload.subtitles).toHaveLength(2);expect(payload.subtitles[0].id).toContain('Wyzie AI');expect(payload.subtitles[1].id).toBe('Gemini offer');expect(f.network).toHaveBeenCalledTimes(1);
});
it('maps a TMDB series ID to IMDb before normal provider searches',async()=>{
 const f=await fixture([aiRow]);await fetch(f.origin+'/u/'+f.owner+'/subtitles/series/tmdb%3A123%3A2%3A4.json');
 expect(f.mapping).toHaveBeenCalledWith('series','tmdb:123:2:4');expect(f.providers.search).toHaveBeenCalledWith(expect.anything(),'series','tt123456:2:4',expect.anything());
});
it('reuses cached AI without another paid translation while still searching normal Wyzie',async()=>{
 state.normal=false;const f=await fixture([aiRow],{builtin:true});const offered=await f.shared.search(f.owner,'movie','tt123456','https://subs.example',Date.now()+10000);
 await f.shared.download(new URL(offered.ai!.url).pathname.split('/')[2]!.replace('.srt',''));
 f.network.mockClear();state.cachedConfirmed=true;
 const payload=await f.get();expect(payload.subtitles).toHaveLength(2);expect(payload.subtitles[0].id).toContain('Wyzie AI');expect(payload.subtitles[0].id).toContain('Cached');expect(f.network).not.toHaveBeenCalled();expect(f.shared.remaining(f.owner)).toBe(4);
});
it('keeps uncertain cached AI available without adding a duplicate translation offer',async()=>{
 // Start at midday UTC so the 31-minute jump below never crosses into the next daily allowance.
 const now=Date.UTC(2026,0,15,12);vi.spyOn(Date,'now').mockReturnValue(now);
 state.normal=false;const f=await fixture([aiRow],{builtin:true});const offered=await f.shared.search(f.owner,'movie','tt123456','https://subs.example',Date.now()+10000);
 await f.shared.download(new URL(offered.ai!.url).pathname.split('/')[2]!.replace('.srt',''));f.network.mockClear();
 vi.spyOn(Date,'now').mockReturnValue(now+31*60000);
 const payload=await f.get();expect(payload.subtitles).toHaveLength(2);expect(payload.subtitles.filter((r:any)=>r.id.includes('Wyzie AI'))).toHaveLength(1);expect(payload.subtitles.some((r:any)=>r.id==='Gemini offer')).toBe(true);
 expect(f.network).toHaveBeenCalledTimes(1);expect(String(f.network.mock.calls[0]![0])).toContain('/search?');expect(f.shared.remaining(f.owner)).toBe(3);
});
it('puts regular built-in Wyzie in the primary verification pipeline',async()=>{
 state.fallbackReady=true;
 const f=await fixture([{id:'1',language:'ar',source:'november',release:'Example.WEB-DL',url:'https://sub.wyzie.io/c/1?tok=opaque'}]);
 const result=await f.get();expect(result.subtitles[0].id).toBe('wyzie-november:1');expect(f.network).toHaveBeenCalledTimes(1);
});

it('keeps the built-in offer beside uncertain Wyzie within the four-result limit',async()=>{
 state.normal=false;const f=await fixture([aiRow],{provider:'gemini',maxResults:4,builtin:true});const payload=await f.get();
 expect(payload.subtitles.some((r:any)=>r.id.includes('Wyzie AI'))).toBe(true);
 expect(payload.subtitles.some((r:any)=>r.id==='Gemini offer')).toBe(true);
 expect(f.offer).toHaveBeenCalled();expect(f.network).toHaveBeenCalledTimes(1);
 expect(f.shared.remaining(f.owner)).toBe(29);
});
it('keeps own AI disabled when the user has not enabled it',async()=>{
 state.normal=false;const f=await fixture([aiRow],{aiEnabled:false});const payload=await f.get();
 expect(payload.subtitles).toHaveLength(1);expect(payload.subtitles[0].id).toContain('Wyzie AI');expect(f.offer).not.toHaveBeenCalled();
});
it('shares eight total slots between regular built-in Wyzie and configured AI rows',async()=>{
 state.fallbackReady=true;
 const f=await fixture(Array.from({length:4},(_,i)=>({id:String(i),language:'ar',source:'november',release:'Example.WEB-DL',url:`https://sub.wyzie.io/c/${i}?tok=opaque`})),{maxResults:8});
 vi.mocked(f.providers.search).mockResolvedValue({subtitles:Array.from({length:8},(_,i)=>({id:`regular${i}`,lang:'ar',url:`https://normal.example/${i}.srt`})),errors:[]});
 const payload=await f.get();
 expect(payload.subtitles).toHaveLength(8);
 expect(payload.subtitles.filter((r:any)=>r.id.startsWith('wyzie-november:'))).toHaveLength(4);
 expect(payload.subtitles.filter((r:any)=>r.id.startsWith('regular'))).toHaveLength(3);
 expect(payload.subtitles.at(-1).id).toBe('Gemini offer');
});
it('allows at most two AI choices even when cached Wyzie and two configured offers merge',async()=>{
 state.normal=false;const f=await fixture([aiRow],{maxResults:8,builtin:true});
 const offered=await f.shared.search(f.owner,'movie','tt123456','https://subs.example',Date.now()+10000);
 await f.shared.download(new URL(offered.ai!.url).pathname.split('/')[2]!.replace('.srt',''));
 f.offer.mockReturnValue([{id:'own one',url:'https://example/ai1',lang:'ara'},{id:'own two',url:'https://example/ai2',lang:'ara'}]);
 const payload=await f.get();
 expect(payload.subtitles).toHaveLength(2);
 expect(payload.subtitles.some((r:any)=>r.id==='own one')).toBe(true);
 expect(payload.subtitles.some((r:any)=>r.id==='own two')).toBe(false);
});

it.each([{regular:0,fallback:true},{regular:1,fallback:false}])('offers Wyzie AI only with no human subtitle: $regular normal rows',async({regular,fallback})=>{
 state.normal=false;const f=await fixture([aiRow],{maxResults:8,builtin:true});
 vi.mocked(f.providers.search).mockResolvedValue({subtitles:Array.from({length:regular},(_,i)=>({id:'regular'+i,lang:'ar',url:'https://normal.example/'+i+'.srt'})),errors:[]});
 const payload=await f.get();
 // With a human subtitle, neither Wyzie AI nor the built-in key is offered.
 expect(f.offer).toHaveBeenCalledTimes(fallback?1:0);
 expect(payload.subtitles.some((row:any)=>row.id.includes('Wyzie AI'))).toBe(fallback);
 expect(payload.subtitles).toHaveLength(fallback?2:regular);
 expect(f.network).toHaveBeenCalledTimes(1);
});

it.each(['gemini','openrouter'] as const)('the install\'s own %s key replaces Wyzie AI',async provider=>{
 state.normal=false;const f=await fixture([aiRow],{provider});const payload=await f.get();
 expect(payload.subtitles.map((r:any)=>r.id)).toEqual([(provider==='gemini'?'Gemini':'OpenRouter')+' offer']);
});
it('the server\'s built-in OpenRouter key keeps Wyzie AI',async()=>{
 state.normal=false;
 const f=await fixture([aiRow],{builtin:true});const payload=await f.get();
 expect(payload.subtitles[0].id).toContain('Wyzie AI');expect(payload.subtitles.some((r:any)=>r.id==='Gemini offer')).toBe(true);
});
