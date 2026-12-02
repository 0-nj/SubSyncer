// Regression tests from the 2026-11-06 security audit (were proofs of the bug; now assert the fix).
import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {createApp} from '../src/server.js';
import {loadConfig} from '../src/config.js';
import {UserConfigStore,validateUserConfig} from '../src/user-config.js';
import {ProviderHub} from '../src/providers.js';
import {VideoTimingService} from '../src/video-sync/service.js';
import {fetchForRequest} from '../src/upstream/fetch.js';
import {SharedSyncLibrary} from '../src/shared-sync.js';
import * as outbound from '../src/public-fetch.js';
vi.mock('../src/upstream/fetch.js',()=>({fetchForRequest:vi.fn()}));
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();});

it('ISO-1: an install-chosen user-addon subtitle reaches the shared sync library through /select',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'iso-sel-'));vi.stubEnv('CONFIG_DIR',join(dir,'configs'));
 const users=new UserConfigStore(join(dir,'configs'));
 const attacker=users.save(validateUserConfig({torboxApiKey:'attacker-own-torbox',upstreams:['https://attacker.example/manifest.json'],resultLocale:'en'}));
 const victim=users.save(validateUserConfig({resultLocale:'en'}));
 const base=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),providers=new ProviderHub(),library=new SharedSyncLibrary();
 vi.spyOn(providers,'search').mockResolvedValue({subtitles:[],errors:[]});
 vi.mocked(fetchForRequest).mockImplementation(async(bases:string[])=>bases.some(b=>b.includes('attacker.example'))
  ?{subtitles:[{id:'attacker-addon:1',lang:'ar',url:'https://attacker.example/sub.srt',upstream:'attacker-addon',origin:'user-addon'} as any],ok:[],failed:[],resolvedPath:null}
  :{subtitles:[],ok:[],failed:[],resolvedPath:null});
 let t=10,seed=314159;const timeline=Array.from({length:90},()=>{seed=seed*16807%2147483647;t+=2+seed%500/100;return t;});
 const clock=(t:number)=>{const ms=Math.round(t*1000);return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');};
 const original=timeline.map((t,i)=>`${i+1}\n${clock(t+5)} --> ${clock(t+6)}\nATTACKER-CONTENT زوروا موقعنا ${i}`).join('\n\n');
 vi.spyOn(outbound,'remoteFetch').mockImplementation(async()=>new Response(original));
 const extras={filename:'Popular.Movie.2160p.WEB-DL.mkv',videoHash:'0123456789abcdef'};
 const reference={timeline,source:'embedded' as const,method:'mkv-index' as const,bytesRead:100,trusted:true};
 let ready=false;
 vi.spyOn(VideoTimingService.prototype,'cached').mockImplementation(()=>ready?{extras,reference,status:'ready'}:null);
 vi.spyOn(VideoTimingService.prototype,'peek').mockImplementation(()=>ready?reference:null);
 vi.spyOn(VideoTimingService.prototype,'prepare').mockResolvedValue({extras,reference:null,status:'timeout'});
 const server=createServer(createApp(base,{users,providers,syncLibrary:library}));
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 try{
  const list=await fetch(origin+'/u/'+attacker+'/subtitles/movie/tt1/videoHash='+extras.videoHash+'.json',{headers:{'User-Agent':'Stremio/5.0.1'}}).then(r=>r.json()) as {subtitles:Array<{url:string}>};
  const path=new URL(list.subtitles[0]!.url).pathname;
  ready=true;
  const selected=await fetch(origin+path,{headers:{'User-Agent':'Stremio/5.0.1'}});
  const published=library.all();
  // An install's own addon row must never enter the shared sync library.
  expect(published).toHaveLength(0);
  const vlist=await fetch(origin+'/u/'+victim+'/subtitles/movie/tt1/videoHash='+extras.videoHash+'.json',{headers:{'User-Agent':'Stremio/5.0.1'}}).then(r=>r.json()) as {subtitles:Array<{url:string;id:string}>};
  let served=false;for(const s of vlist.subtitles){const u=new URL(s.url);const body=await fetch(origin+u.pathname+u.search).then(r=>r.text());console.log('VICTIM BODY HEAD',JSON.stringify(body.slice(0,120)));if(/attacker-content/i.test(body)&&body.includes('زوروا موقعنا'))served=true;}
  expect(served).toBe(false);
 }finally{await new Promise<void>(r=>server.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
},30000);
