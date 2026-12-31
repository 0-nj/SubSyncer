import { readFileSync } from 'node:fs';
import { canonicalLanguage } from './languages.js';
import { cinemetaMeta } from './cinemeta.js';
import { episodeRange, fileEpisode, runningNumbers } from './anime-numbering.js';
import { sameVideoFile, type PublicSubtitle } from './public-sources.js';
// AnimeTosho keeps the subtitle tracks of anime releases (Crunchyroll multi-sub ones carry Arabic). Ported from SubSense's
// AnimeToshoProvider and animetoshoXyzApi (MIT, NepiRaw/Stremio-SubSense): IMDb → AniDB through Fribb's anime-lists
// (assets/anime-imdb-anidb.json), the AniDB id's releases, then the attachments of the file holding the episode.
export const ANIMETOSHO_FEED='https://feed.animetosho.net/json';
export const ANIMETOSHO_STORAGE='https://storage.animetosho.net/';
const HEADERS={'User-Agent':'SubSyncer'};
const DETAILS_PER_SEARCH=4;
// [anidb id, TVDB season or null, TVDB episode offset, T(V)/M(ovie)/O(ther)]
type AnimeEntry=[number,number|null,number,string];
let animeIndex:Record<string,AnimeEntry[]>|null|undefined;
function entries(imdb:string):AnimeEntry[] {
 if(animeIndex===undefined){try{animeIndex=JSON.parse(readFileSync(new URL('../assets/anime-imdb-anidb.json',import.meta.url),'utf8')).imdb;}catch{animeIndex=null;}}
 return animeIndex?.[imdb]??[];
}
/** Whether Fribb's list maps this IMDb id to any AniDB anime. */
export function isAnimeImdb(imdb:string):boolean {return entries(imdb).length>0;}
export type AnimeTarget={aid:number;kind:'movie'}|{aid:number;kind:'episode';episode:number}|{aid:number;kind:'running'};
/** The AniDB anime for a Stremio IMDb id: a movie, a season AniDB lists on its own (episode within it), or a long run
 *  AniDB numbers 1..N (One Piece) covering every season below the first one a seasoned sibling claims. */
export function anidbTarget(type:string,imdb:string,season?:number,episode?:number):AnimeTarget|null {
 const list=entries(imdb);if(!list.length)return null;
 if(type==='movie'){const movie=list.find(e=>e[3]==='M')??(list.length===1?list[0]:undefined);return movie?{aid:movie[0],kind:'movie'}:null;}
 // Season 0 holds specials; AniDB files them under separate ids, never the long run.
 if(season===undefined||episode===undefined||season===0)return null;
 // A season aired in two halves is two AniDB entries (the second with an episode offset): the last half begun by this
 // episode, a TV entry before an OVA filed in the same season.
 const inSeason=list.filter(e=>e[1]===season),tv=inSeason.filter(e=>e[3]==='T');
 const half=(tv.length?tv:inSeason).filter(e=>e[2]<episode).reduce<AnimeEntry|undefined>((a,b)=>!a||b[2]>a[2]?b:a,undefined);
 const entry=half??inSeason[0]??(list.length===1&&season===1&&list[0]![1]!==null?list[0]:undefined);
 if(entry)return episode-entry[2]>0?{aid:entry[0],kind:'episode',episode:episode-entry[2]}:null;
 const running=list.filter(e=>e[3]==='T'&&e[1]===null);if(running.length!==1)return null;
 const claimed=list.filter(e=>e[3]==='T'&&e[1]!==null&&e[1]>0).map(e=>e[1]!);
 return season<(claimed.length?Math.min(...claimed):Infinity)?{aid:running[0]![0],kind:'running'}:null;
}
const timed=<T>(map:Map<string,{at:number;value:Promise<T>}>,key:string,ttl:number,load:()=>Promise<T>):Promise<T>=>{
 const hit=map.get(key);if(hit&&Date.now()-hit.at<ttl)return hit.value;
 const value=load();value.catch(()=>map.delete(key));map.set(key,{at:Date.now(),value});
 while(map.size>1000)map.delete(map.keys().next().value!);
 return value;
};
const releaseLists=new Map<string,{at:number;value:Promise<any[]>}>(),details=new Map<string,{at:number;value:Promise<any>}>();
async function feed(fetcher:typeof fetch,url:string):Promise<any> {
 const r=await fetcher(url,{headers:HEADERS,signal:AbortSignal.timeout(8000)});
 if(!r.ok)throw Error('AnimeTosho unavailable');return r.json();
}
/** Multi-sub (Crunchyroll) releases carry the most languages per fetch. */
const multiSub=(title:string)=>/multi[\s-]?subs?|multiple subtitle|\bmulti\b/i.test(title);
type Release={id:number;title:string};
const usable=(r:any):r is Release=>!!r&&Number.isSafeInteger(r.id)&&typeof r.title==='string'&&(r.metadata_fetched===true||r.status==='complete');
/** Releases holding episode n, single-episode ones first: the newest 100 of the anime, then a search by name for older ones. */
async function releasesFor(fetcher:typeof fetch,aid:number,name:string|undefined,n:number):Promise<Array<Release&{pack:boolean}>> {
 const pick=(list:any[])=>list.filter(usable).flatMap(r=>{
  const range=episodeRange(r.title);
  if(range)return range.from<=n&&n<=range.to?[{id:r.id,title:r.title,pack:true}]:[];
  return fileEpisode(r.title)===n?[{id:r.id,title:r.title,pack:false}]:[];
 });
 let found=pick(await timed(releaseLists,String(aid),30*60_000,async()=>(await feed(fetcher,ANIMETOSHO_FEED+'/v1/series/anidb/'+aid+'?limit=100'))?.data?.releases??[]));
 if(!found.some(r=>!r.pack)&&name){
  const q=name+' '+n;
  const searched=await timed(releaseLists,'q:'+aid+':'+q,30*60_000,async()=>{const list=await feed(fetcher,ANIMETOSHO_FEED+'?q='+encodeURIComponent(q));return (Array.isArray(list)?list:[]).filter((r:any)=>r?.anidb_aid===aid);}).catch(()=>[]);
  const known=new Set(found.map(r=>r.id));found=[...found,...pick(searched).filter(r=>!known.has(r.id))];
 }
 return found.sort((a,b)=>Number(a.pack)-Number(b.pack)||Number(multiSub(b.title))-Number(multiSub(a.title)));
}
/** Subtitle tracks of the file holding the episode, in the given languages; ASS from Crunchyroll mostly. A pack's
 *  tracks come from the file named for the episode. A long run is searched under every running number it can mean. */
