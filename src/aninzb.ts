import { canonicalLanguage } from './languages.js';
import { anidbEpisode } from './tsukihime.js';
import { sameVideoFile, type PublicSubtitle } from './public-sources.js';
// aninzb (aninzb.moe): an open index of anime releases on usenet that extracts the subtitle tracks of the releases it
// processes itself (newer releases only). No key; "no rate limits at the moment, but please be reasonable".
// Looked up by AniDB id + episode only: its name search is loose (a "Frieren" search returns other shows).
export const ANINZB_API='https://api.aninzb.moe';
export const ANINZB_FILES=ANINZB_API+'/files/';
const HEADERS={Accept:'application/json','User-Agent':'SubSyncer'};
const RELEASES_PER_SEARCH=6;
const lists=new Map<string,{at:number;value:Promise<any[]>}>();
const sent:number[]=[];
function allow():void {
 const now=Date.now();while(sent.length&&now-sent[0]!>60_000)sent.shift();
 if(sent.length>=30)throw Error('aninzb pace reached');
 sent.push(now);
}
/** A track file's language, by the code before its extension ("….3.ara.ass"). */
export function aninzbTrackLanguage(url:string):string|undefined {
 let name:string;try{name=decodeURIComponent(new URL(url).pathname.split('/').pop()??'');}catch{return;}
 const code=/\.\d+\.([a-z]{2,3}(?:-[a-z]{2,4})?)\.(?:ass|ssa|srt|vtt)$/i.exec(name)?.[1];
 return code?canonicalLanguage(code):undefined;
}
const bare=(name:string)=>name.toLowerCase().replace(/\.(mkv|mp4|avi|m4v|webm)$/,'');

/** The release tracks aninzb holds for an anime episode: a language is taken from a release only when that release has
 *  exactly one track in it (with two there's no telling the full subtitles from the signs). */
export async function aninzbSearch(fetcher:typeof fetch,type:string,imdb:string,season:string|undefined,episode:string|undefined,languages:string[],hints:{filename?:string;animeEpisode?:number;videoSize?:number}={}):Promise<PublicSubtitle[]> {
 const place=await anidbEpisode(fetcher,type,imdb,season,episode,hints);if(!place)return [];
 const key=place.aid+':'+place.n;
 let hit=lists.get(key);
 if(!hit||Date.now()-hit.at>6*3600_000){
  const value=(async()=>{
   allow();
   const r=await fetcher(ANINZB_API+'/?anidb='+place.aid+'&episode='+place.n+'&source=release',{headers:HEADERS,signal:AbortSignal.timeout(8000)});
   if(r.status===404){await r.arrayBuffer().catch(()=>{});return [];}
   if(!r.ok)throw Error('aninzb unavailable');
   const items=(await r.json() as any)?.items;
   return (Array.isArray(items)?items:[]).filter((x:any)=>Number(x?.anidb)===place.aid&&Number(x?.episode)===place.n&&Array.isArray(x?.subtitles)&&x.subtitles.length&&typeof x.filename==='string');
  })();
  value.catch(()=>lists.delete(key));hit={at:Date.now(),value};lists.set(key,hit);
  while(lists.size>2000)lists.delete(lists.keys().next().value!);
 }
 const items=await hit.value;
 const wanted=new Set(languages.map(canonicalLanguage));
 const playing=hints.filename?bare(hints.filename.split(/[\\/]/).pop()!):undefined;
 const out:PublicSubtitle[]=[];
 for(const item of [...items].sort((a,b)=>Number(bare(b.filename)===playing)-Number(bare(a.filename)===playing)).slice(0,RELEASES_PER_SEARCH)){
  const byLanguage=new Map<string,string[]>();
  for(const url of item.subtitles){
   if(typeof url!=='string'||!url.startsWith(ANINZB_FILES))continue;
   const language=aninzbTrackLanguage(url);if(language&&wanted.has(language))byLanguage.set(language,[...(byLanguage.get(language)??[]),url]);
  }
  for(const [language,urls] of byLanguage){
   if(urls.length!==1)continue;
   const url=urls[0]!,id=url.slice(ANINZB_FILES.length).replace(/[^\w.-]+/g,'_').slice(-120);
   out.push({id,language,release:item.filename.replace(/\.(mkv|mp4|avi|m4v|webm)$/i,'').slice(0,500),url,...(sameVideoFile(item.filename,item.size,hints)?{sameFile:true}:{})});
  }
 }
 return out;
}
