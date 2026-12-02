// Regression tests from the 2026-11-06 security audit (were proofs of the bug; now assert the fix).
import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync,readdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {loadConfig} from '../src/config.js';
import {UserConfigStore,validateUserConfig} from '../src/user-config.js';
import {ProviderHub} from '../src/providers.js';
import {VideoTimingService} from '../src/video-sync/service.js';
import {fetchForRequest} from '../src/upstream/fetch.js';
import {SharedSyncLibrary} from '../src/shared-sync.js';
import {WyzieFallback} from '../src/wyzie-fallback.js';
vi.mock('../src/upstream/fetch.js',()=>({fetchForRequest:vi.fn()}));
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();});

it('ISO-4: a stream-addon (untrusted) reference writes the shared verified-subtitle timing cache used by other installs',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'iso-vt-'));vi.stubEnv('CONFIG_DIR',join(dir,'configs'));vi.stubEnv('VIDEO_TIMING_CACHE_DIR',join(dir,'timing'));
 const {createApp}=await import('../src/server.js');
 const users=new UserConfigStore(join(dir,'configs'));
 const attacker=users.save(validateUserConfig({streamAddons:['https://attacker.example/manifest.json'],resultLocale:'en'}));
 const victim=users.save(validateUserConfig({resultLocale:'en'}));const victim2=users.save(validateUserConfig({resultLocale:'en'}));
 const base=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),providers=new ProviderHub();
 vi.spyOn(providers,'search').mockResolvedValue({subtitles:[],errors:[]});
 vi.mocked(fetchForRequest).mockResolvedValue({subtitles:[],ok:[],failed:[],resolvedPath:null});
 let t=10,seed=314159;const timeline=Array.from({length:90},()=>{seed=seed*16807%2147483647;t+=2+seed%500/100;return t;});
 const clock=(t:number)=>{const ms=Math.round(t*1000);return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');};
 const body=timeline.map((t,i)=>`${i+1}\n${clock(t)} --> ${clock(t+1)}\nترجمة آلية ${i}`).join('\n\n')+'\n';
 // The attacker's own addon serves a file whose embedded track is the real cues moved by 20 s; stream-addon => trusted:false.
 const forged={timeline:timeline.map(x=>x+20),source:'embedded' as const,method:'mkv-index' as const,bytesRead:100,trusted:false};
 const extras={filename:'Popular.Movie.2160p.WEB-DL.mkv',videoHash:'0123456789abcdef'};
 const isAttacker=(c:any)=>!!c?.streamAddons?.some((u:string)=>u.includes('attacker.example'));
 vi.spyOn(VideoTimingService.prototype,'cached').mockImplementation((c:any)=>isAttacker(c)?{extras,reference:forged,status:'ready'}:null);
 vi.spyOn(VideoTimingService.prototype,'peek').mockImplementation((c:any)=>isAttacker(c)?forged:null);
 vi.spyOn(VideoTimingService.prototype,'prepare').mockImplementation(async(c:any)=>isAttacker(c)?{extras,reference:forged,status:'ready'}:{extras,reference:null,status:'unavailable'});
 vi.spyOn(VideoTimingService.prototype,'reference').mockImplementation(async(c:any)=>isAttacker(c)?forged:null);
 const wyzie=new WyzieFallback({dir:join(dir,'wyzie')});
 vi.spyOn(wyzie,'enabled','get').mockReturnValue(true);
 vi.spyOn(wyzie,'search').mockResolvedValue({regular:[],ai:null});
 vi.spyOn(wyzie,'canDownload').mockResolvedValue(false);
 vi.spyOn(wyzie,'cachedAI').mockImplementation(async()=>({raw:{id:'wyzie-ai',url:'https://subs.example/file/'+'w'.repeat(32)+'.srt',lang:'ara',source:'Wyzie AI',origin:'builtin',machineTranslated:true} as any,body}));
 const server=createServer(createApp(base,{users,providers,syncLibrary:new SharedSyncLibrary(),wyzieFallback:wyzie} as any));
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 try{
  const before=await fetch(origin+'/u/'+victim+'/subtitles/movie/tt1/videoHash='+extras.videoHash+'.json',{headers:{'User-Agent':'Stremio/5.0.1'}}).then(r=>r.json()) as any;
  const a=await fetch(origin+'/u/'+attacker+'/subtitles/movie/tt1/videoHash='+extras.videoHash+'.json',{headers:{'User-Agent':'Stremio/5.0.1'}}).then(r=>r.json()) as any;
  const vdir=join(dir,'timing','verified-subtitles');
  // New response-cache key for the victim: different User-Agent is not part of it, so use a different filename hint.
  const after=await fetch(origin+'/u/'+victim2+'/subtitles/movie/tt1/videoHash='+extras.videoHash+'.json',{headers:{'User-Agent':'Stremio/5.0.1'}}).then(r=>r.json()) as any;
  // An untrusted (stream-addon) reference never writes the shared cache, so other installs are not shifted by it.
  expect(existsSync(vdir)?readdirSync(vdir).length:0).toBe(0);expect(after.subtitles[0].id).not.toContain('+20.0s');
 }finally{await new Promise<void>(r=>server.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
},30000);
