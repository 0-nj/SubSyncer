import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
// Prod logs 2026-12-16..22: slow lists of large TorBox accounts, and AIOStreams Usenet links on the server's other address.
const state=vi.hoisted(()=>({asked:[] as string[],location:''}));
vi.mock('node:dns/promises',()=>({lookup:vi.fn(async()=>[{address:'8.8.8.8',family:4}])}));
vi.mock('node:https',async()=>{
 const {EventEmitter}=await import('node:events');const {Readable}=await import('node:stream');
 return {request:vi.fn((url:URL,_opts:any,callback:any)=>{
  const req=new EventEmitter() as any;
  req.end=()=>{state.asked.push(url.href);const first=url.pathname.includes('/debrid/playback/');
   const res=new Readable({read(){this.push(first?null:Buffer.from('abc'));if(!first)this.push(null);}}) as any;
   res.statusCode=first?307:206;res.headers=first?{location:state.location}:{'content-range':'bytes 0-2/1000'};callback(res);};return req;
 })};
});
vi.mock('node:http',async()=>({request:(await import('node:https')).request}));
import {loadConfig} from '../src/config.js';
import {findVideoFiles,torboxInventory,ownAioUsenetLink,TORBOX_SLOW_LIST_FILES} from '../src/video-sync/sources.js';
import {VideoReader,clearVideoReadCache} from '../src/video-sync/range.js';

let n=0;
const base=()=>loadConfig({PUBLIC_MODE:'true',AUTO_SHIFT:'true'});
const item=(id:number,name:string,size:number)=>({id,name,created_at:'2026-12-20T00:00:00Z',files:[{id:1,short_name:name+'.mkv',size}]});
const old=(count:number)=>Array.from({length:count},(_,i)=>item(i+10,'Old.Movie.'+i,3e9));
const played=item(5,'New.Film.2026.1080p',4e9),hint={filename:'New.Film.2026.1080p.mkv',videoSize:4e9};
function torbox(list:any[],fullStatus=200){
 const gate:{open:()=>void;wait:Promise<void>}={open:()=>{},wait:Promise.resolve()};
 const calls:string[]=[];
 const hold=()=>{gate.wait=new Promise(r=>{gate.open=r;});};
 const fetch=(async(url:string)=>{
  const u=new URL(url);
  if(u.pathname.includes('/requestdl'))return Response.json({success:true,data:'https://cdn.torbox.app/dl/'+u.searchParams.get('torrent_id')});
  const limit=Number(u.searchParams.get('limit')),offset=Number(u.searchParams.get('offset'));calls.push(String(limit));
  if(limit===200){await gate.wait;if(fullStatus!==200)return new Response('busy',{status:fullStatus});}
  return Response.json({success:true,data:u.pathname.includes('/torrents/')?list.slice(offset,offset+limit):[]});
 }) as unknown as typeof globalThis.fetch;
 return {fetch,calls,gate,hold};
}
const opts={skipStreamLookup:true,skipImmediateRefresh:true};

