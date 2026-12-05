import {mockNetwork} from './mock-network.js';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {mkdtempSync,readdirSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ExternalTimingService,withExternalTiming,type ExternalTimingReference} from '../src/external-timing.js';
import {inspectContent,withAlignment} from '../src/verify/fetch.js';
import {loadConfig} from '../src/config.js';
import {timingReady} from '../src/label/timing.js';
import {runPipeline} from '../src/pipeline.js';
import {parseShiftPath} from '../src/shift/route.js';
import type {RawSubtitle} from '../src/types.js';

let time=20,seed=47;
const cues=Array.from({length:300},()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;time+=4+seed/2**32*6;return {start:time,end:time+2};});
const stamp=(t:number)=>{const ms=Math.round(t*1000);return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');};
const srt=(shift=0,endExtra=0)=>cues.map((c,i)=>`${i+1}\n${stamp(c.start+shift)} --> ${stamp(c.end+shift+endExtra)}\nDialogue ${i} حوار المشهد`).join('\n\n');
const config=loadConfig({PUBLIC_MODE:'true',AUTO_SHIFT:'true'}),extras={videoHash:'0123456789abcdef',filename:'Example.2025.1080p.WEB-DL-GROUP.mkv'};
const embedded={timeline:cues.map(c=>c.start),cues,source:'embedded' as const,method:'mkv-index' as const,bytesRead:100};
const english:RawSubtitle={id:'en',lang:'en',url:'https://secret.example/private-key/file.srt',releaseName:'Example.2025.1080p.WEB-DL-GROUP'};
const dirs:string[]=[];
const fixture=()=>{const dir=mkdtempSync(join(tmpdir(),'english-ref-'));dirs.push(dir);return {dir,service:new ExternalTimingService(dir)};};
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});

describe('external English timing',()=>{
 it('normalizes a validated reference to embedded video timing and persists timing only',async()=>{
  const {service,dir}=fixture(),sources=vi.fn(async()=>[english]),load=vi.fn(async()=>inspectContent(Buffer.from(srt(5,.5))));
  const a=service.prepare('private-owner',config,extras,'movie','tt1',embedded,sources,load),b=service.prepare('private-owner',config,extras,'movie','tt1',embedded,sources,load);
  const [ref,duplicate]=await Promise.all([a,b]);expect(ref).toEqual(duplicate);expect(ref?.source).toBe('embedded');expect(ref?.timeline[0]).toBeCloseTo(cues[0]!.start,2);expect(load).toHaveBeenCalledTimes(1);
  const restart=new ExternalTimingService(dir);expect(restart.peek('private-owner',extras,'movie','tt1',embedded)).toEqual(ref);
  await restart.prepare('private-owner',config,extras,'movie','tt1',embedded,sources,load);expect(load).toHaveBeenCalledTimes(1);
  const saved=readdirSync(dir).map(f=>readFileSync(join(dir,f),'utf8')).join('');for(const secret of ['private-owner','private-key','https://','Dialogue','GROUP'])expect(saved).not.toContain(secret);
  expect(restart.peek('other-owner',extras,'movie','tt1')).toBeNull();expect(restart.peek('private-owner',{...extras,videoHash:'ffffffffffffffff'},'movie','tt1')).toBeNull();
 });

 it('prefers direct Arabic onset confirmation and retains the validated English bridge for unconfirmed results',async()=>{
  const {service}=fixture();const ref=await service.prepare('owner',config,extras,'movie','tt1',embedded,async()=>[english],async()=>inspectContent(Buffer.from(srt(5,.5))));
  const target=inspectContent(Buffer.from(srt(2,1))),primary={...withAlignment(target.verification,target.timeline,embedded.timeline,{matchTolerance:.5},true,target.cues,cues),timingAnchored:true,timingSource:'embedded' as const};
  expect(timingReady(primary,true)).toBe(true);
  expect(withExternalTiming(primary,target.timeline,target.cues,embedded,ref)).toBe(primary);
  const unconfirmed={...primary,groupConsistent:false};
  const checked=withExternalTiming(unconfirmed,target.timeline,target.cues,embedded,ref);expect(timingReady(checked,true)).toBe(true);expect(checked.offset).toBeCloseTo(-2,2);expect(checked.timingSource).toBe('embedded');
  const already={...checked,offset:0};expect(withExternalTiming(already,target.timeline,target.cues,embedded,ref)).toBe(already);
  expect(withExternalTiming({...primary,differentCut:true},target.timeline,target.cues,embedded,ref).differentCut).toBe(true);
  expect(withExternalTiming({...unconfirmed,offset:7},target.timeline,target.cues,embedded,ref).offset).toBe(7);
  expect(withExternalTiming(unconfirmed,target.timeline,target.cues,embedded,{...ref!,source:'hash'}).timingSource).toBe('hash');
 });

 it('requires an exact hash or specific release for fallback and rejects machine, forced, edition and episode mismatches',async()=>{
  const {service}=fixture(),load=vi.fn(async()=>inspectContent(Buffer.from(srt())));
  const prepare=(id:string,row:RawSubtitle,hint=extras)=>service.prepare('owner',config,hint,'movie',id,undefined,async()=>[row],load);
  expect((await prepare('tt1',{...english,moviehash:true,origin:'first-party' as const,releaseName:'Unknown'}))?.source).toBe('hash');
  expect((await prepare('tt2',english))?.source).toBe('release');
  const count=load.mock.calls.length;
  let index=100;
  for(const row of [{...english,releaseName:'Example.2025.1080p.WEB-DL-OTHER'}, {...english,machineTranslated:true}, {...english,releaseName:'Example.2025.1080p.WEB-DL-GROUP.FORCED'}, {...english,releaseName:'Example.2025.Extended.1080p.WEB-DL-GROUP'}]) {
   // Explicit extended edition is rejected when the stream explicitly says theatrical.
   const hint=row.releaseName?.includes('Extended')?{...extras,filename:'Example.2025.Theatrical.1080p.WEB-DL-GROUP.mkv'}:extras;
   expect(await prepare('tt'+index++,row,hint)).toBeNull();
  }
  expect(load).toHaveBeenCalledTimes(count);
  expect(await service.prepare('owner',config,extras,'series','tt1:1:2',undefined,async()=>[{...english,releaseName:'Example.S01E03.1080p.WEB-DL-GROUP',moviehash:true,origin:'first-party' as const}],load)).toBeNull();
 });

 it('upgrades a cached fallback against embedded timing without another search or download',async()=>{
  const {service}=fixture(),sources=vi.fn(async()=>[{...english,moviehash:true,origin:'first-party' as const}]),load=vi.fn(async()=>inspectContent(Buffer.from(srt(5))));
  expect((await service.prepare('owner',config,extras,'movie','tt1',undefined,sources,load))?.source).toBe('hash');
  expect(service.peek('owner',extras,'movie','tt1',embedded)?.source).toBe('hash');
  expect((await service.prepare('owner',config,extras,'movie','tt1',embedded,sources,load))?.source).toBe('embedded');
  expect(sources).toHaveBeenCalledTimes(1);expect(load).toHaveBeenCalledTimes(1);
 });

 it('does not validate a different cut or a short matching fragment against the video',async()=>{
  const {service}=fixture();const changed=cues.map((c,i)=>`${i+1}\n${stamp(c.start+(i<180?2:9))} --> ${stamp(c.end+(i<180?2:9))}\nDialogue`).join('\n\n');
  expect(await service.prepare('owner',config,extras,'movie','tt1',embedded,async()=>[english],async()=>inspectContent(Buffer.from(changed)))).toBeNull();
  const fragment=srt().split('\n\n').slice(0,80).join('\n\n');
  expect(await service.prepare('owner',config,extras,'movie','tt2',embedded,async()=>[english],async()=>inspectContent(Buffer.from(fragment)))).toBeNull();
 });

 it('removes a previously cached fallback when later video evidence disproves it',async()=>{
  const {service}=fixture();const changed=cues.map((c,i)=>`${i+1}\n${stamp(c.start+(i<180?2:9))} --> ${stamp(c.end+(i<180?2:9))}\nDialogue`).join('\n\n');
  expect((await service.prepare('owner',config,extras,'movie','tt1',undefined,async()=>[{...english,moviehash:true,origin:'first-party' as const}],async()=>inspectContent(Buffer.from(changed))))?.source).toBe('hash');
  expect(await service.prepare('owner',config,extras,'movie','tt1',embedded,async()=>[],async()=>{throw Error('No download expected');})).toBeNull();
  expect(service.peek('owner',extras,'movie','tt1')).toBeNull();
 });

 it('corrects regular Arabic results from a hash-matched English fallback without adding English menu rows',async()=>{
  const reference:ExternalTimingReference={timeline:embedded.timeline,cues,source:'hash'};
  mockNetwork(async()=>new Response(srt(3)));
  const result=await runPipeline([{id:'ar',lang:'ar',url:'https://cdn.example/arabic.srt'}],extras,{...config,publicUrl:'https://subs.example',langPref:['ar']},{externalTimingReference:reference});
  expect(result.subtitles).toHaveLength(1);expect(result.subtitles[0]!.lang).toBe('ara');expect(parseShiftPath(new URL(result.subtitles[0]!.url).pathname)?.offset).toBeCloseTo(-3,2);
 });
});

