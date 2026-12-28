import { canonicalLanguage } from './languages.js';
import type { PublicSubtitle } from './public-sources.js';
// TheSubtitleDB (thesubtitledb.org): a free subtitle database with an open API by IMDb id, already narrowed to the
// episode. No key. Rows it marks as AI-made (transcribed or translated) are flagged ai, so "hide AI" installs drop them.
export const THESUBTITLEDB_API='https://api.thesubtitledb.org';
/** The operator's TheSubtitleDB key (THESUBTITLEDB_API_KEY, "sdb_…"), sent as a Bearer token for every language: it raises
 *  the shared rate limit, results are the same. Unset = keyless, as before. */
const apiKey=()=>{const key=process.env.THESUBTITLEDB_API_KEY?.trim();return key&&/^sdb_[A-Za-z0-9]{16,64}$/.test(key)?key:undefined;};
export function thesubtitledbHeaders(accept='application/json'):Record<string,string>{
 const key=apiKey();
 return {Accept:accept,'User-Agent':'SubSyncer',...(key?{Authorization:'Bearer '+key}:{})};
}
/** Downloads (2026-12-23): 1,000 an hour for this server without a key, 100,000 a day with the operator's. Each answer
 *  says what is left, so files are taken without the key until the hour is nearly used, then with it until the hour ends. */
const KEYLESS_MARGIN=25,KEY_REST_MS=3600_000;
let keyless={remaining:Infinity,resetAt:0},keyRestsUntil=0,keyedUntil=0;
export function resetThesubtitledbLimits(){keyless={remaining:Infinity,resetAt:0};keyRestsUntil=0;keyedUntil=0;}
const limitHeader=(r:Response,name:string)=>{const v=r.headers.get(name);return v!==null&&/^\d+$/.test(v.trim())?Number(v):undefined;};
/** One file. `keyed` files carry invisible marks between words (U+200B, U+2060): see withoutKeyMarks. */
export async function thesubtitledbFile(get:(url:string,init:RequestInit)=>Promise<Response>,url:string):Promise<{response:Response;keyed:boolean}> {
 const plain={'User-Agent':'SubSyncer'};
 const ask=async(key?:string):Promise<Response>=>{
  // The limit is on the redirect, not on the file behind it; that file is on another host, which never gets the key.
  const r=await get(url,{headers:key?{...plain,Authorization:'Bearer '+key}:plain,redirect:'manual'});
  if(!key){
   const remaining=limitHeader(r,'ratelimit-remaining'),reset=limitHeader(r,'ratelimit-reset')??limitHeader(r,'retry-after');
   if(r.status===429)keyless={remaining:0,resetAt:Date.now()+Math.min(3600,reset??60)*1000};
   else if(remaining!==undefined&&reset!==undefined)keyless={remaining,resetAt:Date.now()+Math.min(3600,reset)*1000};
  }
  const location=r.status>=300&&r.status<400?r.headers.get('location'):null;
  if(!location)return r;
  await r.arrayBuffer().catch(()=>{});
  return get(new URL(location,url).href,{headers:plain});
 };
 const usable=()=>Date.now()>=keyRestsUntil?apiKey():undefined;
 const withKey=async(key:string):Promise<{response:Response;keyed:boolean}|undefined>=>{
  if(Date.now()>=keyedUntil){keyedUntil=keyless.resetAt;console.log(JSON.stringify({event:'thesubtitledb_key_used',remaining:keyless.remaining,minutes:Math.ceil((keyless.resetAt-Date.now())/60000)}));}
  const response=await ask(key);
  if(response.status!==401&&response.status!==403&&response.status!==429)return {response,keyed:true};
  // Revoked, expired or used up: left alone for an hour. The limit without a key is advisory, so that way stays open.
  keyRestsUntil=Date.now()+KEY_REST_MS;await response.arrayBuffer().catch(()=>{});
  console.warn(JSON.stringify({event:'thesubtitledb_key_refused',status:response.status}));return undefined;
 };
 const key=usable();
 if(key&&keyless.remaining<=KEYLESS_MARGIN&&Date.now()<keyless.resetAt){const found=await withKey(key);if(found)return found;}
 const response=await ask(),fallback=response.status===429?usable():undefined;
 if(fallback){const found=await withKey(fallback);if(found){await response.arrayBuffer().catch(()=>{});return found;}}
 return {response,keyed:false};
}
/** The text of a keyed file as it comes without the key: some players draw the marks as boxes or break lines at them. */
export function withoutKeyMarks(text:string):string{return text.replace(/[\u200b\u2060]/g,'');}
const PER_LANGUAGE=30;
/** Languages asked per search at most: the API's limit is shared by every language in one ask, so each asks alone. */
const MAX_LANGUAGES=4;
const TEXT=new Set(['srt','ass','ssa','vtt']);
/** Its codes where they differ from ours (OpenSubtitles' older two-letter ones). */
const TO_API:Record<string,string>={'pt-br':'pb','zh-tw':'zt'};
const FROM_API:Record<string,string>={pb:'pt-br',zt:'zh-tw',sp:'es',ea:'es'};
/** Codes asked besides the language's own: Latin American Spanish is filed apart, as `ea`. */
const ALSO:Record<string,string[]>={es:['ea']};
type Row=PublicSubtitle&{durationS?:number};
const lists=new Map<string,{at:number;value:Promise<Row[]>}>();
/** Rows filed under the wrong title or episode (a 90-minute film among an hour-long episode's uploads, another
 *  episode's subtitle): their length is far from the typical one. The typical length is the median of every row found
 *  for the title (all languages, all lookups), taken only with 3 or more timed rows; a row with no length is kept. */