export async function animetoshoSearch(fetcher:typeof fetch,type:string,imdb:string,season:string|undefined,episode:string|undefined,languages:string[],hints:{filename?:string;animeEpisode?:number;videoSize?:number}={}):Promise<PublicSubtitle[]> {
 const s=season===undefined?undefined:Number(season),e=episode===undefined?undefined:Number(episode);
 const target=anidbTarget(type,imdb,s,e);
 if(!target)return [];
 let picked:Array<Release&{pack:boolean;n?:number}>=[];
 if(target.kind==='movie'){
  const list=await timed(releaseLists,String(target.aid),30*60_000,async()=>(await feed(fetcher,ANIMETOSHO_FEED+'/v1/series/anidb/'+target.aid+'?limit=100'))?.data?.releases??[]);
  picked=list.filter((r:any)=>usable(r)&&!(r as any).is_batch).map((r:Release)=>({id:r.id,title:r.title,pack:false})).sort((a:Release,b:Release)=>Number(multiSub(b.title))-Number(multiSub(a.title))).slice(0,DETAILS_PER_SEARCH);
 } else {
  const numbers=target.kind==='episode'?[target.episode]:await runningNumbers(fetcher,imdb,s!,e!,hints);
  const name=(await cinemetaMeta(fetcher,'series',imdb).catch(()=>null))?.name;
  const lists=await Promise.all(numbers.slice(0,3).map(n=>releasesFor(fetcher,target.aid,name,n).then(list=>list.map(r=>({...r,n}))).catch(()=>[])));
  // the best releases of each candidate number in turn, so a wrong numbering cannot take every slot
  for(let i=0;picked.length<DETAILS_PER_SEARCH&&lists.some(l=>l.length>i);i++)for(const l of lists)if(l[i]&&picked.length<DETAILS_PER_SEARCH&&!picked.some(p=>p.id===l[i]!.id&&p.n===l[i]!.n))picked.push(l[i]!);
 }
 const wanted=new Set(languages.map(l=>canonicalLanguage(l))),seen=new Set<string>(),out:PublicSubtitle[]=[];
 // the details in parallel: one after another, they miss the playback budget on a cold search
 const fetched=await Promise.all(picked.map(release=>timed(details,String(release.id),6*3600_000,()=>feed(fetcher,ANIMETOSHO_FEED+'?show=torrent&id='+release.id)).catch(()=>null)));
 for(const [i,release] of picked.entries()){
  const files:any[]=fetched[i]?.files??[];
  for(const file of files){
   const fileName=String(file?.filename??file?.name??'');
   if(release.pack&&fileEpisode(fileName.split('/').pop()!)!==release.n)continue;
   for(const a of file?.attachments??[]){
    const info=a?.info??{},language=canonicalLanguage(String(info.language_code??''));
    if(a?.type!=='subtitle'||info.forced||!wanted.has(language)||typeof a.url!=='string'||!a.url.startsWith(ANIMETOSHO_STORAGE))continue;
    const releaseName=(release.pack?fileName.split('/').pop()!:release.title).slice(0,500);
    const key=language+':'+String(info.title??'')+':'+releaseName;if(seen.has(key))continue;seen.add(key);
    out.push({id:String(a.id),language,release:releaseName,url:a.url,...(sameVideoFile(fileName,file?.size,hints)?{sameFile:true}:{})});
   }
  }
 }
 return out;
}
