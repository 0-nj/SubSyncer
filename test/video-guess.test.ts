import {describe,it,expect,vi} from 'vitest';
import {loadConfig} from '../src/config.js';
import {guessTorBoxFile,RECENT_MS} from '../src/video-sync/guess.js';
import {VideoTimingService} from '../src/video-sync/service.js';
import {videoHash,type VideoReader} from '../src/video-sync/range.js';
import type {TitleInfo} from '../src/stream-match.js';
import {buildLabel} from '../src/label/label.js';
import type {Candidate} from '../src/types.js';

const NOW=Date.parse('2026-11-20T22:00:00Z');
let keyNo=0;
/** Each test its own key: the TorBox list is cached per key. */
const config=()=>({...loadConfig({PUBLIC_MODE:'true',AUTO_SHIFT:'true'}),torboxApiKey:'guess-key-'+(++keyNo)+'-0000000000'});
const movie:TitleInfo={id:1,titles:[{title:'Dune Part Two'}],year:2024,seasons:[]};
const show:TitleInfo={id:2,titles:[{title:'Severance'}],year:2022,releaseYears:[2022,2025],seasons:[{n:1,count:9},{n:2,count:10}]};
interface F {name:string;size:number;added?:number;container?:string}
function torbox(files:F[],later?:F[]){
 let lists=0;
 const fetch=vi.fn(async(url:string)=>{
  const u=new URL(url);
  if(u.pathname.includes('/requestdl'))return Response.json({success:true,data:'https://cdn.torbox.app/dl/'+u.searchParams.get('file_id')});
  if(!u.pathname.includes('/torrents/mylist'))return Response.json({success:true,data:[]});
  lists++;
  const rows=(later&&lists>1?later:files).map((f,i)=>({id:100+i,name:f.container??f.name,created_at:new Date(f.added??NOW-30*86400000).toISOString(),files:[{id:i+1,short_name:f.name,size:f.size}]}));
  return Response.json({success:true,data:rows});
 });
 return {fetch:fetch as unknown as typeof globalThis.fetch,calls:fetch};
}
const opts=(t:ReturnType<typeof torbox>,info:TitleInfo|null)=>({fetch:t.fetch,now:()=>NOW,info:async()=>info,retryMs:1});

describe('TorBox guess when the app names no file',()=>{
 it('size only: one file with exactly those bytes',async()=>{
  const t=torbox([{name:'Dune.Part.Two.2024.1080p.WEB-DL.mkv',size:5_000_000_123},{name:'Other.2020.1080p.mkv',size:4_000_000_000}]);
  const g=await guessTorBoxFile(config(),{videoSize:5_000_000_123},'movie','tt15239678',opts(t,movie));
  expect(g?.kind).toBe('size');expect(g?.file.name).toBe('Dune.Part.Two.2024.1080p.WEB-DL.mkv');
 });
 it('size only: the rounded GiB some players show is not a match',async()=>{
  const t=torbox([{name:'Dune.Part.Two.2024.1080p.WEB-DL.mkv',size:5*1024**3+12345}]);
  expect(await guessTorBoxFile(config(),{videoSize:5*1024**3},'movie','tt15239678',opts(t,movie))).toBeNull();
 });
 it('recent: the one file of this movie added minutes ago wins over an older copy',async()=>{
  const t=torbox([
   {name:'Dune.Part.Two.2024.2160p.BluRay.mkv',size:30e9,added:NOW-20*86400000},
   {name:'Dune.Part.Two.2024.1080p.WEB-DL.mkv',size:6e9,added:NOW-40000},
   {name:'Oppenheimer.2023.1080p.mkv',size:7e9,added:NOW-10000},
  ]);
  const g=await guessTorBoxFile(config(),{},'movie','tt15239678',opts(t,movie));
  expect(g?.kind).toBe('recent');expect(g?.file.name).toBe('Dune.Part.Two.2024.1080p.WEB-DL.mkv');expect(g?.candidates).toBe(2);
 });
 it('recent: two copies added close together are ambiguous',async()=>{
  const t=torbox([{name:'Dune.Part.Two.2024.2160p.BluRay.mkv',size:30e9,added:NOW-50000},{name:'Dune.Part.Two.2024.1080p.WEB-DL.mkv',size:6e9,added:NOW-40000}]);
  expect(await guessTorBoxFile(config(),{},'movie','tt15239678',opts(t,movie))).toBeNull();
 });
 it('recent: a file the play adds after the first look is found on the fresh list',async()=>{
  const old={name:'Dune.Part.Two.2024.2160p.BluRay.mkv',size:30e9,added:NOW-20*86400000};
  const t=torbox([old],[old,{name:'Dune.Part.Two.2024.1080p.WEB-DL.mkv',size:6e9,added:NOW-3000}]);
  const g=await guessTorBoxFile(config(),{},'movie','tt15239678',opts(t,movie));
  expect(g?.kind).toBe('recent');expect(g?.file.name).toContain('1080p');
 });
 it('only: the single file of this episode, however old; other episodes and shows do not count',async()=>{
  const t=torbox([
   {name:'Severance.S02E03.1080p.WEB.h264.mkv',size:2e9},
   {name:'Severance.S02E04.1080p.WEB.h264.mkv',size:2e9},
   {name:'Severance.S01E03.1080p.WEB.h264.mkv',size:2e9},
   {name:'The.Office.S02E03.mkv',size:1e9},
  ]);
  const g=await guessTorBoxFile(config(),{},'series','tt11280740:2:3',opts(t,show));
  expect(g?.kind).toBe('only');expect(g?.file.name).toBe('Severance.S02E03.1080p.WEB.h264.mkv');
 });
 it('only: a season-pack file named by its number takes the title from the torrent name',async()=>{
  const t=torbox([{name:'S02E03.mkv',size:2e9,container:'Severance.S02.1080p.WEB-DL'}]);
  expect((await guessTorBoxFile(config(),{},'series','tt11280740:2:3',opts(t,show)))?.kind).toBe('only');
  const numbered=torbox([{name:'03.mkv',size:2e9,container:'Severance.S02.1080p.WEB-DL'}]);
  expect((await guessTorBoxFile(config(),{},'series','tt11280740:2:3',opts(numbered,show)))?.kind).toBe('only');
  const otherShow=torbox([{name:'S02E03.mkv',size:2e9,container:'The.Office.S02.720p'}]);
  expect(await guessTorBoxFile(config(),{},'series','tt11280740:2:3',opts(otherShow,show))).toBeNull();
 });
 it('two old copies of the episode, a file with no episode number, or no TMDB names: no guess',async()=>{
  const two=torbox([{name:'Severance.S02E03.1080p.WEB.mkv',size:2e9},{name:'Severance.S02E03.2160p.WEB.mkv',size:8e9}]);
  expect(await guessTorBoxFile(config(),{},'series','tt11280740:2:3',opts(two,show))).toBeNull();
  const bare=torbox([{name:'Severance.2022.1080p.mkv',size:2e9}]);
  expect(await guessTorBoxFile(config(),{},'series','tt11280740:2:3',opts(bare,show))).toBeNull();
  const one=torbox([{name:'Dune.Part.Two.2024.1080p.WEB-DL.mkv',size:6e9}]);
  expect(await guessTorBoxFile(config(),{},'movie','tt15239678',opts(one,null))).toBeNull();
 });
 it('never guesses when the app sent a name or fingerprint, or without a TorBox key',async()=>{
  const t=torbox([{name:'Dune.Part.Two.2024.1080p.WEB-DL.mkv',size:6e9,added:NOW-1000}]);
  expect(await guessTorBoxFile(config(),{filename:'x.mkv'},'movie','tt15239678',opts(t,movie))).toBeNull();
  expect(await guessTorBoxFile(config(),{videoHash:'0123456789abcdef'},'movie','tt15239678',opts(t,movie))).toBeNull();
  expect(await guessTorBoxFile({...config(),torboxApiKey:undefined},{},'movie','tt15239678',opts(t,movie))).toBeNull();
  expect(t.calls).not.toHaveBeenCalled();
 });
 it('a file added just outside the recent window is "only", not "recent"',async()=>{
  const t=torbox([{name:'Dune.Part.Two.2024.1080p.WEB-DL.mkv',size:6e9,added:NOW-RECENT_MS-1000}]);
  expect((await guessTorBoxFile(config(),{},'movie','tt15239678',opts(t,movie)))?.kind).toBe('only');
 });
});

