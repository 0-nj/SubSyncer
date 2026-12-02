import {describe,it,expect,vi} from 'vitest';
import {TVDBMetadata,enrichTVDBEpisodes} from '../src/tvdb-metadata.js';
describe('TVDB episode metadata',()=>{
 it('resolves IMDb identity, selects default seasons and filters paginated episode records by season',async()=>{
  const fetcher=vi.fn<typeof fetch>(async(url,init)=>{
   const path=String(url);if(path.endsWith('/login')){expect(JSON.parse(String(init?.body))).toEqual({apikey:'server-only-key'});return Response.json({data:{token:'server-only-token'}});}
   expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer server-only-token');
   if(path.includes('search/remoteid'))return Response.json({data:[{series:{id:359274}}]});
   if(path.endsWith('/extended'))return Response.json({data:{defaultSeasonType:1,seasons:[{number:1,type:{id:1}},{number:2,type:{id:1}},{number:0,type:{id:1}},{number:1,type:{id:2},name:'DVD'}]}});
   if(path.includes('page=0'))return Response.json({data:{episodes:[{seasonNumber:0,number:1,name:'Special'},{seasonNumber:1,number:2,name:'Second'}]},links:{next:'https://api4.thetvdb.com/v4/page=1'}});
   return Response.json({data:{episodes:[{seasonNumber:1,number:1,name:'First'},{seasonNumber:2,number:1,name:'Another season'}]},links:{next:null}});
  });const client=new TVDBMetadata({apiKey:'server-only-key',fetch:fetcher});
  const series=await client.series('tt10233448');expect(series).toEqual({provider:'tvdb',tvdbId:359274,seasons:[{number:1,name:'Season 1'},{number:2,name:'Season 2'}]});
  expect(await client.episodes(series.tvdbId,1)).toEqual([{number:1,name:'First'},{number:2,name:'Second'}]);
  const calls=fetcher.mock.calls.length;await client.episodes(series.tvdbId,1);expect(fetcher).toHaveBeenCalledTimes(calls);
  expect(JSON.stringify(series)).not.toContain('server-only');
 });
 it('shares logins, refreshes an expired token once and does not leak authentication diagnostics',async()=>{
  let login=0,attempt=0;const client=new TVDBMetadata({apiKey:'private-key',fetch:async url=>{
   if(String(url).endsWith('/login'))return Response.json({data:{token:'token-'+ ++login}});
   if(attempt++===0)return new Response('',{status:401});
   if(String(url).includes('search/remoteid'))return Response.json({data:[{series:{id:1}}]});
   return Response.json({data:{defaultSeasonType:1,seasons:[{number:1,type:{id:1}}]}});
  }});expect((await client.series('tt123')).tvdbId).toBe(1);expect(login).toBe(2);
  await expect(new TVDBMetadata({apiKey:'private-key',fetch:async()=>new Response('private-key',{status:401})}).series('tt123')).rejects.toThrow('TVDB authentication unavailable');
 });
 it('rejects malformed identifiers without remote calls',async()=>{
  const fetcher=vi.fn<typeof fetch>();const client=new TVDBMetadata({apiKey:'key',fetch:fetcher});
  await expect(client.series('https://private.example')).rejects.toThrow('Choose a series');await expect(client.episodes(-1,1)).rejects.toThrow();await expect(client.episodes(1,0)).rejects.toThrow();expect(fetcher).not.toHaveBeenCalled();
 });
});

it('resolves TVDB relative artwork without accepting arbitrary image hosts',async()=>{
 const client=new TVDBMetadata({apiKey:'key',fetch:async url=>String(url).endsWith('/login')?Response.json({data:{token:'token'}}):Response.json({data:{episodes:[
  {seasonNumber:1,number:1,name:'Pilot',image:'/banners/episodes/81189/6421d9584f9dd.jpg'},
  {seasonNumber:1,number:2,name:'Second',image:'//untrusted.example/banners/photo.jpg'}]},links:{next:null}})});
 expect(await client.episodes(81189,1)).toEqual([{number:1,name:'Pilot',image:'https://artworks.thetvdb.com/banners/episodes/81189/6421d9584f9dd.jpg'},{number:2,name:'Second'}]);
});

