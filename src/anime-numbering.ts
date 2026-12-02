import { cinemetaMeta } from './cinemeta.js';
import { TVDBMetadata } from './tvdb-metadata.js';
// Long anime that AniDB numbers 1..N (One Piece, Detective Conan) arrive from players as season/episode, and the
// seasons depend on the metadata addon: Cinemeta splits One Piece into 23 seasons, TVDB and TMDB by story arc.
// The running number, most trusted first: the kitsu:/mal: episode the player asked for, the video file's own number,
// TVDB's absolute number of Cinemeta's episode, then counting each source's season sizes (Cinemeta's count drifts:
// One Piece S18E2 counts to 747, TVDB says 748). Every distinct answer is kept, best first.
const tvdb=new TVDBMetadata();
const tmdbSizes=new Map<number,{at:number;value:Promise<Record<number,number>|null>}>();
function tmdbSeasons(fetcher:typeof fetch,id:number):Promise<Record<number,number>|null>{
 const hit=tmdbSizes.get(id);if(hit&&Date.now()-hit.at<24*3600_000)return hit.value;
 const value=(async()=>{
  const key=process.env.TMDB_API_KEY,token=process.env.TMDB_ACCESS_TOKEN;if(!key&&!token)return null;
  const r=await fetcher('https://api.themoviedb.org/3/tv/'+id+(key?'?api_key='+encodeURIComponent(key):''),{headers:token&&!key?{Authorization:'Bearer '+token}:{},signal:AbortSignal.timeout(5000)});
  if(!r.ok)return null;
  const sizes:Record<number,number>={};
  for(const s of (await r.json() as any)?.seasons??[])if(Number.isSafeInteger(s?.season_number)&&s.season_number>0&&Number.isSafeInteger(s.episode_count)&&s.episode_count>0)sizes[s.season_number]=s.episode_count;
  return sizes;
 })();
 value.then(v=>{if(!v)tmdbSizes.delete(id);},()=>tmdbSizes.delete(id));tmdbSizes.set(id,{at:Date.now(),value});
 while(tmdbSizes.size>500)tmdbSizes.delete(tmdbSizes.keys().next().value!);
 return value;
}
/** Episodes in every season before this one, plus the episode; undefined when a season is missing or too short. */
export function runningNumber(sizes:Record<number,number>|null|undefined,season:number,episode:number):number|undefined {
 if(!sizes||!(season>=1)||!(episode>=1))return;
 if(sizes[season]!==undefined&&episode>sizes[season]!)return;
 let before=0;for(let s=1;s<season;s++){if(sizes[s]===undefined)return;before+=sizes[s]!;}
 return before+episode;
}
/** A range of episodes in a release title: "S01E1109-E1122", "1112-1122", "(01-28)". */
export function episodeRange(name:string):{from:number;to:number}|undefined {
 const m=/S\d{1,2}E(\d{1,4})\s*[-~]\s*E?(\d{1,4})(?!\d)/i.exec(name)??/(?:^|[\s(\[])(\d{1,4})\s*[-~]\s*(\d{1,4})(?=[\s)\]]|$)/.exec(name);
 if(!m)return;const from=Number(m[1]),to=Number(m[2]);
 return to>from&&to-from<=300?{from,to}:undefined;
}
/** The one episode a file or release name holds: "S02E10", "Show - 1157", "[Group] Show 1120 (WEB…)", "EP 12". */
export function fileEpisode(name:string):number|undefined {
 if(episodeRange(name))return;
 const m=/S\d{1,2}E(\d{1,4})(?!\d)/i.exec(name)??/\s-\s(\d{1,4})(?:v\d+)?(?=[\s\[(._]|$)/.exec(name)??/\b(?:EP|Episode)[\s.]?(\d{1,4})\b/i.exec(name)??/^\[[^\]]+\]\s+.+?\s(\d{2,4})(?=\s*[\[(])/.exec(name);
 const n=Number(m?.[1]);return Number.isSafeInteger(n)&&n>0?n:undefined;
}
/** The AniDB running numbers this season/episode can mean, best first: the kitsu:/mal: episode or the file's own number
 *  alone when there is one, else TVDB's absolute number, then Cinemeta's, TVDB's and TMDB's counts (duplicates merged). */
export async function runningNumbers(fetcher:typeof fetch,imdb:string,season:number,episode:number,hints:{filename?:string;animeEpisode?:number}={}):Promise<number[]> {
 if(hints.animeEpisode&&hints.animeEpisode>0)return [hints.animeEpisode];
 const base=hints.filename?hints.filename.split(/[\\/]/).pop()!:'';
 const fromFile=base?fileEpisode(base):undefined;
 // "S23E03" in a file name is a seasonal number, not the running one: the player's own, or another site's season cut
 // (a BD pack's "S03E04" while Cinemeta asks for S2E63). Only S01 (a long run filed as one season) or no season counts.
 const fileSeason=/S(\d{1,2})E\d{1,4}(?!\d)/i.exec(base)?.[1];
 const seasonal=fileSeason!==undefined&&Number(fileSeason)!==1;
 if(fromFile!==undefined&&!seasonal&&(season===1||fromFile!==episode))return [fromFile];
 const meta=await cinemetaMeta(fetcher,'series',imdb).catch(()=>null);
 const episodeId=meta?.episodeTvdb?.[season+':'+episode];
 const [absolute,tvdbSizes,tmdb]=await Promise.all([
  episodeId&&tvdb.configured?tvdb.absoluteNumber(episodeId).catch(()=>undefined):undefined,
  meta?.tvdbId&&tvdb.configured?tvdb.seasonSizes(meta.tvdbId).catch(()=>null):null,
  meta?.tmdbId?tmdbSeasons(fetcher,meta.tmdbId).catch(()=>null):null,
 ]);
 const out:number[]=absolute?[absolute]:[];
 for(const sizes of [meta?.seasons,tvdbSizes,tmdb]){const n=runningNumber(sizes,season,episode);if(n!==undefined&&!out.includes(n))out.push(n);}
 // addons that list a long run as one season (S01E1120) already send the running number
 if(season===1&&!out.includes(episode))out.push(episode);
 return out;
}
