import {it,expect,vi} from 'vitest';
import {TimingCache,timingKey} from '../src/video-sync/cache.js';
import {SyncActivity} from '../src/sync-activity.js';
import {LibraryMetadata} from '../src/library-metadata.js';

it('removes all matching in-memory timing results and keeps other entries',()=>{
 const cache=new TimingCache<{body:string}>(),a=timingKey('a'),b=timingKey('b'),c=timingKey('c');
 cache.set(a,{body:'removed'});cache.set(b,{body:'removed'});cache.set(c,{body:'retained'});
 cache.deleteMatching(v=>v.body==='removed');
 expect(cache.get(a)).toBeUndefined();expect(cache.get(b)).toBeUndefined();expect(cache.get(c)?.body).toBe('retained');
});
it('exposes temporary website syncs to administrators and revokes their downloads',()=>{
 const activity=new SyncActivity(),owner='a'.repeat(32),id=activity.start(owner,'tt123','movie');
 activity.complete(id,{body:'temporary SRT',corrected:true,cacheHit:false,offset:1,rate:1});
 expect(activity.adminRows()[0]?.value.result?.body).toBe('temporary SRT');
 expect(activity.adminRemove(id)).toBe('temporary SRT');expect(activity.download(owner,id)).toBeUndefined();
 expect(activity.adminRows()[0]?.value.result).toBeUndefined();expect(activity.adminRemove(id)).toBeUndefined();
});
it('revokes a website history reference without deleting the shared library itself',()=>{
 const activity=new SyncActivity(undefined,()=> 'shared SRT'),owner='a'.repeat(32),id=activity.start(owner);
 activity.complete(id,{sharedId:'b'.repeat(32),corrected:true,cacheHit:false,offset:1,rate:1});
 expect(activity.adminRemove(id)).toBe('shared SRT');expect(activity.download(owner,id)).toBeUndefined();
});
it('applies genre filters to anime and discover date filters to airing series',async()=>{
 const fetcher=vi.fn<typeof fetch>(async()=>Response.json({results:[],total_pages:1}));
 const client=new LibraryMetadata({apiKey:'test',fetch:fetcher});
 await client.discover('series',{sort:'anime',genre:18});
 const anime=new URL(String(fetcher.mock.calls[0]?.[0]));expect(anime.searchParams.get('with_genres')).toBe('16,18');
 await client.discover('series',{sort:'airing',genre:18,year:2020});
 const airing=new URL(String(fetcher.mock.calls[1]?.[0]));expect(airing.pathname).toBe('/3/discover/tv');
 expect(airing.searchParams.get('with_genres')).toBe('18');expect(airing.searchParams.get('first_air_date_year')).toBe('2020');
 expect(airing.searchParams.get('air_date.gte')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
 expect(Date.parse(airing.searchParams.get('air_date.lte')!)-Date.parse(airing.searchParams.get('air_date.gte')!)).toBe(7*86400000);
});
