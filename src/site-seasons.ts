import { anidbTarget, isAnimeImdb } from './animetosho.js';
import { runningNumber } from './anime-numbering.js';
import { cinemetaMeta } from './cinemeta.js';
import { THESUBTITLEDB_API, thesubtitledbHeaders } from './thesubtitledb.js';
// Subtitle sites cut a long anime into seasons their own way: Black Clover is one season of 170 in Cinemeta, while the sites
// file episode 119 as S3E17. The idea of asking for both numberings, and of dropping files that carry another episode's
// number, comes from Stremio Community Subtitles 0.9.3-0.9.4 (MIT, skoruppa/stremio-community-subtitles). That project
// matches TMDB orders to OpenSubtitles' seasons; here the sites' seasons are read from TheSubtitleDB's title page (keyless).

export interface EpisodePlace {season:number;episode:number}
export interface SiteNumbering {
 /** Where the sites file the requested episode, when that is another season and number. */
 alternate?:EpisodePlace;
 /** The requested season and number is another episode on the sites: that episode's running number. */
 clash?:number;
 /** The requested episode counted from the start of the series. */
 running?:number;
}
type Sizes=Record<number,number>;
const DAY_MS=24*3600_000;
const cache=new Map<string,{at:number;value:Promise<Sizes|null>}>();
/** Episodes per season as the sites file them (specials left out); null when the title is unknown there. */
export function siteSeasons(fetcher:typeof fetch,imdb:string):Promise<Sizes|null>{
 const hit=cache.get(imdb);if(hit&&Date.now()-hit.at<DAY_MS)return hit.value;
 const value=(async()=>{
  const r=await fetcher(THESUBTITLEDB_API+'/v1/by-imdb/'+imdb+'?limit=1&client=subsyncer',{headers:thesubtitledbHeaders(),signal:AbortSignal.timeout(6000)});
  if(r.status===404){await r.arrayBuffer().catch(()=>{});return null;}
  if(!r.ok)throw Error('TheSubtitleDB unavailable');
  const sizes:Sizes={};
  for(const s of (await r.json() as any)?.seasons??[]){
   const last=Math.max(0,...(Array.isArray(s?.episodes)?s.episodes:[]).map((e:any)=>Number(e?.episode)).filter((n:number)=>Number.isSafeInteger(n)&&n>0));
   if(Number.isSafeInteger(s?.season)&&s.season>0&&last>0)sizes[s.season]=last;
  }
  return Object.keys(sizes).length?sizes:null;
 })();
 value.catch(()=>cache.delete(imdb));
 cache.set(imdb,{at:Date.now(),value});
 while(cache.size>2000)cache.delete(cache.keys().next().value!);
 return value;
}
export function resetSiteSeasons():void{cache.clear();}

/** Season ends counted from the start ({1:51,2:51} → [51,102]); stops at a missing season. */
function ends(sizes:Sizes):number[]{const out:number[]=[];let n=0;for(let s=1;sizes[s]!==undefined;s++)out.push(n+=sizes[s]!);return out;}
/** The season and number of the n-th episode; undefined past the last known one. */
export function placeOf(sizes:Sizes,n:number):EpisodePlace|undefined{
 if(!(n>=1))return;
 for(let s=1;sizes[s]!==undefined;s++){if(n<=sizes[s]!)return {season:s,episode:n};n-=sizes[s]!;}
 return;
}
/**
 * Compares Cinemeta's seasons with the sites'. Only a clean re-cut counts: the requested season must start, and in the
 * other list end, exactly at a season edge there. Counts that merely drift by an episode or two (a special counted as
 * regular on one side) would point at a neighbouring episode, so they give nothing.
 */
export function compareNumbering(own:Sizes,site:Sizes,season:number,episode:number):SiteNumbering{
 const running=runningNumber(own,season,episode);if(running===undefined)return {};
 const siteEnds=ends(site),total=siteEnds.at(-1)??0,start=running-episode,end=start+own[season]!;
 if(!total)return {};
 const edge=(n:number)=>n===0||siteEnds.includes(n)||n>=total;
 if(!edge(start)||!edge(end))return {};
 const place=placeOf(site,running);
 if(place&&place.season===season&&place.episode===episode)return {};
 const there=runningNumber(site,season,episode);
 return {running,...(place?{alternate:place}:{}),...(there!==undefined&&there!==running?{clash:there}:{})};
}
/** How the sites number this anime episode; {} for anything but anime, long runs AniDB counts 1..N, and titles they file alike. */
export async function siteNumbering(fetcher:typeof fetch,imdb:string,season:number,episode:number):Promise<SiteNumbering>{
 if(!/^tt\d+$/.test(imdb)||!(season>=1)||!(episode>=1)||!isAnimeImdb(imdb)||anidbTarget('series',imdb,season,episode)?.kind==='running')return {};
 const [meta,site]=await Promise.all([cinemetaMeta(fetcher,'series',imdb),siteSeasons(fetcher,imdb)]);
 return meta?.seasons&&site?compareNumbering(meta.seasons,site,season,episode):{};
}

const escaped=(n:number)=>new RegExp('(?<![\\ds.])0*'+n+'(?![\\d]|\\.\\d|p\\b|i\\b|\\s?bits?\\b|\\s?fps\\b)','i');
/**
 * Rows a site filed under a season and number that is another episode there. New files are filed there too ("S02E08" of the
 * 2026 Black Clover next to episode 59): a row carrying the other episode's number goes, a row naming the requested episode
 * stays, and a row naming neither stays only while the other episode does not outnumber the requested one.
 */
export function withoutClash<T>(rows:T[],place:SiteNumbering,season:number,episode:number,name:(row:T)=>string):T[]{
 const {clash,running}=place;if(clash===undefined||running===undefined)return rows;
 const other=escaped(clash),own=escaped(running),numbered=new RegExp('s0*'+season+'[ ._-]?e0*'+episode+'(?!\\d)|(?<!\\d)0*'+season+'x0*'+episode+'(?!\\d)','i');
 const kinds=rows.map(row=>{const n=name(row);return own.test(n)?'own':other.test(n)?'other':numbered.test(n)?'own':'unknown';});
 const count=(k:string)=>kinds.filter(x=>x===k).length,strict=count('other')>count('own');
 return rows.filter((_,i)=>kinds[i]==='own'||kinds[i]==='unknown'&&!strict);
}

/** S1E57 of an anime Cinemeta cuts into 24+23+12 (addons that follow TMDB list it as one season) → S3E10. */
export async function flatEpisode(fetcher:typeof fetch,imdb:string,season:number,episode:number):Promise<EpisodePlace|undefined>{
 if(season!==1||episode<13||!isAnimeImdb(imdb))return;
 const sizes=(await cinemetaMeta(fetcher,'series',imdb).catch(()=>null))?.seasons;
 if(!sizes||sizes[1]===undefined||episode<=sizes[1])return;
 // a long run AniDB counts 1..N (One Piece) is asked for by that number already
 if(anidbTarget('series',imdb,season,episode)?.kind==='running')return;
 return placeOf(sizes,episode);
}
