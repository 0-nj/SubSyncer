import {describe,it,expect,vi} from 'vitest';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadConfig} from '../src/config.js';
import {VideoTimingService} from '../src/video-sync/service.js';
import {matchesFile,findVideoFiles,validateTimingConnections} from '../src/video-sync/sources.js';
import {videoHash,type VideoReader} from '../src/video-sync/range.js';
import {validateUserConfig,applyUserConfig} from '../src/user-config.js';
const HEAD=Buffer.alloc(65536),TAIL=Buffer.alloc(65536),SIZE=1000000;
HEAD.writeBigUInt64LE(42n);TAIL.writeBigUInt64LE(13n);
const HASH=videoHash(SIZE,HEAD,TAIL),hint={filename:'Example.mkv',videoSize:SIZE,videoHash:HASH};
const config=()=>({...loadConfig({PUBLIC_MODE:'true',AUTO_SHIFT:'true'}),torboxApiKey:'private-torbox-key'});
const timeline=Array.from({length:70},(_,i)=>i*11+10);
function fixture(){
 const read=vi.fn(async(from:number)=>({bytes:from===0?HEAD:TAIL,size:SIZE,url:'https://cdn.torbox.app/private-link'})),close=vi.fn();
 const reader=()=>({read,close,bytesRead:131072}) as unknown as VideoReader;
 const files=vi.fn(async()=>[{url:'https://cdn.torbox.app/private-link',name:'Example.mkv',size:SIZE,source:'torbox' as const}]);
 const indexed=vi.fn(async()=>[{order:0,codec:'S_TEXT/UTF8',language:'eng',forced:false,durationSeconds:800,cues:timeline.map(t=>({start:t*1000,end:t*1000+1000,text:''}))}]);
 const sample=vi.fn(async()=>null);return {read,close,files,indexed,sample,reader};
}
describe('exact TorBox video timing',()=>{
 it('verifies the remote hash before using an embedded reference, coalesces and caches reads',async()=>{
  const f=fixture(),service=new VideoTimingService({reader:f.reader,findFiles:f.files,indexed:f.indexed,sample:f.sample});
  const [a,b]=await Promise.all([service.reference(config(),hint,'movie','tt1'),service.reference(config(),hint,'movie','tt1')]);
  expect(a).toMatchObject({timeline,source:'embedded',method:'mkv-index'});expect(b).toEqual(a);
  expect(f.files).toHaveBeenCalledTimes(1);expect(f.read).toHaveBeenCalledTimes(2);expect(f.close).toHaveBeenCalledTimes(1);expect(f.sample).not.toHaveBeenCalled();
  await service.reference(config(),hint,'movie','tt1');expect(f.read).toHaveBeenCalledTimes(2);expect(JSON.stringify(a)).not.toContain('private');
 });
 it('rejects stale fingerprints and accepts a verified hash when the app size is inaccurate',async()=>{
  const f=fixture(),service=new VideoTimingService({reader:f.reader,findFiles:f.files,indexed:f.indexed,sample:f.sample});
  expect(await service.reference(config(),{...hint,videoHash:'0'.repeat(16)},'movie','tt1')).toBeNull();expect(f.indexed).not.toHaveBeenCalled();
  expect(await service.reference(config(),{...hint,videoSize:SIZE+1},'movie','tt1')).toMatchObject({method:'mkv-index'});expect(f.indexed).toHaveBeenCalledTimes(1);
 });
 it('skips forced/signs tracks and falls back to sampled packet timings',async()=>{
  const f=fixture();f.indexed.mockResolvedValue([{order:0,codec:'S_TEXT/UTF8',language:'eng',forced:true,durationSeconds:800,cues:timeline.map(t=>({start:t*1000,end:t*1000+1000,text:''}))}]);
  const service=new VideoTimingService({reader:f.reader,findFiles:f.files,indexed:f.indexed,sample:vi.fn(async()=>timeline)});
  expect(await service.reference(config(),hint,'series','tt1:1:1')).toMatchObject({method:'sampled',timeline});
 });
 it('does no video work without a fingerprint, when timing is disabled, or without private connections',async()=>{
  const f=fixture(),service=new VideoTimingService({findFiles:f.files});
  expect(await service.reference(config(),{},'movie','tt1')).toBeNull();expect(await service.reference({...config(),autoShift:false},hint,'movie','tt1')).toBeNull();expect(await service.reference({...config(),torboxApiKey:undefined},hint,'movie','tt1')).toBeNull();expect(f.files).not.toHaveBeenCalled();
 });
 // Changed on purpose (2026-11-27 audit): one account's read is no longer shared; a second account's agreeing read shares it.
 it('shares verified timing once two accounts agree, without retaining credentials',async()=>{
  const f=fixture(),service=new VideoTimingService({reader:f.reader,findFiles:f.files,indexed:f.indexed,sample:f.sample});
  await service.reference(config(),hint,'movie','tt1');
  expect(await service.reference({...config(),torboxApiKey:undefined,streamAddons:[]},hint,'movie','tt1')).toBeNull();
  await service.reference({...config(),torboxApiKey:'other-key'},hint,'movie','tt1');expect(f.files).toHaveBeenCalledTimes(2);
  expect(await service.reference({...config(),torboxApiKey:undefined,streamAddons:[]},hint,'movie','tt1')).toMatchObject({timeline});expect(f.files).toHaveBeenCalledTimes(2);
 });
 it('persists verified references for 365 days across restarts and expires them',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'subsyncer-timing-')),start=Date.now();
  try{vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(start);const f=fixture(),options={cacheDir:dir,reader:f.reader,findFiles:f.files,indexed:f.indexed,sample:f.sample};
   await new VideoTimingService(options).reference(config(),hint,'movie','tt1');
   await new VideoTimingService(options).reference({...config(),torboxApiKey:'other-key'},hint,'movie','tt1');expect(f.files).toHaveBeenCalledTimes(2);
   vi.setSystemTime(start+364*86400000);
   expect(await new VideoTimingService(options).reference({...config(),torboxApiKey:'third-key'},hint,'movie','tt1')).toMatchObject({timeline});expect(f.files).toHaveBeenCalledTimes(2);
   for(const folder of ['references','reference-candidates'])for(const name of await readdir(join(dir,folder))){const saved=await readFile(join(dir,folder,name),'utf8');expect(saved).not.toContain('private-link');expect(saved).not.toContain('private-torbox-key');expect(saved).not.toContain('other-key');}
   vi.setSystemTime(start+365*86400000);await new VideoTimingService(options).reference({...config(),torboxApiKey:'third-key'},hint,'movie','tt1');expect(f.files).toHaveBeenCalledTimes(3);
  }finally{vi.useRealTimers();await rm(dir,{recursive:true,force:true});}
 });
 it('keeps failed probes scoped to credentials instead of poisoning another account',async()=>{
  const f=fixture();f.files.mockResolvedValueOnce([]);const service=new VideoTimingService({reader:f.reader,findFiles:f.files,indexed:f.indexed,sample:f.sample});
  expect(await service.reference({...config(),playbackDeadlineAt:Date.now()+10500},hint,'movie','tt1')).toBeNull();expect(await service.reference({...config(),torboxApiKey:'other-key'},hint,'movie','tt1')).toMatchObject({timeline});expect(f.files).toHaveBeenCalledTimes(2);
 });
 it('uses a stream addon matched by file hash even when its filename differs',async()=>{
  const fetcher=vi.fn<typeof fetch>(async()=>Response.json({streams:[{url:'https://stream.torbox.app/video',behaviorHints:{filename:'Other.Name.mkv',videoSize:SIZE,videoHash:HASH}},{url:'https://stream.torbox.app/wrong',behaviorHints:{filename:'Example.mkv',videoSize:SIZE+1,videoHash:'wrong'}}]}));
  const files=await findVideoFiles({...config(),torboxApiKey:undefined,streamAddons:['https://aio.example/private/manifest.json']},hint,'movie','tt1',{fetch:fetcher});expect(files).toHaveLength(1);expect(files[0]?.source).toBe('stream-addon');
  expect(matchesFile({name:'Another.mkv',size:SIZE,hash:HASH},hint)).toBe(true);
 });
 it.each(['Rick.and.Morty.S05E02.REMUX-FraMeSToR','Rick.and.Morty.S05E02.REMUX-FraMeSToR.mkv'])('matches an extensionless usenet stream to the player filename %s',async filename=>{
  // AIOStreams names usenet releases without an extension until the file is resolved.
  const streams=[{url:'https://aio.example/play/1',behaviorHints:{filename:'Rick.and.Morty.S05E02.REMUX-FraMeSToR',videoSize:SIZE}},{url:'https://aio.example/play/2',behaviorHints:{filename:'Rick.and.Morty.S05E02.WEB-DL-NTb',videoSize:SIZE}}];
  const fetcher=vi.fn<typeof fetch>(async()=>Response.json({streams}));
  const files=await findVideoFiles({...config(),torboxApiKey:undefined,streamAddons:['https://aio.example/private/manifest.json']},{filename,videoSize:SIZE},'series','tt2861424:5:2',{fetch:fetcher});
  expect(files.map(f=>f.url)).toEqual(['https://aio.example/play/1']);
 });
 it('validates connections through read-only endpoints and rejects non-stream manifests',async()=>{
  const fetcher=vi.fn<typeof fetch>(async url=>String(url).endsWith('/user/me')?Response.json({success:true,data:{id:1}}):Response.json({resources:['subtitles']}));
  const result=await validateTimingConnections({...config(),streamAddons:['https://aio.example/manifest.json']},fetcher);expect(result.map(r=>r.valid)).toEqual([true,false]);expect(fetcher.mock.calls.every(([,init])=>!init?.method||init.method==='GET')).toBe(true);
 });
 it('never inherits operator TorBox credentials into another personal install',()=>{
  const applied=applyUserConfig(config(),validateUserConfig({}));expect(applied.torboxApiKey).toBeUndefined();expect(applied.streamAddons).toEqual([]);
  expect(()=>validateUserConfig({streamAddons:['http://127.0.0.1/manifest.json']})).toThrow();
 });
});

