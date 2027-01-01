import {cinemetaMeta} from '../cinemeta.js';
import {TVDBMetadata} from '../tvdb-metadata.js';

/** What a finished AI file says about its title, beside the release it was made from (owner, 2027-01-01). */
export interface TitleIds {name?:string;year?:number;imdbId?:string;tmdbId?:number;tvdbId?:number}
export type TitleIdLookup=(mediaId:string,type:'movie'|'series')=>Promise<TitleIds|undefined>;

const positive=(v:unknown)=>{const n=Number(v);return Number.isSafeInteger(n)&&n>0?n:undefined;};
/** The fields worth keeping from an untrusted object. */
export function cleanTitleIds(raw:unknown):TitleIds{
 const r=(raw??{}) as Record<string,unknown>,out:TitleIds={};
 if(typeof r.name==='string'&&r.name.trim()&&!/[\u0000-\u001f]|https?:\/\//i.test(r.name))out.name=r.name.trim().slice(0,300);
 const year=positive(r.year);if(year&&year>1870&&year<2200)out.year=year;
 if(typeof r.imdbId==='string'&&/^tt\d{1,10}$/.test(r.imdbId))out.imdbId=r.imdbId;
 const tmdb=positive(r.tmdbId),tvdb=positive(r.tvdbId);if(tmdb)out.tmdbId=tmdb;if(tvdb)out.tvdbId=tvdb;
 return out;
}
async function tmdb(path:string,fetcher:typeof fetch):Promise<any>{
 const key=process.env.TMDB_API_KEY?.trim(),token=process.env.TMDB_ACCESS_TOKEN?.trim();if(!key&&!token)return null;
 const url=new URL('https://api.themoviedb.org/3/'+path);if(key)url.searchParams.set('api_key',key);
 const r=await fetcher(url.href,{headers:{Accept:'application/json',...(!key&&token?{Authorization:'Bearer '+token}:{})},signal:AbortSignal.timeout(5000)});
 if(!r.ok){await r.body?.cancel().catch(()=>{});return null;}
 return r.json();
}
/** Name, year and the IMDb, TMDB and TVDB ids of a film or show: TMDB first, Cinemeta and TVDB for what it lacks. */
export function titleIdLookup(fetcher:typeof fetch=fetch,tvdb:Pick<TVDBMetadata,'configured'|'remoteId'>=new TVDBMetadata()):TitleIdLookup{
 const cache=new Map<string,{until:number;value:Promise<TitleIds|undefined>}>();
 const look=async(base:string,type:'movie'|'series'):Promise<TitleIds|undefined>=>{
  const kind=type==='series'?'tv':'movie';
  let id=base.startsWith('tmdb:')?positive(base.slice(5)):undefined,imdb=base.startsWith('tt')?base:undefined;
  if(!id&&imdb){const found=await tmdb(`find/${imdb}?external_source=imdb_id`,fetcher).catch(()=>null);id=positive((type==='series'?found?.tv_results:found?.movie_results)?.[0]?.id);}
  const d=id?await tmdb(`${kind}/${id}?append_to_response=external_ids`,fetcher).catch(()=>null):null;
  imdb??=/^tt\d+$/.test(d?.external_ids?.imdb_id??'')?d.external_ids.imdb_id:undefined;
  let name=d?.title||d?.name,year=positive(String(d?.release_date||d?.first_air_date||'').slice(0,4)),tvdbId=positive(d?.external_ids?.tvdb_id);
  if(imdb&&(!name||!id||(type==='series'&&!tvdbId))){const m=await cinemetaMeta(fetcher,type,imdb).catch(()=>null);name||=m?.name;year??=m?.year;id??=m?.tmdbId;tvdbId??=m?.tvdbId;}
  if(imdb&&!tvdbId&&tvdb.configured)tvdbId=await tvdb.remoteId(imdb,type).catch(()=>undefined);
  const ids=cleanTitleIds({name,year,imdbId:imdb,tmdbId:id,tvdbId});
  return ids.name||ids.tmdbId||ids.tvdbId?ids:undefined;
 };
 return (mediaId,type)=>{
  const base=/^(tt\d{1,10}|tmdb:\d{1,10})(?::|$)/.exec(mediaId)?.[1];if(!base)return Promise.resolve(undefined);
  const key=type+':'+base,hit=cache.get(key);if(hit&&hit.until>Date.now())return hit.value;
  const value=look(base,type).catch(()=>undefined),row={until:Date.now()+24*3600_000,value};
  cache.delete(key);cache.set(key,row);while(cache.size>1000)cache.delete(cache.keys().next().value!);
  // Nothing found, or an id still missing: asked again after ten minutes.
  void value.then(ids=>{if(!ids?.name||!ids.tmdbId||!ids.tvdbId)row.until=Date.now()+600_000;});
  return value;
 };
}
