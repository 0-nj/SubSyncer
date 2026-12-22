import {afterEach,expect,it,vi} from 'vitest';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../src/server.js';
import {loadConfig} from '../src/config.js';
import {ProviderHub} from '../src/providers.js';
import {AISubtitleHTTP} from '../src/ai-http.js';
import {VideoTimingService} from '../src/video-sync/service.js';
import {fetchForRequest} from '../src/upstream/fetch.js';
import {UserConfigStore,validateUserConfig} from '../src/user-config.js';
import {parseTimeline} from '../src/verify/cues.js';
import * as outbound from '../src/public-fetch.js';
vi.mock('../src/upstream/fetch.js',()=>({fetchForRequest:vi.fn()}));
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();});
interface SubtitlePayload {subtitles:Array<{url:string;label:string}>}
let time=10,seed=314159;const timeline=Array.from({length:90},()=>{seed=seed*16807%2147483647;time+=2+seed%500/100;return time;});
const stamp=(t:number)=>{const ms=Math.round(t*1000);return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');};
const body=(offset=0,broken=false)=>timeline.map((t,i)=>`${i+1}\n${stamp(t+(broken?(i<45?3:-7):offset))} --> ${stamp(t+(broken?(i<45?3:-7):offset)+1)}\nحوار عربي ${offset} ${i}`).join('\n\n');
const reference={timeline,source:'embedded' as const,method:'mkv-index' as const,bytesRead:100};
async function fixture(users?:UserConfigStore,options:{maxResults?:number;ai?:boolean}={}){
 const base={...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example',RESULT_LOCALE:'en'}),...(options.maxResults?{maxResults:options.maxResults}:{}),torboxApiKey:'private-key'};
 if(options.ai)base.ai={provider:'gemini',apiKey:'private-test',model:'gemini-test',sourceLanguage:'en',targetLanguage:'ar',sharePublic:true};
 const providers=new ProviderHub(),ai=new AISubtitleHTTP(base,providers,{resolve:()=>base});
 vi.spyOn(providers,'search').mockResolvedValue({subtitles:[],errors:[]});
 vi.spyOn(ai,'mediaMetadata').mockResolvedValue(null);vi.spyOn(ai,'shared').mockResolvedValue({subtitles:[],localSubtitles:new Map()});
 vi.mocked(fetchForRequest).mockResolvedValue({subtitles:[{id:'one',lang:'ar',url:'https://cdn.example/one.srt'}],ok:[],failed:[],resolvedPath:null});
 vi.spyOn(outbound,'remoteFetch').mockImplementation(async()=>new Response(body()));
 vi.spyOn(VideoTimingService.prototype,'cached').mockReturnValue(null);vi.spyOn(VideoTimingService.prototype,'peek').mockReturnValue(null);
 const prepare=vi.spyOn(VideoTimingService.prototype,'prepare').mockImplementation(async(_config,extras)=>({extras,reference:extras.filename?reference:null,status:extras.filename?'ready':'unavailable'}));
 const server=createServer(createApp(base,{users,providers,ai}));await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 return {origin:'http://127.0.0.1:'+(server.address() as AddressInfo).port,prepare,ai,close:()=>new Promise<void>(r=>server.close(()=>r()))};
}
it('forwards query metadata in the upstream path and keeps separate files out of the same response cache',async()=>{
 const f=await fixture();try{
  const one=await fetch(f.origin+'/subtitles/movie/tt43.json?filename=Theatrical+Cut.mkv&videoSize=123').then(r=>r.json()) as SubtitlePayload;
  expect(one.subtitles[0]!.label).toContain('in sync');
  expect(f.prepare.mock.calls[0]?.[1]).toMatchObject({filename:'Theatrical Cut.mkv',videoSize:123});
  expect(vi.mocked(fetchForRequest).mock.calls.some(call=>call[1].includes('/filename=Theatrical%20Cut.mkv&videoSize=123.json'))).toBe(true);
  await fetch(f.origin+'/subtitles/movie/tt43.json?filename=Directors+Cut.mkv&videoSize=456');
  expect(f.prepare.mock.calls.some(call=>call[1].filename==='Directors Cut.mkv'&&call[1].videoSize===456)).toBe(true);
 }finally{await f.close();}
});
it('returns missing-details results promptly and uses filename/size on the next request',async()=>{
 const f=await fixture();try{
  const first=fetch(f.origin+'/subtitles/movie/tt44.json');
  await new Promise(r=>setTimeout(r,30));
  const second=await fetch(f.origin+'/subtitles/movie/tt44/videoSize=123&filename=Movie.mkv.json');
  const payload=await (await first).json() as SubtitlePayload;expect(second.status).toBe(200);
  expect(payload.subtitles[0]!.label).toContain('video details missing');
  expect((await second.json() as SubtitlePayload).subtitles[0]!.label).toContain('in sync');
  // With TorBox, a request naming no file is still prepared: the file may be guessed from the account (guess.ts).
  expect(f.prepare.mock.calls.filter(call=>call[1].filename).every(call=>call[1].filename==='Movie.mkv')).toBe(true);
  const now=Date.now.bind(Date);vi.spyOn(Date,'now').mockImplementation(()=>now()+10001);
  const later=await fetch(f.origin+'/subtitles/movie/tt44.json').then(r=>r.json()) as SubtitlePayload;
  expect(later.subtitles[0]!.label).toContain('video details missing');
  expect(f.prepare.mock.calls.filter(call=>call[1].filename)).toHaveLength(1);
 }finally{await f.close();}
},10000);

it('defers unchecked alternatives within four results and downloads the selected alternative',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'selection-fallback-http-'));vi.stubEnv('CONFIG_DIR',join(dir,'configs'));
 const users=new UserConfigStore(join(dir,'configs')),token=users.save(validateUserConfig({torboxApiKey:'private-key',maxResults:4,resultLocale:'en'}));
 const f=await fixture(users);try{
  const extras={filename:'Movie.mkv',videoHash:'0123456789abcdef'};let ready=false;
  f.prepare.mockImplementation(async()=>({extras,reference:ready?reference:null,status:ready?'ready':'timeout'}));
  vi.mocked(VideoTimingService.prototype.cached).mockImplementation(()=>ready?{extras,reference,status:'ready'}:null);
  vi.mocked(VideoTimingService.prototype.peek).mockImplementation(()=>ready?reference:null);
  vi.mocked(fetchForRequest).mockResolvedValue({subtitles:Array.from({length:4},(_,i)=>({id:String(i),lang:'ar',moviehash:i===0,origin:'first-party' as const,url:`https://cdn.example/${i}.srt`})),ok:[],failed:[],resolvedPath:null});
  const network=vi.mocked(outbound.remoteFetch).mockImplementation(async url=>new Response(String(url).endsWith('/0.srt')?body(0,true):body(Number(new URL(String(url)).pathname[1])+4)));
  const payload=await fetch(f.origin+'/u/'+token+'/subtitles/movie/tt45/videoHash='+extras.videoHash+'.json').then(r=>r.json()) as SubtitlePayload;
  // No reference yet: the list downloads the top two (the hash match and the next in the queue).
  expect(payload.subtitles).toHaveLength(4);expect(network).toHaveBeenCalledTimes(2);
  ready=true;const selected=await fetch(f.origin+new URL(payload.subtitles[1]!.url).pathname);
  expect(selected.status).toBe(200);expect(selected.headers.get('X-SubSyncer-Fallback')).toBe('none');expect(selected.headers.get('X-SubSyncer-Timing')).toBe('corrected');
  expect(parseTimeline(await selected.text())[0]).toBeCloseTo(timeline[0]!);expect(network).toHaveBeenCalledTimes(2);
 }finally{await f.close();rmSync(dir,{recursive:true,force:true});}
});
it('keeps best-match mode to one result and offers one AI option only when regular subtitles are absent and there is something to translate',async()=>{
 const f=await fixture(undefined,{maxResults:1,ai:true});try{
  const offer=vi.spyOn(f.ai,'offer').mockReturnValue([{id:'ai1',lang:'ara',url:'https://subs.example/ai1.srt'},{id:'ai2',lang:'ara',url:'https://subs.example/ai2.srt'}]);
  const one=await fetch(f.origin+'/subtitles/movie/tt46/filename=Movie.mkv.json').then(r=>r.json()) as SubtitlePayload;
  expect(one.subtitles).toHaveLength(1);expect(offer).not.toHaveBeenCalled();
  vi.mocked(fetchForRequest).mockImplementation(async(_bases,path)=>({subtitles:path.includes('langs=eng')?[{id:'en',lang:'en',url:'https://cdn.example/en.srt'}]:[],ok:[],failed:[],resolvedPath:null}));
  const empty=await fetch(f.origin+'/subtitles/movie/tt47/filename=Movie.mkv.json').then(r=>r.json()) as SubtitlePayload;
  expect(empty.subtitles).toHaveLength(1);expect(empty.subtitles[0]!.url).toMatch(/\/ai\/job\/[\w-]{32}\.srt$/);expect(offer).not.toHaveBeenCalled();
  vi.mocked(fetchForRequest).mockResolvedValue({subtitles:[],ok:[],failed:[],resolvedPath:null});
  const nothing=await fetch(f.origin+'/subtitles/movie/tt48/filename=Movie.mkv.json').then(r=>r.json()) as SubtitlePayload;
  expect(nothing.subtitles).toHaveLength(0);
 }finally{await f.close();}
});
