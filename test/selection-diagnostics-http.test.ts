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
import {parseTimeline} from '../src/verify/cues.js';
import {SharedSyncLibrary} from '../src/shared-sync.js';
import {AdminTelemetry} from '../src/admin-telemetry.js';
import * as outbound from '../src/public-fetch.js';
import {SelectionRecheck} from '../src/selection-recheck.js';
import {ProviderError} from '../src/provider-error.js';
vi.mock('../src/upstream/fetch.js',()=>({fetchForRequest:vi.fn()}));
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();});

it.each([['download_quota','download_quota'],['upstream_http','rate_limited']] as const)('explains selected download failure %s without claiming timing failure is the cause',async(code,reason)=>{
 const dir=mkdtempSync(join(tmpdir(),'selection-quota-http-'));vi.stubEnv('CONFIG_DIR',join(dir,'configs'));
 const users=new UserConfigStore(join(dir,'configs')),token=users.save(validateUserConfig({}));
 const path='/select/'+'q'.repeat(32)+'.srt';
 vi.spyOn(SelectionRecheck.prototype,'get').mockReturnValue({owner:token,mediaId:'tt1',type:'movie',extras:{},original:'',sourceUrl:'https://private.example/key',filename:'Private.srt',language:'ar',fallback:{offset:0,rate:1,flags:''}});
 vi.spyOn(SelectionRecheck.prototype,'download').mockRejectedValue(new ProviderError(429,code));
 const server=createServer(createApp(loadConfig({PUBLIC_MODE:'true'}),{users,syncLibrary:new SharedSyncLibrary()}));
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 try{
  const response=await fetch(origin+path),body=await response.json() as {code:string;reason:string;providerStatus:number;err:string};
  expect(response.status).toBe(502);expect(body).toMatchObject({code:'subtitle_download_failed',reason,providerStatus:429});
  expect(body.err).toContain(code==='download_quota'?'quota':'rate limited');expect(JSON.stringify(body)).not.toContain('private.example');
  const reports=await fetch(origin+'/u/'+token+'/api/diagnostics').then(r=>r.json()) as {reports:unknown[]};
  expect(reports.reports[0]).toMatchObject({event:'failure',downloadStatus:'failed',failureReason:reason,providerStatus:429});
  expect(JSON.stringify(reports)).not.toMatch(/private.example|Private.srt/);
 }finally{await new Promise<void>(r=>server.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
});

it('rechecks a selected subtitle, protects private diagnostics, and preserves links after restart',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'selection-http-'));vi.stubEnv('CONFIG_DIR',join(dir,'configs'));
 const users=new UserConfigStore(join(dir,'configs')),token=users.save(validateUserConfig({torboxApiKey:'private-torbox-key',subdlApiKey:'private-subdl-key',resultLocale:'en'}));
 const other=users.save(validateUserConfig({})),base=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example',TRUST_AUTH_PROXY:'true'}),providers=new ProviderHub(),library=new SharedSyncLibrary();
 vi.spyOn(providers,'search').mockResolvedValue({subtitles:[],errors:[]});
 vi.mocked(fetchForRequest).mockResolvedValue({subtitles:[{id:'one',lang:'ar',url:'https://cdn.example/private-source.srt',origin:'first-party'}],ok:[],failed:[],resolvedPath:null});
 let t=10,seed=314159;const timeline=Array.from({length:90},()=>{seed=seed*16807%2147483647;t+=2+seed%500/100;return t;});
 const clock=(t:number)=>{const ms=Math.round(t*1000);return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');};
 const original=timeline.map((t,i)=>`${i+1}\n${clock(t+5)} --> ${clock(t+6)}\nحوار عربي خاص ${i}`).join('\n\n');
 const network=vi.spyOn(outbound,'remoteFetch').mockImplementation(async()=>new Response(original));
 const extras={filename:'Private.Video.2160p.WEB-DL.mkv',videoHash:'0123456789abcdef'};
 const reference={timeline,source:'embedded' as const,method:'mkv-index' as const,bytesRead:100,trusted:true};
 let ready=false;
 vi.spyOn(VideoTimingService.prototype,'cached').mockImplementation(()=>ready?{extras,reference,status:'ready'}:null);
 vi.spyOn(VideoTimingService.prototype,'peek').mockImplementation(()=>ready?reference:null);
 const prepare=vi.spyOn(VideoTimingService.prototype,'prepare').mockResolvedValue({extras,reference:null,status:'timeout'});
 let server=createServer(createApp(base,{users,providers,syncLibrary:library}));
 const listen=async()=>{await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));return 'http://127.0.0.1:'+(server.address() as AddressInfo).port;};
 const close=()=>new Promise<void>(r=>server.close(()=>r()));
 try{
  let origin=await listen();
  const response=await fetch(origin+'/u/'+token+'/subtitles/movie/tt1/videoHash='+extras.videoHash+'.json',{headers:{'User-Agent':'Stremio/5.0.1'}});
  const payload=await response.json() as {subtitles:Array<{url:string}>;supportCode:string};expect(payload.supportCode).toMatch(/^SS-/);
  expect(payload.subtitles).toHaveLength(1);const path=new URL(payload.subtitles[0]!.url).pathname;expect(path).toMatch(/^\/select\/[\w-]{32}\.srt$/);
  expect(JSON.stringify(payload)).not.toContain(token);
  const count=prepare.mock.calls.length;expect((await fetch(origin+path,{method:'HEAD'})).status).toBe(200);expect(prepare).toHaveBeenCalledTimes(count);expect(library.latest('movie')).toEqual([]);
  ready=true;
  const publish=vi.spyOn(library,'publish');
  const selected=await fetch(origin+path,{headers:{'User-Agent':'Nuvio/1.2.3'}});expect(selected.status).toBe(200);expect(selected.headers.get('X-SubSyncer-Timing')).toBe('corrected');expect(selected.headers.get('Cache-Control')).toBe('no-store');
  expect(selected.headers.get('Content-Type')).toContain('application/x-subrip');expect(selected.headers.get('Content-Disposition')).toMatch(/^attachment;.*\.srt/);
  const body=await selected.text();expect(parseTimeline(body)[0]).toBeCloseTo(timeline[0]!);expect(network).toHaveBeenCalledTimes(1);
  // Changed on purpose (2026-11-27 audit): published for this install only (pending) until a second install agrees.
  expect(publish).toHaveBeenCalledWith(expect.objectContaining({owner:token,account:'private-torbox-key',mediaId:'tt1'}));expect(publish.mock.results[0]?.value).toMatchObject({pending:true});expect(library.latest('movie')).toEqual([]);
  const reportPath=origin+'/u/'+token+'/api/diagnostics';expect((await fetch(reportPath)).status).toBe(401);
  const headers={'remote-user':'owner'};
  expect((await fetch(reportPath,{headers:{...headers,Origin:'https://evil.example'}})).status).toBe(403);
  const reportResponse=await fetch(reportPath,{headers});expect(reportResponse.headers.get('Cache-Control')).toBe('no-store');
  const report=await reportResponse.json() as {reports:Array<{supportCode:string;event:string;app:{name:string}}>} ;expect(report.reports[0]).toMatchObject({event:'selection',app:{name:'Nuvio'}});
  const json=JSON.stringify(report);for(const secret of [token,'private-torbox-key','private-subdl-key','Private.Video','private-source.srt','حوار عربي خاص'])expect(json).not.toContain(secret);
  expect(new AdminTelemetry().list().some(e=>e.supportCode===report.reports[0]!.supportCode)).toBe(true);
  const otherReport=await fetch(origin+'/u/'+other+'/api/diagnostics',{headers}).then(r=>r.json()) as {reports:unknown[]};expect(otherReport.reports).toEqual([]);
  vi.mocked(VideoTimingService.prototype.cached).mockImplementationOnce(()=>{throw Error('Timing cache unavailable');});
  const fallback=await fetch(origin+path);expect(fallback.status).toBe(200);expect(fallback.headers.get('X-SubSyncer-Timing')).toBe('unavailable');expect(parseTimeline(await fallback.text())[0]).toBeCloseTo(timeline[0]!+5);
  await close();server=createServer(createApp(base,{users,providers,syncLibrary:library}));origin=await listen();
  expect((await fetch(origin+path)).status).toBe(200);
  users.delete(token);expect((await fetch(origin+path)).status).toBe(410);expect((await fetch(origin+'/select/'+'x'.repeat(32)+'.srt')).status).toBe(410);
 }finally{await close();rmSync(dir,{recursive:true,force:true});}
},15000);


