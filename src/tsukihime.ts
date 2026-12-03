import { canonicalLanguage } from './languages.js';
import { anidbTarget } from './animetosho.js';
import { fileEpisode, runningNumbers } from './anime-numbering.js';
import {sameVideoFile,type PublicSubtitle} from './public-sources.js';
// TsukiHime (tsukihime.org): an open index of anime releases that keeps every subtitle track of every file, with each
// track's language and title (Crunchyroll/Netflix multi-sub releases carry Arabic). No key. API learned from its
// OpenAPI document; the flow follows BttrSubs' description (jager-gg/BttrSubs, docs/how-it-works.md), written anew here.
// Its stated limit is ~200 requests a minute per IP; this server keeps to 100.
export const TSUKIHIME_API='https://api.tsukihime.org/v1';
export const TSUKIHIME_STORAGE='https://storage.tsukihime.org/';
const HEADERS={Accept:'application/json','User-Agent':'SubSyncer'};
/** Releases opened per episode (one request each), likeliest first. */
const RELEASES_PER_SEARCH=4;
/** Tracks of signs and songs alone are not a language's subtitles. */
const PARTIAL=/\b(signs?|songs?|s\s*&\s*s|forced|karaoke|lyrics|op\s*\/?\s*ed|commentary)\b/i;
const VIDEO=/\.(mkv|mp4|avi|m4v|webm|ts)$/i;
const TEXT=/^(ass|ssa|srt|vtt|subrip|webvtt)$/i;

const sent:number[]=[];
/** 100 requests a minute at most; past that the search answers nothing rather than queue behind the player. */
function allow():void {
 const now=Date.now();while(sent.length&&now-sent[0]!>60_000)sent.shift();
 if(sent.length>=100)throw Error('TsukiHime pace reached');
 sent.push(now);
}
const timed=<T>(map:Map<string,{at:number;value:Promise<T>}>,key:string,ttl:number,load:()=>Promise<T>):Promise<T>=>{
 const hit=map.get(key);if(hit&&Date.now()-hit.at<ttl)return hit.value;
 const value=load();value.catch(()=>map.delete(key));map.set(key,{at:Date.now(),value});
 while(map.size>2000)map.delete(map.keys().next().value!);
 return value;
};
const animes=new Map<string,{at:number;value:Promise<number|null>}>(),episodes=new Map<string,{at:number;value:Promise<any[]>}>(),torrents=new Map<string,{at:number;value:Promise<any>}>();
async function get(fetcher:typeof fetch,path:string):Promise<any> {
 allow();
 const r=await fetcher(TSUKIHIME_API+path,{headers:HEADERS,signal:AbortSignal.timeout(8000)});
 if(r.status===404){await r.arrayBuffer().catch(()=>{});return null;}
 if(!r.ok)throw Error('TsukiHime unavailable');
 return r.json();
}
/** TsukiHime's own anime id for an AniDB id (kept a month: it never changes). */
const animeId=(fetcher:typeof fetch,aid:number)=>timed(animes,String(aid),30*86400_000,async()=>{
 const a=await get(fetcher,'/animes/anidb/'+aid);const id=a?.id??a?.anime?.id??a?.results?.[0]?.id;
 return Number.isSafeInteger(id)?id as number:null;
});
/** The storage address of a track: TsukiHime's own extractions, or the Anime Tosho archive it mirrors. */
export function tsukihimeTrackUrl(trackId:number,tosho:boolean):string {
 return TSUKIHIME_STORAGE+(tosho?'tosho/attach/':'attach/')+trackId.toString(16).toUpperCase().padStart(8,'0')+'/'+trackId+'.xz';
}
const bare=(name:string)=>name.toLowerCase().replace(/\.(mkv|mp4|avi|m4v|webm)$/,'');
const langs=(v:unknown):string[]=>Array.isArray(v)?v.map(x=>canonicalLanguage(String(x))):[];

