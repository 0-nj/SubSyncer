/** Title, TVDB/TMDB ids and season sizes of an IMDb title, from Cinemeta (no key). Shared by the sources that search by
 *  name or TVDB id, and by anime episode numbering (seasons: regular episodes per season, specials left out). */
export interface CinemetaMeta {name:string;/** First year ("2008–2013" gives 2008). */year?:number;tvdbId?:number;tmdbId?:number;seasons?:Record<number,number>;
 /** TVDB episode id of each episode, by "season:episode" (for TVDB's absolute numbering of long anime) */
 episodeTvdb?:Record<string,number>;
 /** Air day (YYYY-MM-DD) of each episode, by "season:episode", in Cinemeta's order (tvdb:/tvmaze: ids matched by date) */
 episodeAired?:Record<string,string>}
const cache=new Map<string,{at:number;meta:Promise<CinemetaMeta|null>}>();
const positive=(v:unknown)=>{const n=Number(v);return Number.isSafeInteger(n)&&n>0?n:undefined;};
export function cinemetaMeta(fetcher:typeof fetch,type:string,imdb:string):Promise<CinemetaMeta|null>{
 const key=type+':'+imdb,hit=cache.get(key);
 if(hit&&Date.now()-hit.at<6*3600_000)return hit.meta;
 const meta=(async()=>{
  const r=await fetcher('https://v3-cinemeta.strem.io/meta/'+type+'/'+imdb+'.json',{signal:AbortSignal.timeout(5000)});
  if(!r.ok)return null;
  const m=(await r.json() as any)?.meta;if(typeof m?.name!=='string'||!m.name)return null;
  const seasons:Record<number,number>={},episodeTvdb:Record<string,number>={},episodeAired:Record<string,string>={};
  for(const v of Array.isArray(m.videos)?m.videos:[]){
   const e=positive(v?.episode??v?.number);
   // Specials (season 0) keep their TVDB ids so a special can still be looked up; they never count toward a season.
   if(Number(v?.season)===0&&e){const id=positive(v.tvdb_id);if(id)episodeTvdb['0:'+e]=id;continue;}
   const s=positive(v?.season);if(!s||!e)continue;
   seasons[s]=(seasons[s]??0)+1;const id=positive(v.tvdb_id);if(id)episodeTvdb[s+':'+e]=id;
   const day=String(v?.released??v?.firstAired??'').slice(0,10);if(/^\d{4}-\d\d-\d\d$/.test(day))episodeAired[s+':'+e]=day;
  }
  const tvdb=positive(m.tvdb_id),tmdb=positive(m.moviedb_id);
  const year=Number(/\d{4}/.exec(String(m.year??m.releaseInfo??''))?.[0]);
  return {name:m.name,...(Number.isInteger(year)&&year>1880?{year}:{}),...(tvdb?{tvdbId:tvdb}:{}),...(tmdb?{tmdbId:tmdb}:{}),...(Object.keys(seasons).length?{seasons}:{}),...(Object.keys(episodeTvdb).length?{episodeTvdb}:{}),...(Object.keys(episodeAired).length?{episodeAired}:{})};
 })();
 // A failed lookup is not remembered, so the next playback asks again.
 meta.then(m=>{if(!m)cache.delete(key);},()=>cache.delete(key));
 cache.set(key,{at:Date.now(),meta});
 while(cache.size>2000)cache.delete(cache.keys().next().value!);
 return meta;
}
