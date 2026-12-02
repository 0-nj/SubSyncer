import {afterEach,describe,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadConfig} from '../src/config.js';
import {VideoTimingService} from '../src/video-sync/service.js';
import {findVideoFiles} from '../src/video-sync/sources.js';
import {TimingError,TimingDiagnostics,timingFailure,type TimingDiagnostic} from '../src/video-sync/diagnostics.js';
import {PrivateRecords} from '../src/private-records.js';
import {videoHash,type VideoReader} from '../src/video-sync/range.js';

const head=Buffer.alloc(65536),tail=Buffer.alloc(65536),size=1000000;
const hint={filename:'Example.mkv',videoSize:size,videoHash:videoHash(size,head,tail)};
const timeline=Array.from({length:70},(_,i)=>10+i*11);
const config=()=>({...loadConfig({PUBLIC_MODE:'true',AUTO_SHIFT:'true'}),torboxApiKey:'private-recovery-key',streamAddons:['https://addon.example/private-addon-token/manifest.json']});
function fixture(){
 const files=vi.fn(async()=>[{name:hint.filename,size,url:'https://cdn.torbox.app/private-video-token',source:'torbox' as const}]);
 const read=vi.fn(async(from:number)=>({bytes:from===0?head:tail,size,url:'https://cdn.torbox.app/private-video-token'}));
 const reader=()=>({read,close:vi.fn(),bytesRead:131072}) as unknown as VideoReader;
 const indexed=vi.fn(async()=>[{order:0,codec:'S_TEXT/UTF8',language:'en',forced:false,durationsKnown:true,durationSeconds:800,cues:timeline.map(t=>({start:t*1000,end:t*1000+1000,text:''}))}]);
 return {files,reader,indexed,sample:vi.fn(async()=>null)};
}
afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers();});