/** The AniDB entry and episode number for a Stremio episode: a season AniDB lists on its own, or a long run's number. */
export async function anidbEpisode(fetcher:typeof fetch,type:string,imdb:string,season:string|undefined,episode:string|undefined,hints:{filename?:string;animeEpisode?:number}={}):Promise<{aid:number;n:number}|null> {
 if(type!=='series'||!season||!episode)return null;
 const target=anidbTarget(type,imdb,Number(season),Number(episode));
 if(!target||target.kind==='movie')return null;
 if(target.kind==='episode')return {aid:target.aid,n:target.episode};
 const n=(await runningNumbers(fetcher,imdb,Number(season),Number(episode),hints).catch(()=>[]))[0];
 return n?{aid:target.aid,n}:null;
}

/** The subtitle tracks TsukiHime holds for an anime episode in the wanted languages. */
export async function tsukihimeSearch(fetcher:typeof fetch,type:string,imdb:string,season:string|undefined,episode:string|undefined,languages:string[],hints:{filename?:string;animeEpisode?:number;videoSize?:number}={}):Promise<PublicSubtitle[]> {
 const place=await anidbEpisode(fetcher,type,imdb,season,episode,hints);if(!place)return [];
 const id=await animeId(fetcher,place.aid);if(!id)return [];
 const list=await timed(episodes,id+':'+place.n,6*3600_000,async()=>{const e=await get(fetcher,'/animes/'+id+'/episodes/'+place.n+'?limit=100');return Array.isArray(e?.results)?e.results:[];});
 const wanted=new Set(languages.map(canonicalLanguage));
 const holds=(r:any)=>langs(r?.sublangs).filter(l=>wanted.has(l)).length;
 const playing=hints.filename?bare(hints.filename.split(/[\\/]/).pop()!):undefined;
 const isPlaying=(r:any)=>(playing!==undefined&&bare(String(r?.name??''))===playing)||(hints.videoSize!==undefined&&Number(r?.totalsize)===hints.videoSize);
 // a release whose name gives another episode goes last (the index files some under the wrong number)
 const other=(r:any)=>{const n=fileEpisode(String(r?.name??''));return n!==undefined&&n!==place.n&&n!==Number(episode);};
 const picked=list.filter((r:any)=>Number.isSafeInteger(r?.id)&&holds(r)>0)
  .sort((a:any,b:any)=>Number(isPlaying(b))-Number(isPlaying(a))||Number(other(a))-Number(other(b))||holds(b)-holds(a))
  .slice(0,RELEASES_PER_SEARCH);
 // the details in parallel: one after another they miss the playback budget on a cold search
 const details=await Promise.all(picked.map((r:any)=>timed(torrents,String(r.id),30*86400_000,()=>get(fetcher,'/torrents/'+r.id)).catch(()=>null)));
 const out:PublicSubtitle[]=[],seen=new Set<string>();
 for(const [i,release] of picked.entries()){
  const detail=details[i];if(!detail)continue;
  const files:any[]=(Array.isArray(detail.files)?detail.files:[]).filter((f:any)=>VIDEO.test(String(f?.filename??'')));
  const fits=(f:any)=>{const n=fileEpisode(String(f.filename).split('/').pop()!);return n===place.n||n===Number(episode);};
  // one video file: taken unless its name gives another episode; a pack: the file named for the episode
  const file=files.length===1?(fileEpisode(String(files[0].filename).split('/').pop()!)===undefined||fits(files[0])?files[0]:undefined):files.find(fits);
  if(!file)continue;
  const tosho=detail.animetosho===true||release.animetosho===true;
  const name=String(file.filename).split('/').pop()!.replace(VIDEO,'').slice(0,500);
  for(const a of Array.isArray(file.attachments)?file.attachments:[]){
   const info=a?.info??{},language=canonicalLanguage(String(info.lang??''));
   if(a?.type!==1||!Number.isSafeInteger(a.id)||!TEXT.test(String(info.codec??''))||info.forced===1||!wanted.has(language)||PARTIAL.test(String(info.name??'')))continue;
   const key=a.id+':'+language;if(seen.has(key))continue;seen.add(key);
   out.push({id:(tosho?'t':'')+a.id,language,release:name,url:tsukihimeTrackUrl(a.id,tosho),...(sameVideoFile(String(file.filename),file.size??file.filesize,hints)?{sameFile:true}:{})});
  }
 }
 return out;
}