export function dropWrongLength<T extends {durationS?:number}>(rows:T[],tolerance=0.25):T[] {
 const timed=rows.map(r=>r.durationS).filter((d):d is number=>typeof d==='number'&&d>0).sort((a,b)=>a-b);
 if(timed.length<3)return rows;
 const mid=timed.length>>1,median=timed.length%2?timed[mid]!:(timed[mid-1]!+timed[mid]!)/2;
 return rows.filter(r=>!(typeof r.durationS==='number'&&r.durationS>0)||Math.abs(r.durationS-median)<=median*tolerance);
}
const aiMade=(row:any)=>row?.ai_transcribed===true||(row?.ai!==undefined&&row?.ai!==null&&row?.ai!==false&&row?.ai!=='');

/** Where to look a title up: by IMDb id or TMDB id (tmdb:123), and for anime also by the AniDB entry's own episode
 *  number (One Piece 1100 where IMDb says S22E15), which finds uploads filed under the anime's numbering. */
export function thesubtitledbPaths(type:string,id:string,season:string|undefined,episode:string|undefined,anime?:{aid:number;n:number}|null):Array<{path:string;anime:boolean}> {
 const series=type==='series';
 if(series&&(!season||!episode))return [];
 const ep=series?'/season/'+Number(season)+'/episode/'+Number(episode):'';
 const out:Array<{path:string;anime:boolean}>=[];
 if(/^tt\d+$/.test(id))out.push({path:'/v1/by-imdb/'+id+ep,anime:false});
 else if(/^tmdb:\d+$/.test(id))out.push({path:'/v1/by-tmdb/'+(series?'tv':'movie')+'/'+id.slice(5)+ep,anime:false});
 if(series&&anime&&Number.isSafeInteger(anime.aid)&&anime.n>0)out.push({path:'/v1/by-anidb/'+anime.aid+'/episode/'+anime.n,anime:true});
 return out;
}
export async function thesubtitledbSearch(fetcher:typeof fetch,type:string,id:string,season:string|undefined,episode:string|undefined,languages:string[],anime?:{aid:number;n:number}|null):Promise<PublicSubtitle[]> {
 const series=type==='series';
 const asked=[...new Set(languages.map(canonicalLanguage))].slice(0,MAX_LANGUAGES);
 const lookups=thesubtitledbPaths(type,id,season,episode,anime).flatMap(p=>asked.flatMap(language=>[TO_API[language]??language,...(ALSO[language]??[])].map(code=>({...p,language,code}))));
 const results=await Promise.all(lookups.map(({path,anime,language,code})=>{
  const key=path+'|'+code;
  const hit=lists.get(key);if(hit&&Date.now()-hit.at<6*3600_000)return hit.value;
  const value=(async()=>{
   const r=await fetcher(THESUBTITLEDB_API+path+'?limit='+PER_LANGUAGE+'&lang='+encodeURIComponent(code)+'&client=subsyncer',{headers:thesubtitledbHeaders(),signal:AbortSignal.timeout(8000)});
   // 404: it has nothing for this title
   if(r.status===404){await r.arrayBuffer().catch(()=>{});return [];}
   if(!r.ok)throw Error('TheSubtitleDB unavailable');
   const items=(await r.json() as any)?.subtitles?.items;
   return (Array.isArray(items)?items:[]).flatMap((row:any):Row[]=>{
    if(!Number.isSafeInteger(row?.id)||row.language!==code||!TEXT.has(String(row.format??'').toLowerCase()))return [];
    if(canonicalLanguage(FROM_API[row.language]??row.language)!==language)return [];
    // the API narrows by episode, and says so per row too (an AniDB lookup's rows carry the anime's own numbering)
    if(series&&!anime&&((row.season!=null&&Number(row.season)!==Number(season))||(row.episode!=null&&Number(row.episode)!==Number(episode))))return [];
    return [{id:String(row.id),language,release:String(row.release_name??'').trim().slice(0,500),url:THESUBTITLEDB_API+'/get/'+row.id,...(aiMade(row)?{ai:true}:{}),...(Number(row.duration_s)>0?{durationS:Number(row.duration_s)}:{})}];
   });
  })();
  value.catch(()=>lists.delete(key));lists.set(key,{at:Date.now(),value});
  while(lists.size>4000)lists.delete(lists.keys().next().value!);
  return value;
 }));
 const seen=new Set<string>();
 return dropWrongLength(results.flat().filter(row=>!seen.has(row.id)&&!!seen.add(row.id))).map(({durationS:_,...row})=>row);
}