it('lets the first Stremio list use the second request’s fingerprint without mixing installations',async()=>{
 const {PlaybackHints}=await import('../src/video-sync/context.js');const hints=new PlaybackHints();
 const first=hints.observe('install-a|movie|tt1',{},100);
 await hints.observe('install-b|movie|tt1',{videoHash:'otherhash'});
 await hints.observe('install-a|movie|tt1',hint);
 expect(await first).toEqual(hint);
 expect(await hints.observe('install-c|movie|tt1',{},1)).toEqual({});
});

it('ignores MP4/PGS clear packets when sampling dialogue timings',async()=>{
 const {packetOnsets}=await import('../src/video-sync/probe.js');
 expect(packetOnsets('10.0,1.0,20\n11.0,1.0,2\n','mov_text')).toEqual([10]);
 expect(packetOnsets('10.0,N/A,1500\n12.0,N/A,32\n','hdmv_pgs_subtitle')).toEqual([10]);
});

it('uses a TorBox account match without waiting for an unavailable streaming addon',async()=>{
 const fetcher=vi.fn<typeof fetch>(async url=>{
  const path=new URL(String(url)).pathname;
  if(path.includes('/torrents/mylist'))return Response.json({success:true,data:[{id:10,files:[{id:2,short_name:'Example.mkv',size:SIZE,opensubtitles_hash:HASH}]}]});
  if(path.includes('/mylist'))return Response.json({success:true,data:[]});
  if(path.includes('/requestdl'))return Response.json({success:true,data:'https://cdn.torbox.app/file'});
  throw Error('Streaming addon unavailable');
 });
 const files=await findVideoFiles({...config(),streamAddons:['https://unavailable.example/manifest.json']},hint,'movie','tt1',{fetch:fetcher});
 expect(files[0]?.source).toBe('torbox');// Only its manifest is checked (is it AIOStreams?, asked beside TorBox); its stream list is not asked.
 expect(fetcher.mock.calls.some(([u])=>String(u).includes('unavailable.example/stream/'))).toBe(false);
});

