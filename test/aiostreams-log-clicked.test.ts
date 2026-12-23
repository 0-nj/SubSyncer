import {afterEach,describe,expect,it,vi} from 'vitest';
import {loadConfig} from '../src/config.js';
import {clickedFile,clickedNames,CLICK_WINDOW_MS,type LogRecord} from '../src/video-sync/aio-logs.js';
import {VideoTimingService} from '../src/video-sync/service.js';
import type {VideoReader} from '../src/video-sync/range.js';
import type {TitleInfo} from '../src/stream-match.js';
import {buildLabel} from '../src/label/label.js';
import type {Candidate} from '../src/types.js';

const NOW=Date.parse('2026-12-22T23:13:00Z');
const movie:TitleInfo={id:1,titles:[{title:'The Godfather'}],year:1972,seasons:[]};
const show:TitleInfo={id:2,titles:[{title:'Severance'}],year:2022,releaseYears:[2022,2025],seasons:[{n:1,count:9},{n:2,count:10}]};
const FILM='The Godfather (1972)  [1080p x265 10bit FS87 Joy].mkv',OTHER='The.Godfather.1972.2160p.UHD.BluRay.x265-hallowed.mkv';
let seq=0,login=0;
const chain=(at:number,name:string,backup=OTHER):LogRecord=>({seq:++seq,ts:at,line:JSON.stringify({module:'server',msg:'resolving failover chain',chain:[`${name} (debrid via TorBox, clicked)`,`${backup} (debrid via TorBox)`]})});
const succeeded=(at:number,name:string):LogRecord=>({seq:++seq,ts:at,line:JSON.stringify({module:'failover',msg:'failover succeeded on a lower-priority attempt',label:`${name} (debrid via TorBox)`})});
const ask=(answers:LogRecord[][],id='tt0068646',type='movie',info:TitleInfo|null=movie)=>{
 let n=0;const fetch=vi.fn(async(url:string)=>String(url).endsWith('/auth/login')
  ?new Response('{}',{status:200,headers:{'set-cookie':'aiostreams.session=abc; Path=/'}})
  :Response.json({data:{logs:answers[Math.min(n++,answers.length-1)]}}));
 return clickedFile(type,id,{fetch:fetch as unknown as typeof globalThis.fetch,config:{origin:'http://aiostreams:3000',user:'log'+(++login),pass:'x'},now:()=>NOW,info:async()=>info,retryMs:1});
};
afterEach(()=>{vi.unstubAllEnvs();});

describe('the file clicked in AIOStreams, for an app that names none',()=>{
 it('is the one file of the title clicked in the last minutes, however often its chain is logged',async()=>{
  expect(await ask([[chain(NOW-20_000,FILM),chain(NOW-18_000,FILM),chain(NOW-5_000,'Oppenheimer.2023.1080p.mkv')]])).toBe(FILM);
 });
 it('the newest click wins when the viewer switched versions, back again too',async()=>{
  const third='The.Godfather.1972.720p.BluRay.x264.mkv';
  expect(await ask([[chain(NOW-20_000,FILM,third),chain(NOW-9_000,OTHER,third)]])).toBe(OTHER);
  expect(await ask([[chain(NOW-20_000,FILM,third),chain(NOW-9_000,OTHER,third),chain(NOW-4_000,FILM,third)]])).toBe(FILM);
  // the log can come newest first; another title clicked later does not count
  expect(await ask([[chain(NOW-20_000,FILM,third),chain(NOW-9_000,OTHER,third),chain(NOW-2_000,'Oppenheimer.2023.1080p.mkv')].reverse()])).toBe(OTHER);
 });
 it('ignores old clicks, other titles and unknown titles',async()=>{
  expect(clickedNames([chain(NOW-CLICK_WINDOW_MS-1,FILM),chain(NOW+1000,FILM)],NOW)).toEqual([]);
  expect(await ask([[chain(NOW-5_000,'Oppenheimer.2023.1080p.mkv')]])).toBeUndefined();
  expect(await ask([[chain(NOW-5_000,FILM)]],'tt0068646','movie',null)).toBeUndefined();
  expect(await ask([[chain(NOW-5_000,FILM)]],'kitsu:12:3','series')).toBeUndefined();
 });
 it('needs the right episode',async()=>{
  const log=[[chain(NOW-9_000,'Severance.S02E04.1080p.WEB.h264.mkv')]];
  expect(await ask(log,'tt11280740:2:3','series',show)).toBeUndefined();
  expect(await ask(log,'tt11280740:2:4','series',show)).toBe('Severance.S02E04.1080p.WEB.h264.mkv');
 });
 it('names the file that played when the clicked one failed',async()=>{
  expect(await ask([[chain(NOW-20_000,FILM),succeeded(NOW-15_000,OTHER)]])).toBe(OTHER);
 });
 it('looks once more when the click is logged just after the request',async()=>{
  expect(await ask([[],[chain(NOW-10,FILM)]])).toBe(FILM);
 });
 it('gives nothing, and does not throw, when the log is refused or not set up',async()=>{
  const refused=(async()=>new Response('{}',{status:401})) as unknown as typeof globalThis.fetch;
  expect(await clickedFile('movie','tt0068646',{fetch:refused,config:{origin:'http://aiostreams:3000',user:'bad',pass:'x'},info:async()=>movie,retryMs:1})).toBeUndefined();
  expect(await clickedFile('movie','tt0068646',{info:async()=>movie})).toBeUndefined();
 });
});