describe('video timing recovery',()=>{
 it('refreshes TorBox after stream discovery when playback registers the file late',async()=>{
  let registered=false;const requests:string[]=[],events:TimingDiagnostic[]=[];
  const fetcher=vi.fn<typeof fetch>(async url=>{
   const u=new URL(String(url));requests.push(u.hostname+u.pathname+u.search.replace(/token=[^&]+/,'token=redacted'));
   if(u.hostname==='addon.example'){registered=true;return Response.json({streams:[{name:'[RD]',url:'https://store-1.tb-cdn.earth/unsupported.mkv',behaviorHints:{filename:hint.filename,videoSize:size}},{url:'https://store-1.tb-cdn.earth/other.mkv',behaviorHints:{filename:'Other.mkv',videoSize:size+1}},{name:'Missing details'}]});}
   if(u.pathname.includes('/torrents/mylist'))return Response.json({success:true,data:registered&&u.searchParams.get('bypass_cache')==='true'?[{id:1,files:[{id:0,short_name:hint.filename,size,opensubtitles_hash:hint.videoHash}]}]:[]});
   if(u.pathname.includes('/requestdl'))return Response.json({success:true,data:'https://cdn.torbox.app/registered.mkv'});
   return Response.json({success:true,data:[]});
  });
  const c={...config(),torboxApiKey:'late-file-registration-test'};
  const files=await findVideoFiles(c,hint,'movie','tt1',{fetch:fetcher,onDiagnostic:e=>events.push(e)});
  expect(files).toHaveLength(1);expect(files[0]?.hash).toBe(hint.videoHash);
  const streamAt=requests.findIndex(u=>u.startsWith('addon.example'));
  expect(requests.filter(u=>u.includes('/mylist')&&u.includes('bypass_cache=true'))).toHaveLength(3);
  expect(requests.findIndex(u=>u.includes('bypass_cache=true'))).toBeGreaterThan(streamAt);
  expect(events).toContainEqual(expect.objectContaining({event:'video_timing_discovery',source:'torbox',attempt:2,received:1,candidates:1}));
  expect(events).toContainEqual(expect.objectContaining({source:'stream-addon',received:3,candidates:0,unsupportedRejected:1,identityRejected:1,invalidRejected:1}));
  expect(JSON.stringify(events)).not.toMatch(/https?:|late-file|Example.mkv/);
 });

 it('prefers the TorBox account over the stream picked through SubSyncer and falls back to that stream',async()=>{
  const played={url:'https://addon.example/private-addon-token/play/tb',name:hint.filename,size,source:'stream-addon' as const};
  const account=(list:unknown[],status=200)=>vi.fn<typeof fetch>(async url=>{
   const u=new URL(String(url));
   if(status!==200&&u.hostname==='api.torbox.app')return new Response('',{status});
   if(u.pathname.includes('/torrents/mylist'))return Response.json({success:true,data:list});
   if(u.pathname.includes('/requestdl'))return Response.json({success:true,data:'https://cdn.torbox.app/account-file.mkv'});
   return Response.json({success:true,data:[]});
  });
  const owned=[{id:1,files:[{id:0,short_name:hint.filename,size,opensubtitles_hash:hint.videoHash}]}];
  const trusted=await findVideoFiles({...config(),torboxApiKey:'played-account-hit',playbackVideo:played},hint,'movie','tt1',{fetch:account(owned)});
  expect(trusted).toMatchObject([{source:'torbox',url:'https://cdn.torbox.app/account-file.mkv'}]);
  const missing=account([]);
  expect(await findVideoFiles({...config(),torboxApiKey:'played-account-miss',playbackVideo:played},hint,'movie','tt1',{fetch:missing})).toEqual([played]);
  expect(missing.mock.calls.some(([u])=>String(u).includes('addon.example'))).toBe(false);
  expect(await findVideoFiles({...config(),torboxApiKey:'played-account-down',playbackVideo:played},hint,'movie','tt1',{fetch:account([],503)})).toEqual([played]);
  const noKey=account(owned);
  expect(await findVideoFiles({...config(),torboxApiKey:undefined,playbackVideo:played},hint,'movie','tt1',{fetch:noKey})).toEqual([played]);
  expect(noKey).not.toHaveBeenCalled();
 });

 it('does not force an account refresh after a provider rate limit',async()=>{
  const fetcher=vi.fn<typeof fetch>(async url=>String(url).includes('addon.example')?Response.json({streams:[]}):new Response('',{status:429,headers:{'Retry-After':'60'}}));
  await expect(findVideoFiles({...config(),torboxApiKey:'no-refresh-rate-test'},hint,'movie','tt1',{fetch:fetcher})).rejects.toMatchObject({status:429});
  expect(fetcher.mock.calls.some(([url])=>String(url).includes('bypass_cache=true'))).toBe(false);
 });

 it.each([401,503])('still uses the streaming addon when TorBox inventory returns HTTP %s',async status=>{
  const f=fixture(),report=vi.fn();
  const fetcher=vi.fn<typeof fetch>(async url=>String(url).includes('api.torbox.app')?new Response('',{status}):Response.json({streams:[{url:'https://store-1.tb-cdn.earth/video.mkv',behaviorHints:{filename:hint.filename,videoSize:size,videoHash:hint.videoHash}}]}));
  const service=new VideoTimingService({fetch:fetcher,reader:f.reader,indexed:f.indexed,sample:f.sample,onDiagnostic:report});
  expect(await service.prepare({...config(),torboxApiKey:'fallback-key-'+status},hint,'series','tt12324366:1:1')).toMatchObject({status:'ready',reference:{timeline}});
  expect(fetcher.mock.calls.some(([u])=>String(u).includes('addon.example'))).toBe(true);
  expect(report.mock.calls.some(([e])=>e.status===status&&e.source==='torbox')).toBe(true);
  expect(JSON.stringify(report.mock.calls)).not.toMatch(/private-|https?:/);
 });

 it('does not cache a partial TorBox outage as an authoritative empty account',async()=>{
  let torrents=0;
  const fetcher=vi.fn<typeof fetch>(async url=>{
   const path=new URL(String(url)).pathname;
   if(path.includes('torrents/mylist')){torrents++;return torrents===1?new Response('',{status:503}):Response.json({success:true,data:[{id:1,files:[{id:2,short_name:hint.filename,size}]}]});}
   if(path.includes('requestdl'))return Response.json({success:true,data:'https://cdn.torbox.app/file'});
   return Response.json({success:true,data:[]});
  });
  const c={...config(),torboxApiKey:'partial-inventory-test',streamAddons:[]};
  await expect(findVideoFiles(c,hint,'movie','tt1',{fetch:fetcher})).rejects.toMatchObject({status:503});
  expect(await findVideoFiles(c,hint,'movie','tt1',{fetch:fetcher})).toHaveLength(1);expect(torrents).toBe(2);
 });

 it('retries temporary discovery failures once and confirms the reference',async()=>{
  const f=fixture(),report=vi.fn();f.files.mockRejectedValueOnce(new TimingError('sensitive upstream body','http_error',true,502));
  const s=new VideoTimingService({findFiles:f.files,reader:f.reader,indexed:f.indexed,sample:f.sample,onDiagnostic:report});
  expect(await s.reference(config(),hint,'movie','tt1')).toMatchObject({timeline});expect(f.files).toHaveBeenCalledTimes(2);
  expect(report).toHaveBeenCalledWith(expect.objectContaining({event:'video_timing_retry',stage:'discovery',status:502}));
  expect(JSON.stringify(report.mock.calls)).not.toContain('sensitive');
 });

 it('continuously retries empty discovery and confirms a file that appears after six seconds',async()=>{
  vi.useFakeTimers();const started=Date.now(),f=fixture();
  f.files.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([]);
  const report=vi.fn(),s=new VideoTimingService({findFiles:f.files,reader:f.reader,indexed:f.indexed,sample:f.sample,onDiagnostic:report});
  const result=s.reference(config(),hint,'movie','tt1');
  await vi.advanceTimersByTimeAsync(6000);
  expect(await result).toMatchObject({timeline});expect(Date.now()-started).toBe(6000);
  expect(f.files).toHaveBeenCalledTimes(4);
  expect(report).toHaveBeenCalledWith(expect.objectContaining({event:'video_timing_retry',code:'no_candidates',attempt:4}));
 });

 it('bounds empty discovery to ten seconds and caches the empty result',async()=>{
  vi.useFakeTimers();const f=fixture();f.files.mockResolvedValue([]);
  const s=new VideoTimingService({findFiles:f.files});const task=s.reference(config(),hint,'movie','tt1');
  await vi.advanceTimersByTimeAsync(9000);expect(await task).toBeNull();
  // Final after a full empty round (review 2026-11-19, 1.12): it no longer shortens the list cache.
  expect(s.retryDelayMs(config(),hint,'movie','tt1')).toBeUndefined();
  expect(await s.reference(config(),hint,'movie','tt1')).toBeNull();
  // One poll per second, the last one starting at least a poll before the ten-second bound.
  expect(f.files).toHaveBeenCalledTimes(10);
  expect(f.files.mock.calls.every(call=>(call as unknown[]).length===5)).toBe(true);
 });

 it('reserves verification time and does not poll past a shorter playback deadline',async()=>{
  vi.useFakeTimers();const f=fixture();f.files.mockResolvedValue([]);
  const s=new VideoTimingService({findFiles:f.files});
  const c={...config(),playbackDeadlineAt:Date.now()+12500};
  const task=s.reference(c,hint,'movie','tt1');await vi.advanceTimersByTimeAsync(10000);
  // Discovery must end three seconds in (12.5 s - 6 s verification - 1.5 s - 2 s): polls at 0, 1 and 2 s.
  expect(await task).toBeNull();expect(f.files).toHaveBeenCalledTimes(3);
 });

 it('reuses a discovered file between fingerprinting and embedded timing extraction',async()=>{
  const f=fixture();const s=new VideoTimingService({findFiles:f.files,reader:f.reader,indexed:f.indexed,sample:f.sample});
  const {videoHash:_hash,...unhashed}=hint;
  expect(await s.prepare(config(),unhashed,'movie','tt1')).toMatchObject({status:'ready',reference:{timeline}});
  expect(f.files).toHaveBeenCalledTimes(1);
 });

 it('refreshes inventories on polls without repeatedly querying the stream addon or requesting links twice',async()=>{
  vi.useFakeTimers();const started=Date.now(),f=fixture();
  const fetcher=vi.fn<typeof fetch>(async url=>{
   const u=new URL(String(url));
   if(u.hostname==='addon.example')return Response.json({streams:[]});
   if(u.pathname.includes('torrents/mylist'))return Response.json({success:true,data:Date.now()-started>=2000?[{id:1,files:[{id:0,short_name:hint.filename,size,opensubtitles_hash:hint.videoHash}]}]:[]});
   if(u.pathname.includes('/requestdl'))return Response.json({success:true,data:'https://cdn.torbox.app/late.mkv'});
   return Response.json({success:true,data:[]});
  });
  const c={...config(),torboxApiKey:'continuous-discovery-optimized-test'};
  const service=new VideoTimingService({fetch:fetcher,reader:f.reader,indexed:f.indexed,sample:f.sample});
  // The playback answer stops waiting after the first empty round; polling continues and the next request is timed.
  const first=service.prepare(c,{filename:hint.filename,videoSize:size},'movie','tt1');
  await vi.advanceTimersByTimeAsync(0);expect(await first).toMatchObject({status:'unavailable',reference:null});
  await vi.advanceTimersByTimeAsync(2000);
  expect(await service.prepare(c,{filename:hint.filename,videoSize:size},'movie','tt1')).toMatchObject({status:'ready',reference:{timeline}});
  const requests=fetcher.mock.calls.map(([url])=>String(url));
  expect(requests.filter(u=>u.includes('addon.example'))).toHaveLength(1);
  expect(requests.filter(u=>u.includes('/requestdl'))).toHaveLength(1);
  // Polls at 0, 1 and 2 s: the first lists the cached inventory and refreshes once, later polls refresh only.
  expect(requests.filter(u=>u.includes('/mylist'))).toHaveLength(12);
  expect(requests.filter(u=>u.includes('/mylist')&&u.includes('bypass_cache=true'))).toHaveLength(9);
 });

 it('respects rate-limit reset times without an immediate retry',async()=>{
  const f=fixture();f.files.mockRejectedValue(new TimingError('Rate limited','rate_limited',true,429,60000));
  const s=new VideoTimingService({findFiles:f.files});expect(await s.reference(config(),hint,'movie','tt1')).toBeNull();
  expect(s.retryDelayMs(config(),hint,'movie','tt1')).toBeGreaterThan(59000);await s.reference(config(),hint,'movie','tt1');expect(f.files).toHaveBeenCalledTimes(1);
 });

 it('preserves a provider rate limit when another source also failed',async()=>{
  const fetcher=vi.fn<typeof fetch>(async url=>String(url).includes('api.torbox.app')?new Response('',{status:503}):new Response('',{status:429,headers:{'Retry-After':'60'}}));
  const s=new VideoTimingService({fetch:fetcher});
  expect(await s.reference({...config(),torboxApiKey:'mixed-rate-limit-test'},hint,'movie','tt1')).toBeNull();
  expect(s.retryDelayMs({...config(),torboxApiKey:'mixed-rate-limit-test'},hint,'movie','tt1')).toBeGreaterThan(59000);
  expect(fetcher).toHaveBeenCalledTimes(4);
 });

 it('keeps hash mismatch protection and does not retry it as a network failure',async()=>{
  const f=fixture(),c={...config(),streamAddons:[]},wrong={...hint,videoHash:'0'.repeat(16)};
  const s=new VideoTimingService({findFiles:f.files,reader:f.reader,indexed:f.indexed,sample:f.sample});
  expect(await s.reference(c,wrong,'movie','tt1')).toBeNull();expect(s.retryDelayMs(c,wrong,'movie','tt1')).toBeUndefined();
  await s.reference(c,wrong,'movie','tt1');expect(f.files).toHaveBeenCalledTimes(1);expect(f.indexed).not.toHaveBeenCalled();
 });

 it('retains sanitized failure diagnostics across restart',()=>{
  const dir=mkdtempSync(join(tmpdir(),'timing-diagnostics-'));vi.spyOn(console,'log').mockImplementation(()=>{});
  try{
   const issue=timingFailure(new TimingError('https://secret.example/private-key','http_error',true,503));
   new TimingDiagnostics(dir).record({event:'video_timing_failure',stage:'discovery',mediaId:'tt12324366:1:1',source:'torbox',...issue});
   new TimingDiagnostics(dir).record({event:'video_timing_retry',stage:'head',mediaId:'https://secret.example/key',operation:'private-key',message:'private-key',url:'https://secret.example',attempt:2} as TimingDiagnostic);
   const rows=new PrivateRecords<Array<Record<string,unknown>>>(join(dir,'diagnostics')).list()[0]!.value;
   expect(rows).toHaveLength(2);expect(rows[1]).toMatchObject({code:'http_error',status:503,mediaId:'tt12324366:1:1'});
   expect(JSON.stringify(rows)).not.toMatch(/private-key|secret.example|https?:/);expect(rows[0]).not.toHaveProperty('mediaId');
  }finally{rmSync(dir,{recursive:true,force:true});}
 });
});
describe('unexpected timing failures',()=>{
 it('say what went wrong without links, keys or tokens',()=>{
  const failure=timingFailure(new TypeError('fetch failed',{cause:Object.assign(new Error('body over limit at https://api.torbox.app/v1/api/torrents/mylist?token=abcdefabcdefabcdefabcdefabcdef'),{code:'BODY_LIMIT'})}));
  expect(failure).toMatchObject({code:'unexpected',retryable:false});
  expect(failure.detail).toBe('TypeError: BODY_LIMIT: fetch failed: body over limit at <url>');
  expect(timingFailure(new Error('Bearer 1234567890abcdef1234567890 refused')).detail).toBe('Error: Bearer <key> refused');
  expect(timingFailure(new TimingError('x','timeout',true)).detail).toBeUndefined();
 });
});