it('reads a large TorBox account in pages of 200, halving a page that is still too large',async()=>{
 const asked:string[]=[];
 const fetcher=vi.fn<typeof fetch>(async url=>{
  const u=new URL(String(url));
  if(!u.pathname.includes('/mylist'))return Response.json({success:true,data:'https://cdn.torbox.app/file'});
  const limit=Number(u.searchParams.get('limit')),offset=Number(u.searchParams.get('offset'));
  if(!u.pathname.includes('/torrents/'))return Response.json({success:true,data:[]});
  asked.push(limit+'@'+offset);
  // Items 200-399 carry huge season packs: a page of 200 or 100 there is over the cap.
  if(offset>=200&&offset<400&&limit>50)throw Error('Remote response too large');
  const total=450,rows=Array.from({length:Math.max(0,Math.min(limit,total-offset))},(_,i)=>({id:offset+i+1,files:[{id:1,short_name:offset+i===420?'Example.mkv':'Other.'+(offset+i)+'.mkv',size:SIZE,opensubtitles_hash:offset+i===420?HASH:undefined}]}));
  return Response.json({success:true,data:rows});
 });
 const files=await findVideoFiles({...config(),torboxApiKey:'large-account-paging-key',streamAddons:[]},hint,'movie','tt1',{fetch:fetcher});
 expect(files[0]?.source).toBe('torbox');
 // Pages after the first are read three at a time (2026-12-08); a page too large is read as halves, down to 50 here.
 expect(asked[0]).toBe('200@0');
 expect([...asked].sort()).toEqual(['100@200','100@300','200@0','200@200','200@400','200@600','50@200','50@250','50@300','50@350']);
});