it('borrows Arabic fields from unique air-date matches without changing TVDB numbering or using ambiguous dates',()=>{
 const items=[{number:7,name:'Pilot',description:'English',airDate:'2008-01-20',image:'https://artworks.thetvdb.com/banners/photo.jpg'},{number:8,name:'Keep',airDate:'2008-01-27'},{number:9,name:'Original Arabic',airDate:'2008-02-03'}];
 const fallback=[{number:1,name:'حلقة تجريبية',description:'قصة عربية',airDate:'2008-01-20',image:'https://image.tmdb.org/t/p/w780/photo.jpg'},{number:2,name:'عنوان',airDate:'2008-01-27'},{number:3,name:'آخر',airDate:'2008-01-27'},{number:9,name:'English',airDate:'2008-02-03'}];
 expect(enrichTVDBEpisodes(items,fallback,'ar')).toEqual([{...items[0],name:'حلقة تجريبية',description:'قصة عربية'},items[1],items[2]]);
 expect(enrichTVDBEpisodes(items,fallback,'en')).toEqual(items);
 expect(enrichTVDBEpisodes([{number:1,name:'عنوان',description:'قصة',airDate:'2008-01-20'}],fallback,'ar')[0]).toMatchObject({name:'عنوان',description:'قصة'});
 expect(enrichTVDBEpisodes([{number:1,name:'No date'}],fallback,'ar')[0]?.name).toBe('No date');
});

it('uses real English TVDB episode names when an Arabic translation is absent',async()=>{
 const client=new TVDBMetadata({apiKey:'key',fetch:async url=>{
  if(String(url).endsWith('/login'))return Response.json({data:{token:'token'}});
  return Response.json({data:{episodes:[{id:1,seasonNumber:1,number:1,name:String(url).includes('/ara?')?null:'TVDB episode title'}]},links:{next:null}});
 }});
 expect(await client.episodes(1,1,'ar')).toEqual([{number:1,name:'TVDB episode title'}]);
});

it('returns TVDB episode imagery and stories without exposing credentials or treating popularity as a rating',async()=>{
 const client=new TVDBMetadata({apiKey:'private-tvdb-key',fetch:async url=>String(url).endsWith('/login')?Response.json({data:{token:'private-tvdb-token'}}):Response.json({data:{episodes:[
  {id:10,seasonNumber:1,number:1,name:'First',overview:'A real episode story.',image:'https://artworks.thetvdb.com/banners/episodes/10.jpg',aired:'2026-10-01',runtime:42,score:950,token:'private-tvdb-token'},
  {id:11,seasonNumber:1,number:2,name:'Second',image:'https://attacker.example/photo.jpg',aired:'unknown',runtime:null},
  {id:12,seasonNumber:1,number:3,name:'Third',image:'http://artworks.thetvdb.com/banners/photo.jpg'},
  {id:13,seasonNumber:1,number:4,name:'Fourth',image:'https://private-tvdb-key@artworks.thetvdb.com/banners/photo.jpg'}
 ]},links:{next:null}})});
 const episodes=await client.episodes(1,1);
 expect(episodes).toEqual([{number:1,name:'First',description:'A real episode story.',image:'https://artworks.thetvdb.com/banners/episodes/10.jpg',airDate:'2026-10-01',runtime:'42 min'},
  {number:2,name:'Second'},{number:3,name:'Third'},{number:4,name:'Fourth'}]);
 expect(JSON.stringify(episodes)).not.toContain('private-tvdb');
});

it('matches English fallback across reordered TVDB pages and keeps Arabic episode numbering and translated stories',async()=>{
 const fetcher=vi.fn<typeof fetch>(async url=>{
  const path=String(url);if(path.endsWith('/login'))return Response.json({data:{token:'token'}});
  if(path.includes('/ara?'))return Response.json({data:{episodes:[{id:11,seasonNumber:1,number:1,name:'عنوان',overview:null},{id:12,seasonNumber:1,number:2,name:null,overview:'قصة',runtime:22}]},links:{next:null}});
  return path.includes('page=0')?Response.json({data:{episodes:[{id:12,seasonNumber:1,number:1,name:'English second',overview:'Second story'}]},links:{next:'next-page'}}):
   Response.json({data:{episodes:[{id:11,seasonNumber:1,number:7,name:'English first',overview:'First story'}]},links:{next:null}});
 });
 const client=new TVDBMetadata({apiKey:'key',fetch:fetcher});
 expect(await client.episodes(1,1,'ar')).toEqual([{number:1,name:'عنوان',description:'First story'},{number:2,name:'English second',description:'قصة',runtime:'22 دقيقة'}]);
 expect(fetcher).toHaveBeenCalledTimes(4);
});

it('keeps translated TVDB metadata when the English fallback is unavailable',async()=>{
 const client=new TVDBMetadata({apiKey:'key',fetch:async url=>String(url).endsWith('/login')?Response.json({data:{token:'token'}}):String(url).includes('/ara?')?
  Response.json({data:{episodes:[{id:1,seasonNumber:1,number:1,name:'عنوان'}]},links:{next:null}}):new Response('',{status:503})});
 expect(await client.episodes(1,1,'ar')).toEqual([{number:1,name:'عنوان'}]);
});
