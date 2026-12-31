import {afterEach,beforeEach,expect,it,vi} from 'vitest';
// Whole lists of large TorBox accounts were read again every two minutes and on every poll: about 45 GB a day (prod 2026-12-29).
import {loadConfig} from '../src/config.js';
import {dropExpiredLists,findVideoFiles,torboxInventory,TORBOX_LARGE_LIST_MS,TORBOX_LIST_MS,TORBOX_SAVED_FILES} from '../src/video-sync/sources.js';

beforeEach(()=>{vi.useFakeTimers({now:Date.parse('2026-12-30T10:00:00Z'),toFake:['Date']});});
afterEach(()=>{dropExpiredLists(Infinity);vi.useRealTimers();});
let n=0;
const later=(ms:number)=>vi.setSystemTime(Date.now()+ms);
const pack=(id:number,files:number)=>({id,name:'Pack.'+id,created_at:'2026-12-01T00:00:00Z',files:Array.from({length:files},(_,i)=>({id:i,short_name:`Show.${id}.E${i}.mkv`,size:1e9+i}))});
const film=(id:number)=>({id,name:'Film.'+id,created_at:'2026-12-30T10:00:00Z',files:[{id:1,short_name:`Film.${id}.mkv`,size:4e9}]});
function account(rows:any[]){
 const state={rows,calls:[] as string[],gone:false};
 const fetch=(async(url:string)=>{
  const u=new URL(url);
  if(u.pathname.includes('/requestdl'))return state.gone?new Response('{}',{status:404}):Response.json({success:true,data:'https://cdn.torbox.app/dl/'+u.searchParams.get('torrent_id')});
  const limit=Number(u.searchParams.get('limit')),offset=Number(u.searchParams.get('offset'));
  const torrents=u.pathname.includes('/torrents/');if(torrents)state.calls.push(limit===25?'top-up':'whole');
  return Response.json({success:true,data:torrents?state.rows.slice(offset,offset+limit):[]});
 }) as unknown as typeof globalThis.fetch;
 return {key:'large-key-'+(++n),state,fetch,list:(fresh=false)=>torboxInventory('large-key-'+n,fetch,fresh)};
}
const large=()=>Array.from({length:40},(_,i)=>pack(1000-i,20));

it('a large list is read whole once in half an hour, and topped up in between',async()=>{
 const a=account(large());
 expect(await a.list()).toHaveLength(800);
 for(let i=0;i<5;i++){later(5*60000);await a.list();}
 expect(a.state.calls).toEqual(['whole','top-up','top-up','top-up','top-up','top-up']);
 later(TORBOX_LARGE_LIST_MS);a.state.calls.length=0;await a.list();expect(a.state.calls).toEqual(['whole']);
});
it('a poll for a fresh large list finds a file added a second ago without reading it whole',async()=>{
 const a=account(large());await a.list();a.state.calls.length=0;
 later(1000);a.state.rows=[film(2000),...a.state.rows];
 expect((await a.list(true))[0]!.name).toBe('Film.2000.mkv');
 expect(a.state.calls).toEqual(['top-up']);
});
it('a small list is still read whole on a poll and after two minutes',async()=>{
 const a=account([pack(1,20)]);await a.list();await a.list(true);later(TORBOX_LIST_MS+1);await a.list();
 expect(a.state.calls).toEqual(['whole','whole','whole']);
});
it('more new items than one top-up shows: the whole list is read again, once',async()=>{
 const a=account(large());await a.list();a.state.calls.length=0;later(60000);
 a.state.rows=[...Array.from({length:30},(_,i)=>film(3000-i)),...a.state.rows];
 expect(await a.list()).toHaveLength(830);later(60000);await a.list();
 expect(a.state.calls).toEqual(['top-up','whole','top-up']);
});
it('newest items without a video do not cause whole reads',async()=>{
 const a=account([...Array.from({length:30},(_,i)=>({id:5000-i,name:'Book',files:[]})),...large()]);
 await a.list();a.state.calls.length=0;later(60000);await a.list();later(60000);await a.list();
 expect(a.state.calls).toEqual(['top-up','top-up']);
});
it('a file deleted from TorBox makes the next lookup read the whole list',async()=>{
 const a=account(large()),c={...loadConfig({PUBLIC_MODE:'true',AUTO_SHIFT:'true'}),torboxApiKey:a.key};
 const find=()=>findVideoFiles(c,{filename:'Show.990.E3.mkv',videoSize:1e9+3},'movie','tt1',{fetch:a.fetch,skipStreamLookup:true,skipImmediateRefresh:true}).catch(()=>[]);
 expect(await find()).toHaveLength(1);
 later(10*60000);a.state.gone=true;await find();
 a.state.rows=a.state.rows.filter(r=>r.id!==990);a.state.calls.length=0;
 expect(await find()).toHaveLength(0);expect(a.state.calls).toContain('whole');
});
it('saved lists stay under the shared limit, oldest dropped first',async()=>{
 const per=Math.ceil(TORBOX_SAVED_FILES/2.5),lists=[1,2,3].map(()=>account([pack(1,per)]));
 for(const a of lists)await torboxInventory(a.key,a.fetch);
 expect(dropExpiredLists()).toBe(2);
});
