import {afterEach,describe,expect,it,vi} from 'vitest';
// "do these" of 2026-12-08: background re-checks and TorBox list pages read in parallel.
import {loadConfig} from '../src/config.js';
import {VideoTimingService} from '../src/video-sync/service.js';
import {findVideoFiles} from '../src/video-sync/sources.js';
import {videoHash,type VideoReader} from '../src/video-sync/range.js';

const head=Buffer.alloc(65536),tail=Buffer.alloc(65536),size=1000000;
const hint={filename:'Example.mkv',videoSize:size,videoHash:videoHash(size,head,tail)};
const timeline=Array.from({length:70},(_,i)=>10+i*11);
let n=0;
const config=()=>({...loadConfig({PUBLIC_MODE:'true',AUTO_SHIFT:'true'}),torboxApiKey:'speedup-key-'+(++n)+'-0000000000'});
afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers();});

describe('background re-checks (the played file reached TorBox 4-11 minutes after play)',()=>{
 function fixture(){
  const files=vi.fn(async():Promise<any[]>=>[]);
  const read=vi.fn(async(from:number)=>({bytes:from===0?head:tail,size,url:'https://cdn.torbox.app/v'}));
  const reader=()=>({read,close:vi.fn(),bytesRead:131072}) as unknown as VideoReader;
  const indexed=vi.fn(async()=>[{order:0,codec:'S_TEXT/UTF8',language:'en',forced:false,durationsKnown:true,durationSeconds:800,cues:timeline.map(t=>({start:t*1000,end:t*1000+1000,text:''}))}]);
  return {files,reader,indexed,sample:vi.fn(async()=>null)};
 }
 const found=[{name:hint.filename,size,url:'https://cdn.torbox.app/v',source:'torbox' as const}];
 it('keeps the file found by a later look, so the next request has timing at once',async()=>{
  vi.useFakeTimers();const f=fixture(),report=vi.fn(),c=config();
  const s=new VideoTimingService({findFiles:f.files,reader:f.reader,indexed:f.indexed,sample:f.sample,onDiagnostic:report,recheckDelaysMs:[30000,60000]});
  const first=s.reference(c,hint,'movie','tt1');await vi.advanceTimersByTimeAsync(11000);expect(await first).toBeNull();
  // first background look: still nothing; the second finds it
  await vi.advanceTimersByTimeAsync(30000+21000);
  f.files.mockResolvedValue(found);
  await vi.advanceTimersByTimeAsync(60000+2000);
  expect(report).toHaveBeenCalledWith(expect.objectContaining({operation:'recheck',attempt:2,candidates:1,background:true}));
  const calls=f.files.mock.calls.length;
  expect(await s.reference(c,hint,'movie','tt1')).toMatchObject({timeline});
  expect(f.files.mock.calls.length).toBe(calls);
 });
 it('one chain per install and file; none when re-checks are off',async()=>{
  vi.useFakeTimers();const f=fixture(),report=vi.fn(),c=config();
  const s=new VideoTimingService({findFiles:f.files,onDiagnostic:report,recheckDelaysMs:[30000]});
  await Promise.all([s.reference(c,hint,'movie','tt1'),vi.advanceTimersByTimeAsync(11000)]);
  await Promise.all([s.reference(c,hint,'movie','tt1'),vi.advanceTimersByTimeAsync(1000)]);
  await vi.advanceTimersByTimeAsync(60000);
  expect(report.mock.calls.filter(([e])=>e.operation==='recheck')).toHaveLength(1);
  const off=vi.fn(),t=new VideoTimingService({findFiles:fixture().files,onDiagnostic:off,recheckDelaysMs:[]});
  await Promise.all([t.reference(config(),hint,'movie','tt1'),vi.advanceTimersByTimeAsync(11000)]);
  await vi.advanceTimersByTimeAsync(60000);
  expect(off.mock.calls.filter(([e])=>e.operation==='recheck')).toHaveLength(0);
 });
});

describe('TorBox list pages',()=>{
 function account(total:number,tooLarge=new Set<string>()){
  const rows=Array.from({length:total},(_,i)=>({id:i+1,name:'Item.'+(i+1),created_at:'2026-11-01T00:00:00Z',files:[{id:1,short_name:'Item.'+(i+1)+'.mkv',size:1e9+i}]}));
  let open=0,most=0;const asked:string[]=[];
  const fetch=vi.fn(async(url:string)=>{
   const u=new URL(url);
   if(u.pathname.includes('/requestdl'))return Response.json({success:true,data:'https://cdn.torbox.app/dl/'+u.searchParams.get('torrent_id')});
   if(!u.pathname.includes('/torrents/'))return Response.json({success:true,data:[]});
   const offset=Number(u.searchParams.get('offset')),limit=Number(u.searchParams.get('limit'));asked.push(offset+'+'+limit);
   open++;most=Math.max(most,open);await new Promise(r=>setTimeout(r,20));open--;
   if(tooLarge.has(offset+'+'+limit))throw new Error('Remote response too large'); // what publicFetch throws past its cap
   return Response.json({success:true,data:rows.slice(offset,offset+limit)});
  });
  return {fetch:fetch as unknown as typeof globalThis.fetch,asked,most:()=>most};
 }
 it('reads pages after the first three at a time and finds a file deep in the list',async()=>{
  const a=account(650);
  const got=await findVideoFiles(config(),{filename:'Item.640.mkv',videoSize:1e9+639},'movie','tt1',{fetch:a.fetch,skipStreamLookup:true});
  expect(got.map(f=>f.name)).toEqual(['Item.640.mkv']);
  expect(a.asked).toEqual(['0+200','200+200','400+200','600+200']);
  expect(a.most()).toBe(3);
 });
 it('a small account is read with one page',async()=>{
  const a=account(120);
  await findVideoFiles(config(),{filename:'Item.5.mkv',videoSize:1e9+4},'movie','tt1',{fetch:a.fetch,skipStreamLookup:true});
  expect(a.asked).toEqual(['0+200']);
 });
 it('a page too large is read as two halves, in order',async()=>{
  const a=account(450,new Set(['200+200']));
  const got=await findVideoFiles(config(),{filename:'Item.390.mkv',videoSize:1e9+389},'movie','tt1',{fetch:a.fetch,skipStreamLookup:true});
  expect(got.map(f=>f.name)).toEqual(['Item.390.mkv']);
  expect(a.asked).toEqual(expect.arrayContaining(['200+200','200+100','300+100','400+200','600+200']));
 });
});