it('retains real indexed cue durations across shared-cache restarts and omits inferred durations',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'subsyncer-intervals-'));
 try{
  for(const known of [true,false]){
   const f=fixture();
   const indexed=async()=>[{...(await f.indexed())[0]!,durationsKnown:known}];
   const options={cacheDir:join(dir,String(known)),reader:f.reader,findFiles:f.files,indexed,sample:f.sample};
   const result=await new VideoTimingService(options).reference(config(),hint,'movie','tt1');
   expect(result?.cues).toEqual(known?timeline.map(start=>({start,end:start+1})):undefined);
   const cached=await new VideoTimingService(options).reference(config(),hint,'movie','tt1');
   expect(cached).toEqual(result);expect(f.files).toHaveBeenCalledTimes(1);
  }
 }finally{await rm(dir,{recursive:true,force:true});}
});

it('prepares a cold filename/size request and extracts timing without a second player request',async()=>{
 const f=fixture(),service=new VideoTimingService({reader:f.reader,findFiles:f.files,indexed:f.indexed,sample:f.sample});
 const input={filename:'Example.mkv',videoSize:SIZE};
 const [a,b]=await Promise.all([service.prepare(config(),input,'movie','tt1'),service.prepare(config(),input,'movie','tt1')]);
 expect(a).toMatchObject({extras:{videoHash:HASH,videoSize:SIZE},reference:{timeline},status:'ready'});
 expect(b).toEqual(a);expect(f.read).toHaveBeenCalledTimes(4);
 const next=await service.prepare(config(),input,'movie','tt1');expect(next.status).toBe('ready');expect(f.read).toHaveBeenCalledTimes(4);
});

it('does not infer a fingerprint from a different filename with an identical size',async()=>{
 const f=fixture(),service=new VideoTimingService({reader:f.reader,findFiles:f.files,indexed:f.indexed,sample:f.sample});
 const result=await service.prepare(config(),{filename:'Other.mkv',videoSize:SIZE},'movie','tt1');
 expect(result.status).toBe('unavailable');expect(result.extras.videoHash).toBeUndefined();expect(f.read).not.toHaveBeenCalled();
});

it('waits for a seven-second embedded probe on the first request',async()=>{
 vi.useFakeTimers();
 try{
  const f=fixture();f.indexed.mockImplementation(async()=>{await new Promise(r=>setTimeout(r,7000));return [{order:0,codec:'S_TEXT/UTF8',language:'eng',forced:false,durationSeconds:800,cues:timeline.map(t=>({start:t*1000,end:t*1000+1000,text:''}))}];});
  const service=new VideoTimingService({reader:f.reader,findFiles:f.files,indexed:f.indexed,sample:f.sample});
  let finished=false;const result=service.prepare(config(),hint,'movie','tt1').then(r=>{finished=true;return r;});
  await vi.advanceTimersByTimeAsync(6500);expect(finished).toBe(false);
  await vi.advanceTimersByTimeAsync(500);expect((await result).status).toBe('ready');
 }finally{vi.useRealTimers();}
});