describe('timing from the clicked file',()=>{
 const SIZE=6_000_000,block=(n:bigint)=>{const b=Buffer.alloc(65536);b.writeBigUInt64LE(n);return b;},HEAD=block(7n),TAIL=block(9n);
 const reader=()=>({read:async(from:number)=>({bytes:from===0?HEAD:TAIL,size:SIZE,url:'https://cdn.torbox.app/dl/1'}),close(){},bytesRead:131072}) as unknown as VideoReader;
 const indexed=vi.fn(async()=>[{order:0,codec:'S_TEXT/UTF8',language:'eng',forced:false,durationSeconds:800,cues:Array.from({length:70},(_,i)=>({start:(i*11+10)*1000,end:(i*11+11)*1000,text:''}))}]);
 const file=(name:string)=>({url:'https://cdn.torbox.app/dl/1',name,size:SIZE,source:'torbox' as const});
 let n=0;const config=()=>({...loadConfig({PUBLIC_MODE:'true',AUTO_SHIFT:'true'}),torboxApiKey:'clicked-key-'+(++n)+'-0000000000',installOwner:'owner'});
 it('finds it by that name, marks a guess, and prefers it to the TorBox guess',async()=>{
  const findFiles=vi.fn(async(_c:unknown,hint:{filename?:string})=>[file(hint.filename!)]);
  const service=new VideoTimingService({reader,indexed,findFiles:findFiles as any,clicked:async()=>FILM,guess:async()=>({file:file(OTHER),kind:'only',candidates:1}),sample:async()=>null});
  const r=await service.prepare(config(),{},'movie','tt0068646');
  expect(r.status).toBe('ready');expect(r.extras).toMatchObject({videoGuess:'log',filename:FILM,videoSize:SIZE});
 });
  it('a switch to another version is a new guess at once, and each list keeps its own file',async()=>{
  const block2=(name:string)=>({...file(name),url:'https://cdn.torbox.app/dl/'+encodeURIComponent(name)});
  const own=(url:string)=>({read:async(from:number)=>({bytes:from===0?HEAD:url.includes('hallowed')?TAIL:block(11n),size:SIZE,url}),close(){},bytesRead:131072}) as unknown as VideoReader;
  const service=new VideoTimingService({reader:own,indexed,findFiles:(async(_c:unknown,hint:{filename?:string})=>[block2(hint.filename!)]) as any,guess:async()=>null,sample:async()=>null});
  const c=config(),ask=async(clickedFile:string)=>(await service.prepare(c,{clickedFile},'movie','tt0068646')).extras;
  const first=await ask(FILM),second=await ask(OTHER);
  expect([first.filename,second.filename]).toEqual([FILM,OTHER]);expect(first.videoHash).not.toBe(second.videoHash);
  expect(service.cached(c,{clickedFile:FILM},'movie','tt0068646')?.extras.filename).toBe(FILM);
  expect(service.cached(c,{clickedFile:OTHER},'movie','tt0068646')?.extras.filename).toBe(OTHER);
 });
 it('falls back to the TorBox guess, and is never used without a personal install or when the app named the file',async()=>{
  const clicked=vi.fn(async()=>undefined),service=new VideoTimingService({reader,indexed,findFiles:async()=>[file(OTHER)],clicked,guess:async()=>({file:file(OTHER),kind:'only',candidates:1}),sample:async()=>null});
  expect((await service.prepare(config(),{},'movie','tt0068646')).extras.videoGuess).toBe('only');expect(clicked).toHaveBeenCalledTimes(1);
  await service.prepare({...config(),installOwner:undefined},{},'movie','tt0068646');
  await service.prepare(config(),{filename:OTHER},'movie','tt0068646');
  expect(clicked).toHaveBeenCalledTimes(1);
 });
});

it('the label names AIOStreams instead of TorBox',()=>{
 const row={raw:{id:'1',url:'u',lang:'ar',videoGuess:'log'},parsed:{},releaseText:'x',score:1,reasons:[],verification:{ok:true,timingSource:'embedded',timingAnchored:true,withinSecond:true,differentCut:false,agreement:.9,offset:0,rate:1}} as unknown as Candidate;
 expect(buildLabel(row,0,1,'en')).toContain('🟠 in sync (AIOStreams file guessed)');
 expect(buildLabel(row,0,1,'ar')).toContain('ملف AIOStreams مُخمَّن');
});
