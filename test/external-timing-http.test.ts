import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {createApp} from '../src/server.js';
import {loadConfig} from '../src/config.js';
import {ProviderHub} from '../src/providers.js';
import {UserConfigStore,validateUserConfig} from '../src/user-config.js';
import {fetchForRequest} from '../src/upstream/fetch.js';
import {parseTimeline} from '../src/verify/cues.js';
import * as outbound from '../src/public-fetch.js';
vi.mock('../src/upstream/fetch.js',()=>({fetchForRequest:vi.fn()}));
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();});

it('uses and caches English for regular Arabic playback with AI disabled, retaining working SRT downloads',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'english-http-'));vi.stubEnv('CONFIG_DIR',join(dir,'configs'));
 const users=new UserConfigStore(join(dir,'configs')),owner=users.save(validateUserConfig({subdlApiKey:'test-key',resultLocale:'en'}));
 const providers=new ProviderHub(),englishUrl='https://subs.example/file/'+'e'.repeat(32)+'.srt';
 const search=vi.spyOn(providers,'search').mockImplementation(async c=>({subtitles:c.langPref.includes('en')?[{id:'english',lang:'en',url:englishUrl,moviehash:true,origin:'first-party' as const}]:[{id:'arabic',lang:'ar',url:'https://cdn.example/arabic.srt'}],errors:[]}));
 vi.mocked(fetchForRequest).mockResolvedValue({subtitles:[],ok:[],failed:[],resolvedPath:null});
 let time=10,seed=47;const times=Array.from({length:150},()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;time+=4+seed/2**32*6;return time;});
 const stamp=(t:number)=>{const ms=Math.round(t*1000);return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');};
 const srt=(shift:number)=>times.map((t,i)=>`${i+1}\n${stamp(t+shift)} --> ${stamp(t+shift+2)}\nDialogue ${i} حوار المشهد`).join('\n\n');
 const load=vi.spyOn(providers,'download').mockResolvedValue(srt(0));vi.spyOn(outbound,'remoteFetch').mockImplementation(async()=>new Response(srt(3)));
 const base=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),server=createServer(createApp(base,{users,providers}));
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 try{
  const path='/u/'+owner+'/subtitles/movie/tt123/videoHash=0123456789abcdef&filename=Example.2025.1080p.WEB-DL-GROUP.mkv.json';
  for(let n=0;n<2;n++){
   const response=await fetch(origin+path);expect(response.status).toBe(200);
   const payload=await response.json() as {subtitles:Array<{url:string;lang:string}>};expect(payload.subtitles).toHaveLength(1);expect(payload.subtitles[0]!.lang).toBe('ara');
   const subtitlePath=new URL(payload.subtitles[0]!.url).pathname;expect(subtitlePath).toMatch(/^\/shift\/n3_000\//);
   const subtitle=await fetch(origin+subtitlePath);expect(subtitle.status).toBe(200);expect(subtitle.headers.get('content-disposition')).toMatch(/^attachment;/);expect(parseTimeline(await subtitle.text())[0]).toBeCloseTo(times[0]!,2);
  }
  expect(search.mock.calls.filter(([c])=>c.langPref.includes('en'))).toHaveLength(1);expect(load).toHaveBeenCalledTimes(1);
 }finally{await new Promise<void>(r=>server.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
});