it('uses stream addon links only when they are TorBox or the addon itself, never other hosts or debrid',async()=>{
 const addonConfig={...config(),torboxApiKey:undefined,streamAddons:['https://http-addon.example/manifest.json']};
 const fetcher=vi.fn<typeof fetch>(async()=>Response.json({streams:[
  {name:'HDHub',description:'[FSL] [2 GB] Example.mkv',url:'https://cdn.example/signed-token',behaviorHints:{videoSize:SIZE}},
  {name:'HTTP',url:'http://cdn.example/Example.mp4'},
  {name:'Offcloud',url:'https://offcloud.com/Example.mkv',behaviorHints:{filename:'Example.mkv',videoSize:SIZE}},
  {name:'RD+',description:'Example.mkv',url:'https://http-addon.example/playback/rd',behaviorHints:{filename:'Example.mkv',videoSize:SIZE}},
  {name:'Other',url:'https://download.real-debrid.com/Example.mkv',behaviorHints:{filename:'Example.mkv',videoSize:SIZE}},
  {name:'TB',description:'[TB+] Example.mkv',url:'https://http-addon.example/playback/tb',behaviorHints:{filename:'Example.mkv',videoSize:SIZE}},
  {name:'TB direct',url:'https://store-1.tb-cdn.earth/Example.mp4',behaviorHints:{filename:'Example.mp4',videoSize:SIZE+1}}
 ]}));
 const mkv=await findVideoFiles(addonConfig,hint,'movie','tt1',{fetch:fetcher});expect(mkv).toHaveLength(1);expect(mkv[0]).toMatchObject({name:'Example.mkv',source:'stream-addon',url:'https://http-addon.example/playback/tb'});
 const mp4=await findVideoFiles(addonConfig,{filename:'Example.mp4',videoSize:SIZE+1},'movie','tt1',{fetch:fetcher});expect(mp4).toHaveLength(1);expect(mp4[0]).toMatchObject({url:'https://store-1.tb-cdn.earth/Example.mp4'});
 const played=await findVideoFiles({...addonConfig,playbackVideo:{url:'https://cdn.example/Example.mkv',name:'Example.mkv',size:SIZE,source:'stream-addon'}},hint,'movie','tt1',{fetch:fetcher});
 expect(played.map(file=>file.url)).toEqual(['https://http-addon.example/playback/tb']);
});
it('does not treat a PenguPlay sign-in video as the selected episode',async()=>{
 const files=await findVideoFiles({...config(),torboxApiKey:undefined,streamAddons:['https://pengu.example/manifest.json']},hint,'series','tt1:1:1',{fetch:async()=>Response.json({streams:[{name:'PenguPlay',title:'You must sign in',url:'https://pengu.example/signin.mp4',behaviorHints:{notWebReady:false}}]})});expect(files).toEqual([]);
});

it('fingerprints an MP4 candidate whose addon omits size before using embedded timing',async()=>{
 const f=fixture(),files=async()=>[{url:'https://addon.example/play/Example.mp4',name:'Example.mp4',size:0,source:'stream-addon' as const}];
 const service=new VideoTimingService({reader:f.reader,findFiles:files,indexed:f.indexed,sample:f.sample});
 const result=await service.prepare({...config(),torboxApiKey:undefined,streamAddons:['https://addon.example/manifest.json']},{filename:'Example.mp4',videoSize:SIZE},'movie','tt1');
 expect(result).toMatchObject({status:'ready',extras:{videoHash:HASH,videoSize:SIZE},reference:{timeline}});expect(f.read).toHaveBeenCalledTimes(4);
});

it('immediately reuses only the verified fingerprint, including a previously inferred file hash',async()=>{
 const f=fixture(),service=new VideoTimingService({reader:f.reader,findFiles:f.files,indexed:f.indexed,sample:f.sample});
 const input={filename:'Example.mkv',videoSize:SIZE};
 await service.prepare(config(),input,'movie','tt1');
 expect(service.cached(config(),hint,'movie','tt1')).toMatchObject({status:'ready',reference:{timeline}});
 expect(service.cached(config(),input,'movie','tt1')).toMatchObject({extras:{videoHash:HASH},status:'ready'});
 expect(service.cached(config(),{...hint,videoHash:'0'.repeat(16)},'movie','tt1')).toBeNull();
 expect(service.cached(config(),{...input,filename:'Other.mkv'},'movie','tt1')).toBeNull();
 expect(service.cached({...config(),torboxApiKey:'other-account'},input,'movie','tt1')).toBeNull();
 expect(f.read).toHaveBeenCalledTimes(4);
});

