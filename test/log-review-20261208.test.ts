import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
// Fixes from the prod log review of 2026-12-08 (39 h after release 1b60b95).
const state=vi.hoisted(()=>({range:'bytes 0-9/1000',body:Buffer.from('abcdefghij'),status:206,headers:{} as Record<string,string>}));
vi.mock('node:dns/promises',()=>({lookup:vi.fn(async()=>[{address:'8.8.8.8',family:4}])}));
vi.mock('node:https',async()=>{
 const {EventEmitter}=await import('node:events');const {Readable}=await import('node:stream');
 return {request:vi.fn((_url:unknown,_opts:any,callback:any)=>{
  const req=new EventEmitter() as any;
  req.end=()=>{const res=new Readable({read(){this.push(state.body);this.push(null);}}) as any;res.statusCode=state.status;res.headers={'content-range':state.range,...state.headers};callback(res);};return req;
 })};
});
vi.mock('node:http',async()=>({request:(await import('node:https')).request}));
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {VideoReader,clearVideoReadCache} from '../src/video-sync/range.js';
import {timingFailure} from '../src/video-sync/diagnostics.js';
import {filenameYearConflict} from '../src/video-year.js';
import {adScore,stripAds} from '../src/shift/ads.js';
import {AdMemory,resetAdMemory} from '../src/shift/ad-memory.js';

const AIO='https://aio.example/api/v1/usenet/stream/abcdefgh1234/Show.S01E01.mkv';
let reader:VideoReader|undefined;
beforeEach(()=>{clearVideoReadCache();state.range='bytes 0-9/1000';state.body=Buffer.from('abcdefghij');state.status=206;state.headers={};});
afterEach(()=>reader?.close());

describe('video ranges from proxies (AIOStreams answered 206 with a longer range: 64 refusals)',()=>{
 it('reads only the asked bytes of a longer range that starts where asked',async()=>{
  reader=new VideoReader(AIO,['https://aio.example'],1024,5000,[],undefined,['https://aio.example']);
  const got=await reader.read(0,2);
  expect(got.bytes.toString()).toBe('abc');expect(got.size).toBe(1000);expect(reader.bytesRead).toBe(3);
 });
 it('still refuses a range starting elsewhere, and says what the header was',async()=>{
  state.range='bytes 5-9/1000';
  reader=new VideoReader(AIO,['https://aio.example'],1024,5000,[],undefined,['https://aio.example']);
  const error=await reader.read(0,2).catch(e=>e);
  expect(timingFailure(error)).toMatchObject({code:'range_refused',status:206,detail:'content-range bytes 5-9/1000'});
 });
 it('names an unknown total instead of refusing silently',async()=>{
  state.range='bytes 0-9/*';
  reader=new VideoReader(AIO,['https://aio.example'],1024,5000,[],undefined,['https://aio.example']);
  const error=await reader.read(0,2).catch(e=>e);
  expect(timingFailure(error).detail).toBe('content-range bytes 0-9/* (unreadable)');
 });
 it('keeps the headers of a bodyless CDN 400 (TorBox enam: 441 refusals with no reason)',async()=>{
  state.status=400;state.range='';state.headers={'content-type':'text/html','server':'nginx'};
  reader=new VideoReader('https://cdn.torbox.app/file');
  const error=await reader.read(0,2).catch(e=>e);
  expect(timingFailure(error)).toMatchObject({code:'range_refused',status:400,detail:'type text/html, server nginx'});
 });
});

describe('year of the playing file',()=>{
 it('accepts a file named exactly as the title with a nearby home-country year',()=>{
  expect(filenameYearConflict('Ramayana.The.Legend.of.Prince.Rama.1993.1080p.BluRay.mkv','1997','Ramayana: The Legend of Prince Rama')).toBeUndefined();
 });
 it('still flags another film or a far year',()=>{
  expect(filenameYearConflict('Avengers.Doomsday.2026.1080p.mkv','2019','Avengers: Endgame')).toBe(2026);
  expect(filenameYearConflict('Dune.1984.1080p.mkv','2021','Dune')).toBe(1984);
 });
});

const srt=(cues:Array<[number,string]>)=>cues.map(([s,t],i)=>{const f=(x:number)=>`00:${String(Math.floor(x/60)).padStart(2,'0')}:${String(x%60).padStart(2,'0')},000`;return `${i+1}\n${f(s)} --> ${f(s+1)}\n${t}\n`;}).join('\n');
const middle=(from:number,n:number)=>Array.from({length:n},(_,i)=>[from+i*4,`هذا سطر حوار رقم ${i}.`] as [number,string]);