describe('newest TorBox files beside a slow full list',()=>{
 it('finds a just-added file before the full list arrives, and the full list still fills the cache',async()=>{
  const c={...base(),torboxApiKey:'newest-key-'+(++n)},t=torbox([played,...old(150)]);t.hold();
  expect((await findVideoFiles(c,hint,'movie','tt1',{...opts,fetch:t.fetch})).map(f=>f.url)).toEqual(['https://cdn.torbox.app/dl/5']);
  t.gate.open();await new Promise(r=>setTimeout(r,20));t.calls.length=0;
  expect(await findVideoFiles(c,{filename:'Old.Movie.149.mkv',videoSize:3e9},'movie','tt2',{...opts,fetch:t.fetch})).toHaveLength(1);
  expect(t.calls).toEqual([]);
 });
 it('waits for the full list when the file is not among the newest',async()=>{
  const c={...base(),torboxApiKey:'newest-key-'+(++n)},t=torbox([...old(60),played]);
  expect(await findVideoFiles(c,hint,'movie','tt1',{...opts,fetch:t.fetch})).toHaveLength(1);
 });
 it('serves a second lookup that joins the running list',async()=>{
  const c={...base(),torboxApiKey:'newest-key-'+(++n)},t=torbox([played,...old(150)]);t.hold();
  const both=await Promise.all([1,2].map(()=>findVideoFiles(c,hint,'movie','tt1',{...opts,fetch:t.fetch})));
  expect(both.map(f=>f.length)).toEqual([1,1]);expect(t.calls.filter(x=>x==='25')).toHaveLength(3);t.gate.open();
 });
 it('finds it early also when a caller that needs the whole list (the TorBox guess) asked first',async()=>{
  const c={...base(),torboxApiKey:'newest-key-'+(++n)},t=torbox([played,...old(150)]);t.hold();
  let whole=false;const all=torboxInventory(c.torboxApiKey,t.fetch).then(files=>{whole=true;return files;});
  expect(await findVideoFiles(c,hint,'movie','tt1',{...opts,fetch:t.fetch})).toHaveLength(1);expect(whole).toBe(false);
  t.gate.open();expect(await all).toHaveLength(151);
 });
 it('still reports a full list that fails',async()=>{
  const c={...base(),torboxApiKey:'newest-key-'+(++n)},t=torbox(old(30),503);
  await expect(findVideoFiles(c,hint,'movie','tt1',{...opts,fetch:t.fetch})).rejects.toThrow();
 });
 it('asks for the newest rows of a known large account at once, of a small one not at all',async()=>{
  for(const [count,extra] of [[10,0],[TORBOX_SLOW_LIST_FILES,3]] as const){
   const c={...base(),torboxApiKey:'newest-key-'+(++n)},t=torbox(old(count));
   await findVideoFiles(c,hint,'movie','tt1',{...opts,fetch:t.fetch});t.calls.length=0;
   await findVideoFiles(c,hint,'movie','tt1',{...opts,freshAccount:true,fetch:t.fetch});
   expect(t.calls.filter(x=>x==='25')).toHaveLength(extra);
  }
 });
});

describe('AIOStreams Usenet links on the server\'s other address',()=>{
 const own='https://aio.example',path='/api/v1/debrid/playback/cfg1/part/1.mkv',stream='/api/v1/usenet/stream/abcdefgh1234/Show.mkv';
 beforeEach(()=>{clearVideoReadCache();state.asked=[];});
 let reader:VideoReader|undefined;afterEach(()=>reader?.close());
 it('is opened on the addon\'s own address only',()=>{
  expect(ownAioUsenetLink('https://inside.example'+path,own)).toBe(own+path);
  expect(ownAioUsenetLink('http://aiostreams:3000'+path,own)).toBe(own+path);
  expect(ownAioUsenetLink(own+path,own)).toBe(own+path);
  expect(ownAioUsenetLink('https://aiostreams.elfhosted.com'+path,own)).toBeUndefined();
  expect(ownAioUsenetLink('https://u:p@inside.example'+path,own)).toBeUndefined();
  expect(ownAioUsenetLink('https://inside.example/admin/delete',own)).toBeUndefined();
  expect(ownAioUsenetLink('https://inside.example'+path+'?x=1',own)).toBeUndefined();
  expect(ownAioUsenetLink(undefined,own)).toBeUndefined();
 });
 it('finds the played row, with the link moved to the addon\'s address',async()=>{
  const row={url:'https://inside.example'+path,behaviorHints:{filename:'Show.mkv',videoSize:5e6},streamData:{type:'usenet',service:{id:'aiostreams'},library:true}};
  const fetch=(async(url:string)=>Response.json(String(url).endsWith('/manifest.json')?{id:'com.aiostreams.x'}:{streams:[row]})) as unknown as typeof globalThis.fetch;
  const files=await findVideoFiles({...base(),streamAddons:[own+'/stremio/a/b/manifest.json']},{filename:'Show.mkv',videoSize:5e6},'series','tt1:1:1',{skipImmediateRefresh:true,aioRetryMs:0,fetch});
  expect(files).toEqual([expect.objectContaining({url:own+path,source:'aiostreams-usenet'})]);
 });
 const open=()=>reader=new VideoReader(own+path,[own],1024,5000,[],undefined,[own]);
 it('follows the redirect to the Usenet stream on the addon\'s address',async()=>{
  state.location='https://inside.example'+stream;
  expect((await open().read(0,2)).bytes.toString()).toBe('abc');expect(state.asked).toEqual([own+path,own+stream]);
 });
 it('still refuses a redirect to anything else on another address',async()=>{
  for(const to of ['https://inside.example/file.mkv','https://inside.example/api/v1/proxy/abcdefgh1234/a.mkv']){
   state.location=to;state.asked=[];clearVideoReadCache();
   await expect(open().read(0,2)).rejects.toThrow('not TorBox');expect(state.asked).toEqual([own+path]);reader!.close();
  }
 });
});