describe('English references for long anime and a deeper candidate list',()=>{
 it('takes "One Piece - 748" for One Piece S18E2 asked as kitsu:12:748, and still refuses another episode',async()=>{
  const {service}=fixture(),load=vi.fn(async(_row:RawSubtitle)=>inspectContent(Buffer.from(srt(5,.5))));
  const row=(id:string,releaseName:string):RawSubtitle=>({id,lang:'en',url:'https://subs.example/'+id+'.srt',releaseName});
  const anime={animeEpisode:748,filename:'[shincaps] One Piece - 748 (FujiTWO 1440x1080 MPEG2 AAC).ts'};
  const ref=await service.prepare('owner',config,anime,'series','tt0388629:18:2',embedded,async()=>[row('747','[shincaps] One Piece - 747'),row('748','[shincaps] One Piece - 748')],load);
  expect(ref).not.toBeNull();expect(load).toHaveBeenCalledTimes(1);expect(load.mock.calls[0]![0].id).toBe('748');
 });
 it('reaches a usable fifth-best subtitle after four that cannot match',async()=>{
  const {service}=fixture(),load=vi.fn(async(_row:RawSubtitle)=>inspectContent(Buffer.from(srt(5,.5))));
  const rows:RawSubtitle[]=[1,2,3,4].map(n=>({id:'dub'+n,lang:'en',url:'https://subs.example/'+n+'.srt',releaseName:'Example.2025.1080p.WEB-DL.DUBBED-GROUP'}));
  rows.push({...english,id:'good'});
  const ref=await service.prepare('owner',config,extras,'movie','tt1',embedded,async()=>rows,load);
  expect(ref).not.toBeNull();expect(load).toHaveBeenCalledTimes(1);expect(load.mock.calls[0]![0].id).toBe('good');
 });
});
