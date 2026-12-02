import {afterEach,expect,it,vi} from 'vitest';
import {loadConfig} from '../src/config.js';
import {findVideoFiles,TORBOX_PEEK_AFTER_MS} from '../src/video-sync/sources.js';

afterEach(()=>{vi.useRealTimers();});
let n=0;
const config=()=>({...loadConfig({PUBLIC_MODE:'true',AUTO_SHIFT:'true'}),torboxApiKey:'peek-key-'+(++n)+'-000000000000'});
const old={id:1,name:'Old.Movie.2020.1080p',created_at:'2026-11-01T00:00:00Z',files:[{id:1,short_name:'Old.Movie.2020.1080p.mkv',size:3e9}]};
const added={id:2,name:'Tiny.Fugitives.2026.1080p.WEB-DL',created_at:'2026-11-20T22:51:21Z',files:[{id:1,short_name:'Tiny.Fugitives.2026.1080p.WEB-DL.mkv',size:4e9}]};
function torbox(){
 let rows=[old];
 const calls:string[]=[];
 const fetch=vi.fn(async(url:string)=>{
  const u=new URL(url);calls.push(u.pathname.split('/').slice(-2).join('/')+'?'+u.searchParams.get('limit')+(u.searchParams.get('bypass_cache')?'+fresh':''));
  if(u.pathname.includes('/requestdl'))return Response.json({success:true,data:'https://cdn.torbox.app/dl/'+u.searchParams.get('torrent_id')});
  return Response.json({success:true,data:u.pathname.includes('/torrents/')?rows:[]});
 });
 return {fetch:fetch as unknown as typeof globalThis.fetch,calls,add:()=>{rows=[added,old];}};
}
const hint={filename:'Tiny.Fugitives.2026.1080p.WEB-DL.mkv',videoSize:4e9};

it('a saved list older than a few seconds is topped up with the newest rows, so a just-added torrent is found at once',async()=>{
 vi.useFakeTimers({now:Date.parse('2026-11-20T22:49:00Z'),toFake:['Date']});
 const c=config(),t=torbox();
 // An earlier play saved the list (the new torrent is not in it yet).
 expect(await findVideoFiles(c,{filename:'Old.Movie.2020.1080p.mkv',videoSize:3e9},'movie','tt1',{fetch:t.fetch,skipStreamLookup:true})).toHaveLength(1);
 t.add();vi.setSystemTime(Date.now()+TORBOX_PEEK_AFTER_MS+60000);t.calls.length=0;
 const found=await findVideoFiles(c,hint,'movie','tt32827454',{fetch:t.fetch,skipStreamLookup:true,skipImmediateRefresh:true});
 expect(found.map(f=>f.name)).toEqual(['Tiny.Fugitives.2026.1080p.WEB-DL.mkv']);
 // three small fresh requests (one per kind) and the play link, no full listing
 expect(t.calls.filter(x=>x.includes('mylist'))).toEqual(['torrents/mylist?25+fresh','usenet/mylist?25+fresh','webdl/mylist?25+fresh']);
});
it('a list saved moments ago is used as it is',async()=>{
 const c=config(),t=torbox();
 await findVideoFiles(c,{filename:'Old.Movie.2020.1080p.mkv',videoSize:3e9},'movie','tt1',{fetch:t.fetch,skipStreamLookup:true});
 t.calls.length=0;
 await findVideoFiles(c,{filename:'Old.Movie.2020.1080p.mkv',videoSize:3e9},'movie','tt1',{fetch:t.fetch,skipStreamLookup:true});
 expect(t.calls.filter(x=>x.includes('mylist'))).toEqual([]);
});
it('a failing top-up keeps the saved list',async()=>{
 vi.useFakeTimers({now:Date.parse('2026-11-20T22:49:00Z'),toFake:['Date']});
 const c=config(),t=torbox();
 await findVideoFiles(c,{filename:'Old.Movie.2020.1080p.mkv',videoSize:3e9},'movie','tt1',{fetch:t.fetch,skipStreamLookup:true});
 vi.setSystemTime(Date.now()+60000);
 const failing=vi.fn(async(url:string)=>new URL(url).pathname.includes('/requestdl')?Response.json({success:true,data:'https://cdn.torbox.app/dl/1'}):new Response('busy',{status:503})) as unknown as typeof globalThis.fetch;
 expect(await findVideoFiles(c,{filename:'Old.Movie.2020.1080p.mkv',videoSize:3e9},'movie','tt1',{fetch:failing,skipStreamLookup:true,skipImmediateRefresh:true})).toHaveLength(1);
});