describe('credit rules (lines prod removed that are speech, lyrics or on-screen text)',()=>{
 let memory:AdMemory;
 beforeEach(()=>{memory=resetAdMemory();});
 it('keeps a speaker line under a credit heading',()=>{
  const out=stripAds(srt([[1,'تمت الترجمة بواسطة:'],[3,'(كريس) ما هذا'],...middle(10,200)])).content;
  expect(out).toContain('ما هذا');expect(out).not.toContain('تمت الترجمة بواسطة');
 });
 it('keeps end-song lyrics beside a removed site line',()=>{
  const cues=[...middle(10,200),[900,'www.example-subs.com\n♪ ستكون هناك مواجهة ♪'] as [number,string]];
  const out=stripAds(srt(cues)).content;
  expect(out).toContain('♪ ستكون هناك مواجهة ♪');expect(out).not.toContain('example-subs');
 });
 it('mid-file, a learned line in another alphabet needs a sign of its own',()=>{
  for(let i=0;i<8;i++)memory.learn(`tt${9100+i}`,['WEATHER MAKER',`own${i}x`],['WEATHER MAKER']);
  for(let i=0;i<400;i++)memory.learn(`tt${9500+i}`,['Unrelated line',`other${i}x`],['Unrelated line']);
  expect(adScore('WEATHER MAKER',{edge:false,script:'arabic'}).score).toBeLessThan(3);
  expect(adScore('WEATHER MAKER',{edge:true,script:'arabic'}).score).toBeGreaterThanOrEqual(3);
 });
});

describe('cold TorBox CDN servers (400 on the first read of a file, 206 a second later)',()=>{
 it('waits and reads again on a TorBox CDN host',async()=>{
  const {request}=await import('node:https') as any;
  let calls=0;const statuses=[400,206];
  request.mockImplementation((_url:unknown,_opts:any,callback:any)=>{
   const req=new EventEmitter() as any;
   req.end=()=>{const status=statuses[Math.min(calls++,statuses.length-1)]!;const res=new Readable({read(){this.push(status===206?Buffer.from('abc'):Buffer.alloc(0));this.push(null);}}) as any;res.statusCode=status;res.headers=status===206?{'content-range':'bytes 0-2/1000'}:{};callback(res);};return req;
  });
  const events:any[]=[];
  reader=new VideoReader('https://nexus-1.enam.tb-cdn.io/dl/file',[],1024,10000,['https://nexus-1.enam.tb-cdn.io'],e=>events.push(e));
  const got=await reader.read(0,2);
  expect(got.bytes.toString()).toBe('abc');expect(calls).toBe(2);
  expect(events).toContainEqual(expect.objectContaining({event:'video_timing_retry',status:400,host:'nexus-1.enam.tb-cdn.io'}));
  // A server that keeps refusing is given up after two waits.
  reader.close();clearVideoReadCache();calls=0;statuses.splice(0,2,400,400);
  reader=new VideoReader('https://nexus-1.enam.tb-cdn.io/dl/file',[],1024,10000,['https://nexus-1.enam.tb-cdn.io']);
  await expect(reader.read(0,2)).rejects.toThrow('refused');expect(calls).toBe(3);
  // Any other host: a 400 is final at once.
  reader.close();clearVideoReadCache();calls=0;
  reader=new VideoReader('https://cdn.torbox.app/file');
  await expect(reader.read(0,2)).rejects.toThrow('refused');expect(calls).toBe(1);
 },15000);
});

describe('StremThru Torz rows and regional TorBox CDNs',()=>{
 const TORZ='https://stremthru.example/stremio/torz/eyJzdG9yZXMiOlt7ImMiOiJ0YiJ9XX0=/_/strem/tt1/tb/'+'a'.repeat(40)+'/0/Show.mkv';
 it('recognises only the Torz TorBox link shape',async()=>{
  const {isStremThruTorBoxLink,isTorBoxVideo}=await import('../src/video-sync/range.js');
  expect(isStremThruTorBoxLink(new URL(TORZ))).toBe(true);
  expect(isStremThruTorBoxLink(new URL(TORZ.replace('/tb/','/rd/')))).toBe(false);
  expect(isStremThruTorBoxLink(new URL(TORZ.replace('https:','http:')))).toBe(false);
  expect(isStremThruTorBoxLink(new URL(TORZ+'?x=1'))).toBe(false);
  for(const host of ['nexus-1.enam.tb-cdn.io','store-2.ceur.tb-cdn.st','store-3.japn.tb-cdn.pw','nexus.erth.tb-cdn.earth'])expect(isTorBoxVideo(new URL('https://'+host+'/dl/f'))).toBe(true);
  expect(isTorBoxVideo(new URL('https://tb-cdn.io.evil.example/dl/f'))).toBe(false);
 });
 function redirecting(to:string){
  return async()=>{const {request}=await import('node:https') as any;
   request.mockImplementation((url:any,_opts:any,callback:any)=>{
    const req=new EventEmitter() as any;const host=new URL(String(url)).hostname;
    req.end=()=>{const hop=host==='stremthru.example';const res=new Readable({read(){if(!hop)this.push(Buffer.from('abc'));this.push(null);}}) as any;
     res.statusCode=hop?302:206;res.headers=hop?{location:to}:{'content-range':'bytes 0-2/1000'};callback(res);};return req;
   });};
 }
 it('follows a Torz row to TorBox and reads it',async()=>{
  await redirecting('https://nexus-1.enam.tb-cdn.io/dl/file')();
  reader=new VideoReader(TORZ,['https://aio.example'],1024,5000);
  expect((await reader.read(0,2)).bytes.toString()).toBe('abc');
 });
 it('refuses a Torz row that leads anywhere else',async()=>{
  await redirecting('https://elsewhere.example/file')();
  reader=new VideoReader(TORZ,['https://aio.example'],1024,5000);
  expect(timingFailure(await reader.read(0,2).catch(e=>e))).toMatchObject({code:'not_torbox'});
 });
});