it('uses a cold video reference that finishes after the old ten-second cutoff',async()=>{
 const {beforeDeadline}=await import('../src/search-readiness.js');
 const {videoTimingDeadline}=await import('../src/playback-budget.js');
 vi.useFakeTimers();
 try {
  const f=fixture(),tracks=await f.indexed();f.indexed.mockClear();
  f.indexed.mockImplementation(async()=>{await new Promise(r=>setTimeout(r,12000));return tracks;});
  const service=new VideoTimingService({reader:f.reader,findFiles:f.files,indexed:f.indexed,sample:f.sample});
  const started=Date.now();let finished=false;
  const task=beforeDeadline(service.prepare(config(),hint,'movie','tt1'),videoTimingDeadline(started+22000,8),()=>({extras:hint,reference:null,status:'timeout' as const})).then(value=>{finished=true;return value;});
  await vi.advanceTimersByTimeAsync(10000);expect(finished).toBe(false);
  await vi.advanceTimersByTimeAsync(2000);expect(await task).toMatchObject({status:'ready',reference:{timeline}});
  expect(f.files).toHaveBeenCalledTimes(1);
 } finally {vi.useRealTimers();}
});

it('keeps probing beyond the response wait and exposes completed timing immediately on retry',async()=>{
 const {beforeDeadline}=await import('../src/search-readiness.js');
 const {videoTimingDeadline}=await import('../src/playback-budget.js');
 vi.useFakeTimers();
 try {
  const f=fixture(),tracks=await f.indexed();f.indexed.mockClear();
  f.indexed.mockImplementation(async()=>{await new Promise(r=>setTimeout(r,17000));return tracks;});
  const service=new VideoTimingService({reader:f.reader,findFiles:f.files,indexed:f.indexed,sample:f.sample});
  const started=Date.now();
  const task=beforeDeadline(service.prepare(config(),hint,'movie','tt1'),videoTimingDeadline(started+22000,8),()=>({extras:hint,reference:null,status:'timeout' as const}));
  await vi.advanceTimersByTimeAsync(14500);expect(await task).toMatchObject({status:'timeout',reference:null});
  expect(service.cached(config(),hint,'movie','tt1')).toBeNull();
  await vi.advanceTimersByTimeAsync(2500);
  expect(service.cached(config(),hint,'movie','tt1')).toMatchObject({status:'ready',reference:{timeline}});
  expect(await service.prepare(config(),hint,'movie','tt1')).toMatchObject({status:'ready'});
  expect(f.files).toHaveBeenCalledTimes(1);expect(f.indexed).toHaveBeenCalledTimes(1);
 } finally {vi.useRealTimers();}
});

it('persists distinct usable embedded tracks in one index read, excluding forced tracks and duplicate timings',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'subsyncer-tracks-'));
 try{
  const f=fixture(),base=(await f.indexed())[0]!;
  const alternate={...base,order:1,language:'rus',durationsKnown:true,cues:base.cues.map(c=>({...c,start:c.start+250,end:c.end+250}))};
  const indexed=vi.fn(async()=>[{...base,durationsKnown:true},alternate,{...base,order:2,durationsKnown:true},{...alternate,order:3,name:'Forced'}]);
  const service=new VideoTimingService({reader:f.reader,findFiles:f.files,indexed,sample:f.sample,cacheDir:dir});
  const first=await service.reference(config(),hint,'movie','tt1');
  expect(first?.alternatives).toHaveLength(1);expect(first?.alternatives?.[0]?.timeline[0]).toBeCloseTo(timeline[0]!+.25);
  expect(indexed).toHaveBeenCalledTimes(1);expect(f.read).toHaveBeenCalledTimes(2);
  const restart=new VideoTimingService({cacheDir:dir,findFiles:async()=>{throw Error('No new video request expected');}});
  expect(await restart.reference(config(),hint,'movie','tt1')).toEqual(first);
 }finally{await rm(dir,{recursive:true,force:true});}
});