it('defers unused provider files until a real selection, including local provider tickets',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'selection-lazy-http-'));vi.stubEnv('CONFIG_DIR',join(dir,'configs'));
 const users=new UserConfigStore(join(dir,'configs')),token=users.save(validateUserConfig({torboxApiKey:'private-key',resultLocale:'en'}));
 const base=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),providers=new ProviderHub();
 vi.spyOn(providers,'search').mockResolvedValue({subtitles:[],errors:[]});
 const local='x'.repeat(32);
 vi.mocked(fetchForRequest).mockResolvedValue({subtitles:[{id:'0',lang:'ar',url:'https://cdn.example/ready.srt'},{id:'1',lang:'ar',url:'https://cdn.example/lazy.srt',downloadLimited:true},{id:'2',lang:'ar',url:`https://subs.example/file/${local}.srt`,downloadLimited:true}],ok:[],failed:[],resolvedPath:null});
 let t=10,seed=314159;const timeline=Array.from({length:90},()=>{seed=seed*16807%2147483647;t+=2+seed%500/100;return t;});
 const clock=(t:number)=>{const ms=Math.round(t*1000);return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');};
 const body=(offset:number)=>timeline.map((t,i)=>`${i+1}\n${clock(t+offset)} --> ${clock(t+offset+1)}\nحوار عربي ${i}`).join('\n\n');
 const network=vi.spyOn(outbound,'remoteFetch').mockImplementation(async url=>new Response(body(String(url).includes('ready.srt')?0:5)));
 const download=vi.spyOn(providers,'download').mockResolvedValue(body(5));
 const extras={filename:'Movie.mkv',videoHash:'0123456789abcdef'},reference={timeline,source:'embedded' as const,method:'mkv-index' as const,bytesRead:100,trusted:true};
 vi.spyOn(VideoTimingService.prototype,'cached').mockReturnValue({extras,reference,status:'ready'});
 vi.spyOn(VideoTimingService.prototype,'peek').mockReturnValue(reference);
 vi.spyOn(VideoTimingService.prototype,'prepare').mockResolvedValue({extras,reference,status:'ready'});
 const server=createServer(createApp(base,{users,providers,syncLibrary:new SharedSyncLibrary()}));
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 try{
  const payload=await fetch(origin+'/u/'+token+'/subtitles/movie/tt1/videoHash='+extras.videoHash+'.json').then(r=>r.json()) as {subtitles:Array<{url:string;label:string}>};
  expect(payload.subtitles).toHaveLength(3);expect(payload.subtitles[0]!.label).toContain('in sync');expect(network).toHaveBeenCalledTimes(1);expect(download).not.toHaveBeenCalled();
  const ready=await fetch(origin+new URL(payload.subtitles[0]!.url).pathname);expect(ready.status).toBe(200);expect(parseTimeline(await ready.text())[0]).toBeCloseTo(timeline[0]!);expect(network).toHaveBeenCalledTimes(1);
  for(const row of payload.subtitles.slice(1)){
   expect(row.label).toContain('checks when selected');const path=new URL(row.url).pathname;expect(path).toMatch(/^\/select\/[\w-]{32}\.srt$/);
   expect((await fetch(origin+path,{method:'HEAD'})).status).toBe(200);
  }
  expect(network).toHaveBeenCalledTimes(1);expect(download).not.toHaveBeenCalled();
  for(const row of payload.subtitles.slice(1)){
   const path=new URL(row.url).pathname,response=await fetch(origin+path);expect(response.status).toBe(200);expect(response.headers.get('X-SubSyncer-Timing')).toBe('corrected');expect(parseTimeline(await response.text())[0]).toBeCloseTo(timeline[0]!);
   expect((await fetch(origin+path)).status).toBe(200);
  }
  expect(network).toHaveBeenCalledTimes(2);expect(download).toHaveBeenCalledTimes(1);
 }finally{await new Promise<void>(r=>server.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
},15000);

it('ignores a saved synced-only choice: every result stays listed',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'prefer-synced-http-'));vi.stubEnv('CONFIG_DIR',join(dir,'configs'));
 const users=new UserConfigStore(join(dir,'configs'));
 const settings=validateUserConfig({torboxApiKey:'private-test-key',resultLocale:'en',preferSynced:false});
 const token=users.save(settings),base=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),providers=new ProviderHub();
 vi.spyOn(providers,'search').mockResolvedValue({subtitles:[],errors:[]});
 vi.mocked(fetchForRequest).mockResolvedValue({subtitles:[{id:'good',lang:'ar',url:'https://cdn.example/good.srt'},{id:'unchecked',lang:'ar',url:'https://cdn.example/unchecked.srt',downloadLimited:true}],ok:[],failed:[],resolvedPath:null});
 let t=10,seed=314159;const timeline=Array.from({length:90},()=>{seed=seed*16807%2147483647;t+=2+seed%500/100;return t;});
 const clock=(t:number)=>{const ms=Math.round(t*1000);return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');};
 const original=timeline.map((t,i)=>`${i+1}\n${clock(t)} --> ${clock(t+1)}\nحوار عربي ${i}`).join('\n\n');
 vi.spyOn(outbound,'remoteFetch').mockImplementation(async()=>new Response(original));
 const extras={videoHash:'0123456789abcdef'},reference={timeline,source:'embedded' as const,method:'mkv-index' as const,bytesRead:100,trusted:true};
 vi.spyOn(VideoTimingService.prototype,'cached').mockReturnValue({extras,reference,status:'ready'});
 vi.spyOn(VideoTimingService.prototype,'peek').mockReturnValue(reference);
 vi.spyOn(VideoTimingService.prototype,'prepare').mockResolvedValue({extras,reference,status:'ready'});
 const server=createServer(createApp(base,{users,providers,syncLibrary:new SharedSyncLibrary()}));
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 const list=async()=>{const response=await fetch(origin+'/u/'+token+'/subtitles/movie/tt1/videoHash='+extras.videoHash+'.json');expect(response.status).toBe(200);return (await response.json() as {subtitles:Array<{label:string}>}).subtitles;};
 try{
  expect(await list()).toHaveLength(2);
  users.save({...settings,preferSynced:true},token);
  expect(await list()).toHaveLength(2);
  users.save({...settings,preferSynced:false},token);
  expect(await list()).toHaveLength(2);
 }finally{await new Promise<void>(r=>server.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
});

it('logs which source let a pick down, and how (2026-12-21: 215 picks ended in a bare 504)',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'selection-failed-http-'));vi.stubEnv('CONFIG_DIR',join(dir,'configs'));
 const users=new UserConfigStore(join(dir,'configs')),token=users.save(validateUserConfig({}));
 vi.spyOn(SelectionRecheck.prototype,'get').mockReturnValue({owner:token,mediaId:'tt1',type:'movie',extras:{},original:'',sourceUrl:'https://cdn.example/private-key.srt',filename:'Private.srt',language:'ar',fallback:{offset:0,rate:1,flags:''}});
 vi.spyOn(outbound,'remoteFetch').mockImplementation(async()=>new Response('down',{status:503}));
 const warn=vi.spyOn(console,'warn').mockImplementation(()=>{}),server=createServer(createApp(loadConfig({PUBLIC_MODE:'true'}),{users,syncLibrary:new SharedSyncLibrary()}));
 try{
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const response=await fetch('http://127.0.0.1:'+(server.address() as AddressInfo).port+'/select/'+'q'.repeat(32)+'.srt');expect(response.status).toBeGreaterThanOrEqual(500);
  const line=warn.mock.calls.map(c=>String(c[0])).find(l=>l.includes('selection_file_failed'))!;
  expect(JSON.parse(line)).toMatchObject({event:'selection_file_failed',source:'cdn.example',status:503,waitedMs:expect.any(Number)});
  expect(line).not.toMatch(/private-key|Private\.srt/);expect(line).not.toContain(token);
 }finally{await new Promise<void>(r=>server.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
},15000);