describe('timing service with a guessed file',()=>{
 const HEAD=Buffer.alloc(65536),TAIL=Buffer.alloc(65536),SIZE=6_000_000;HEAD.writeBigUInt64LE(7n);TAIL.writeBigUInt64LE(9n);
 const timeline=Array.from({length:70},(_,i)=>i*11+10);
 const reader=()=>({read:async(from:number)=>({bytes:from===0?HEAD:TAIL,size:SIZE,url:'https://cdn.torbox.app/dl/1'}),close(){},bytesRead:131072}) as unknown as VideoReader;
 const indexed=vi.fn(async()=>[{order:0,codec:'S_TEXT/UTF8',language:'eng',forced:false,durationSeconds:800,cues:timeline.map(t=>({start:t*1000,end:t*1000+1000,text:''}))}]);
 const file={url:'https://cdn.torbox.app/dl/1',name:'Dune.Part.Two.2024.1080p.WEB-DL.mkv',size:SIZE,source:'torbox' as const};
 it('fingerprints the guessed file, marks the extras as a guess and builds the reference',async()=>{
  const guess=vi.fn(async()=>({file,kind:'recent' as const,candidates:2}));
  const findFiles=vi.fn(async()=>[file]);
  const service=new VideoTimingService({reader,indexed,findFiles,guess,sample:async()=>null});
  const r=await service.prepare(config(),{},'movie','tt15239678');
  expect(r.status).toBe('ready');
  expect(r.extras).toMatchObject({videoGuess:'recent',filename:file.name,videoSize:SIZE,videoHash:videoHash(SIZE,HEAD,TAIL)});
 });
 it('no guess: answers at once and does not ask again for two minutes',async()=>{
  const guess=vi.fn(async()=>null);
  const service=new VideoTimingService({reader,indexed,guess,waitMs:5000});
  const c=config(),started=Date.now();
  expect((await service.prepare(c,{},'movie','tt15239678')).status).toBe('unavailable');
  expect(Date.now()-started).toBeLessThan(1000);
  await service.prepare(c,{},'movie','tt15239678');
  expect(guess).toHaveBeenCalledTimes(1);
 });
});

describe('label for a row timed from a guessed file',()=>{
 const row=(guess:boolean):Candidate=>({raw:{id:'1',url:'u',lang:'ar',...(guess?{videoGuess:true}:{})},parsed:{},releaseText:'x',score:1,reasons:[],
  verification:{ok:true,timingSource:'embedded',timingAnchored:true,withinSecond:true,differentCut:false,agreement:.9,offset:0,rate:1}} as unknown as Candidate);
 it('orange and says it is a guess, in both languages',()=>{
  expect(buildLabel(row(false),0,1,'en')).toContain('🟢');
  expect(buildLabel(row(true),0,1,'en')).toContain('🟠 in sync (TorBox file guessed)');
  expect(buildLabel(row(true),0,1,'ar')).toContain('ملف TorBox مُخمَّن');
 });
});