it('fingerprints the exact bridge-selected video when the player supplies only an episode ID',async()=>{
 const f=fixture();f.files.mockResolvedValue([{url:'https://cdn.torbox.app/private-link',name:'',size:0,source:'torbox'}]);
 const service=new VideoTimingService({reader:f.reader,findFiles:f.files,indexed:f.indexed,sample:f.sample});
 const result=await service.prepare({...config(),playbackVideo:{url:'https://cdn.torbox.app/private-link',name:'',size:0,source:'stream-addon'}},{},'series','tt1:1:1');
 expect(result).toMatchObject({status:'ready',extras:{videoHash:HASH,videoSize:SIZE},reference:{timeline,source:'embedded'}});
 expect(f.indexed).toHaveBeenCalledTimes(1);
});

describe('unindexed high-bitrate files',()=>{
 it('estimates sample bytes from the file bitrate',async()=>{
  const {estimateSampleBytes}=await import('../src/video-sync/probe.js');
  // 36.5 GB over 113 minutes is ~5.4 MB/s; six 20-second windows plus 25% read-ahead ~ 808 MB.
  expect(Math.round(estimateSampleBytes(36_457_272_696,113*60)/1e6)).toBe(807);
  expect(estimateSampleBytes(1_500_000_000,6000)).toBeLessThan(32*1024*1024*2);
 });
 it('fails fast when sampling cannot fit the request budget, then fills the shared cache in the background once',async()=>{
  const f=fixture();f.indexed.mockResolvedValue([]);
  const reader=()=>({read:f.read,close:f.close,bytesRead:131072,remainingBytes:32*1024*1024-131072}) as unknown as VideoReader;
  const timeline=Array.from({length:80},(_,i)=>60+i*40);
  let calls=0;
  f.sample.mockImplementation((async(_r:unknown,_u:string,_s:number,_d:number,options?:{budgetBytes?:number;onBudget?:(e:number,d:number)=>void})=>{
   calls++;
   if(options?.budgetBytes!==undefined){options.onBudget?.(800_000_000,6780);return null;}
   return timeline;
  }) as never);
  const report=vi.fn(),started=Date.now();
  const service=new VideoTimingService({reader,findFiles:f.files,indexed:f.indexed,sample:f.sample,onDiagnostic:report,backgroundSampling:true});
  expect(await service.reference(config(),hint,'movie','tt1')).toBeNull();
  expect(Date.now()-started).toBeLessThan(1000);
  expect(report).toHaveBeenCalledWith(expect.objectContaining({event:'video_timing_failure',stage:'sample',code:'sample_budget'}));
  await vi.waitFor(()=>expect(report).toHaveBeenCalledWith(expect.objectContaining({event:'video_timing_ready',stage:'sample',background:true})));
  expect(service.peek(config(),hint,'movie','tt1')).toMatchObject({timeline,method:'sampled',source:'embedded'});
  // A second viewer is served from the shared cache: no new sampling at all.
  const before=calls;expect(await service.reference(config(),hint,'movie','tt1')).toMatchObject({timeline});expect(calls).toBe(before);
 });
 it('does not queue background reads when disabled, over the per-file cap, or after a recent failure',async()=>{
  const f=fixture();f.indexed.mockResolvedValue([]);
  const reader=()=>({read:f.read,close:f.close,bytesRead:131072,remainingBytes:1000}) as unknown as VideoReader;
  const sample=vi.fn((async(_r:unknown,_u:string,_s:number,_d:number,options?:{budgetBytes?:number;onBudget?:(e:number,d:number)=>void})=>{if(options?.budgetBytes!==undefined)options.onBudget?.(5*1024**3,6780);return null;}) as never);
  const report=vi.fn();
  await new VideoTimingService({reader,findFiles:f.files,indexed:f.indexed,sample,onDiagnostic:report,backgroundSampling:false}).reference(config(),hint,'movie','tt1');
  expect(sample).toHaveBeenCalledTimes(1);
  const capped=new VideoTimingService({reader,findFiles:f.files,indexed:f.indexed,sample,onDiagnostic:report,backgroundSampling:true});
  await capped.reference(config(),hint,'movie','tt1');
  expect(report).toHaveBeenCalledWith(expect.objectContaining({code:'read_budget',background:true}));
  expect(sample).toHaveBeenCalledTimes(2);
 });
});
