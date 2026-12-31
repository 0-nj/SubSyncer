/**
 * Stream matching for the streams wrapper, set like the owner's AIOStreams "Matching" filters (own code; AIOStreams
 * is AGPL, only its behaviour is followed). Every request type (movie, series, anime) and every addon:
 *   Title          exact (similarity 1): the stream's title, folded (ASCII, "&" = "and", letters/digits/"+", lower
 *                  case), must equal one of the title's TMDB names (original, translations, alternative titles).
 *                  A title that cannot be read is left out. Each part of "A / B", "A aka B", "A (B)" is tried, and
 *                  a country tag is put back when a known name carries it ("The Office US").
 *   Ambiguous      discard: when TMDB has another title of the same name and the requested one is not the oldest,
 *                  a stream stays only when its year, country tag or episode title confirms it (The Office UK/US).
 *   Year           tolerance 1; films need a year (strict for movies only); a series year must be one the show aired
 *                  in (±1), multi-season packs exempt.
 *   Season/episode not strict: a film naming an episode is left out; a series stream naming another season or
 *                  episode is left out (absolute numbers allowed); one naming neither stays.
 *   Episode title  0.85: a release naming its episode must name the requested one (any language TMDB has), unless
 *                  its own language is not among those names.
 *   Language       a stream with no language of its own takes the language of the name it matched (not English,
 *                  not Japanese for anime).
 * Plus: an IMDb id named in the file or text must be the requested one. Only for IMDb ids, with TMDB_API_KEY.
 */
import {publicFetch} from './public-fetch.js';

export const MATCHING={title:{threshold:1,ambiguous:'discard' as const},year:{tolerance:1,strictTypes:['movie'],useInitialAirDate:false},
 seasonEpisode:{strict:false},episodeTitle:{threshold:0.85},languageInference:true};
const TTL_MS=24*3600_000,MISS_MS=3600_000,MAX_TITLES=100;

export interface Name {title:string;lang?:string}
export interface TitleInfo {
 id?:number;titles:Name[];year?:number;yearEnd?:number;releaseYears?:number[];seasons:{n:number;count:number}[];
 country?:string;conflicts?:{year?:number}[];originalLanguage?:string;
}
const cache=new Map<string,{value:unknown;expires:number}>();
function remember<T>(key:string,value:T,ms:number):T{if(cache.size>4000)cache.clear();cache.set(key,{value,expires:Date.now()+ms});return value;}
function recall<T>(key:string):{hit:boolean;value?:T}{const e=cache.get(key);return e&&e.expires>Date.now()?{hit:true,value:e.value as T}:{hit:false};}

// ------------------------------------------------------------------------------------------- names
/** "Amélie & Nino: Part 2" → "amelieandninopart2" */
export function normaliseTitle(title:string):string{
 return title.normalize('NFKD').replace(/[̀-ͯ]/g,'').replace(/ß/g,'ss').replace(/[æÆ]/g,'ae').replace(/[œŒ]/g,'oe').replace(/[øØ]/g,'o')
  .replace(/&/g,'and').replace(/[^\p{L}\p{N}+]/gu,'').toLowerCase();
}
/** Names longer than this are cut before matching: no real title is this long, and likeness() is |a|·|b|. */
const MAX_MATCH_CHARS=200,MAX_MATCH_PARTS=8;
/** 0–1 likeness of two normalised names (a change = two edits, as an insert plus a delete). With `min`, any pair that
 *  cannot reach it returns 0 early: the length gap alone caps the result at 2·min(|a|,|b|)/(|a|+|b|), and a DP row
 *  whose smallest distance is already past the allowed edits can only grow. Results at or above `min` are exact. */
export function likeness(a:string,b:string,min=0):number{
 if(a===b)return 1;
 const total=a.length+b.length;if(!total)return 1;
 if(min>0&&2*Math.min(a.length,b.length)/total<min)return 0;
 const maxEdits=min>0?Math.floor(total*(1-min)+1e-9):Infinity;
 let prev=new Uint32Array(b.length+1),row=new Uint32Array(b.length+1);
 for(let j=0;j<=b.length;j++)prev[j]=j;
 for(let i=1;i<=a.length;i++){
  row[0]=i;let low=i;
  for(let j=1;j<=b.length;j++){const v=Math.min(prev[j]!+1,row[j-1]!+1,prev[j-1]!+(a[i-1]===b[j-1]?0:2));row[j]=v;if(v<low)low=v;}
  if(low>maxEdits)return 0;
  [prev,row]=[row,prev];
 }
 return (total-prev[b.length]!)/total;
}
const COUNTRIES:Record<string,string[]>={US:['USA','America'],UK:['GB','Britain'],AU:['Australia'],NZ:['New Zealand'],CA:['Canada'],IE:['Ireland'],IN:['India'],FR:['France'],DE:['Germany'],JP:['Japan'],KR:['Korea'],BR:['Brazil'],MX:['Mexico'],ES:['Spain'],IT:['Italy'],NL:['Netherlands'],SE:['Sweden'],DK:['Denmark'],NO:['Norway']};
const COUNTRY_TAG=new RegExp(`(?:^|[\\s._\\-(\\[])(${Object.keys(COUNTRIES).join('|')})(?=$|[\\s._\\-)\\]])`);
/** "UK" and "GB" are one place; TMDB writes GB. */
export const countryCode=(c?:string)=>{const u=c?.toUpperCase();return u==='GB'?'UK':u||undefined;};
/** The country tag right after a title in a release name ("The.Office.US.S01E01" → US). */
export function countryTag(parsedTitle:string|undefined,release:string|undefined):string|undefined{
 const rest=release&&parsedTitle?release.replace(/[._]/g,' ').slice(release.replace(/[._]/g,' ').toLowerCase().indexOf(parsedTitle.toLowerCase())+parsedTitle.length,undefined).slice(0,12):'';
 const fromRest=COUNTRY_TAG.exec(' '+rest)?.[1];if(fromRest)return fromRest;
 return parsedTitle?COUNTRY_TAG.exec(parsedTitle.trim().split(/\s+/).at(-1)!)?.[1]:undefined;
}

/** The known names in comparable form, kept with their list: one list is compared with hundreds of rows. */
const normalised=new WeakMap<Name[],(Name&{norm:string})[]>();
function knownNames(names:Name[]):(Name&{norm:string})[]{
 let known=normalised.get(names);
 if(!known){known=names.map(n=>({...n,norm:normaliseTitle(n.title)})).filter(n=>n.norm);normalised.set(names,known);}
 return known;
}
/**
 * A quick look before the slow reading of a release name: false when none of the names is written in the text, so
 * matchTitle (exact) could not match it. A country at the end of a name may be missing, as matchTitle puts it back.
 */
export function mentionsTitle(names:Name[]):(text:string)=>boolean{
 const countries=Object.entries(COUNTRIES).flat(2).map(normaliseTitle),wanted=new Set<string>();
 for(const {norm} of knownNames(names)){wanted.add(norm);for(const c of countries)if(norm.length>c.length&&norm.endsWith(c))wanted.add(norm.slice(0,-c.length));}
 return text=>{const plain=normaliseTitle(text);for(const w of wanted)if(plain.includes(w))return true;return false;};
}

export interface TitleMatch {matched:boolean;lang?:string;country?:string}
/**
 * Exact (threshold 1) or near (below 1) match of a stream's title against the known names. Tries the title
 * as read, its parts around "/", "|", "aka" and a closing "(…)", and without a trailing country tag; a tag
 * a known name carries is put back.
 */
export function matchTitle(parsed:string|undefined,names:Name[],release?:string,threshold=MATCHING.title.threshold):TitleMatch{
 if(!parsed)return {matched:false};
 parsed=parsed.slice(0,MAX_MATCH_CHARS);
 const known=knownNames(names);
 const tag=countryTag(parsed,release);
 const bare=tag?parsed.replace(new RegExp(`[\\s._\\-(\\[]*${tag}[)\\]]?\\s*$`),'').trim():parsed;
 const parts=new Set<string>();
 for(const t of [parsed,bare]){parts.add(t);for(const re of [/\s*[\/|]\s*/,/[\s.\-([]+a[\s.]?k[\s.]?a[\s.)\-\]]+/i,/\s*\(([^)]+)\)$/]){const p=t.split(re);if(p.length>1)for(const x of p)if(x?.trim())parts.add(x.trim());}}
 for(const p of [...new Set([...parts].map(normaliseTitle).filter(Boolean))].slice(0,MAX_MATCH_PARTS)){
  const forms=[p,...(tag?[tag,...(COUNTRIES[tag]??[])].map(x=>p+normaliseTitle(x)):[])];
  for(const f of forms){
   const hit=threshold>=1?known.find(n=>n.norm===f):known.find(n=>likeness(f,n.norm,threshold)>=threshold);
   if(hit)return {matched:true,lang:hit.lang,...(tag&&f===p?{country:tag}:{})};
  }
 }
 return {matched:false};
}
/** Kept for callers that only ask yes/no (85% likeness). */
export function titleMatches(parsed:string|undefined,titles:string[],threshold=0.85):boolean{return matchTitle(parsed,titles.map(title=>({title})),undefined,threshold).matched;}

// ------------------------------------------------------------------------------------------- TMDB
const yearOf=(d:unknown)=>{const y=Number(String(d??'').slice(0,4));return y>1800&&y<3000?y:undefined;};
async function tmdb(path:string,key:string):Promise<any>{
 const r=await publicFetch('https://api.themoviedb.org/3'+path+(path.includes('?')?'&':'?')+'api_key='+encodeURIComponent(key),{signal:AbortSignal.timeout(4000),maxBytes:3_000_000});
 if(!r.ok)throw Error('tmdb '+r.status);return await r.json();
}
/** Names, years, seasons, country and same-name titles for an IMDb id. null = unknown. */
export async function tmdbInfo(imdbId:string,type:'movie'|'series',key=process.env.TMDB_API_KEY):Promise<TitleInfo|null>{
 if(!key||!/^tt\d+$/.test(imdbId))return null;
 const ck='info:'+type+imdbId,c=recall<TitleInfo|null>(ck);if(c.hit)return c.value??null;
 try{
  const found=await tmdb('/find/'+imdbId+'?external_source=imdb_id',key);
  const kind=type==='movie'?'movie':'tv',id=(type==='movie'?found.movie_results:found.tv_results)?.[0]?.id;
  if(!id)return remember(ck,null,MISS_MS);
  const d=await tmdb('/'+kind+'/'+id+'?append_to_response=alternative_titles,translations',key);
  const names:Name[]=[{title:d.title??d.name,lang:'en'},{title:d.original_title??d.original_name,lang:d.original_language},
   ...((d.alternative_titles?.titles??d.alternative_titles?.results)??[]).map((t:any)=>({title:t?.title})),
   ...(d.translations?.translations??[]).map((t:any)=>({title:t?.data?.title||t?.data?.name,lang:t?.iso_639_1}))];
  const seen=new Set<string>(),titles:Name[]=[];
  for(const n of names){if(typeof n.title!=='string'||!n.title.trim())continue;const k=n.title.trim()+'|'+(n.lang??'');if(seen.has(k))continue;seen.add(k);titles.push({title:n.title.trim(),...(n.lang?{lang:n.lang}:{})});if(titles.length>=MAX_TITLES)break;}
  if(!titles.length)return remember(ck,null,MISS_MS);
  const year=yearOf(d.release_date??d.first_air_date);
  const seasons=Array.isArray(d.seasons)?d.seasons.filter((x:any)=>Number.isSafeInteger(x?.season_number)&&x.season_number>0):[];
  // years the show aired in: each season's start year and the last air date's year
  const releaseYears=type==='series'?[...new Set([year,...seasons.map((x:any)=>yearOf(x.air_date)),yearOf(d.last_air_date)].filter((y):y is number=>!!y))].sort():undefined;
  // same-name titles of the same kind (for "ambiguous results: discard")
  let conflicts:{year?:number}[]=[];
  try{
   const own=new Set(titles.map(t=>normaliseTitle(t.title)));
   const r=await tmdb('/search/'+kind+'?query='+encodeURIComponent(d.original_title??d.original_name??d.title??d.name),key);
   conflicts=(r.results??[]).filter((x:any)=>x?.id!==id&&[x.title,x.name,x.original_title,x.original_name].some((t:unknown)=>typeof t==='string'&&own.has(normaliseTitle(t))))
    .slice(0,10).map((x:any)=>({year:yearOf(x.release_date??x.first_air_date)}));
  }catch{/* no conflict list */}
  return remember(ck,{id,titles,year,yearEnd:type==='series'?yearOf(d.last_air_date):undefined,releaseYears,
   seasons:seasons.map((x:any)=>({n:x.season_number,count:Number(x.episode_count)||0})),country:countryCode(d.origin_country?.[0]??d.production_countries?.[0]?.iso_3166_1),
   conflicts,originalLanguage:d.original_language},TTL_MS);
 }catch{return null;}
}
/** The requested episode's name in every language TMDB has. */
export async function tmdbEpisodeTitles(tvId:number,season:number,episode:number,key=process.env.TMDB_API_KEY):Promise<Name[]>{
 if(!key)return [];
 const ck=`ep:${tvId}:${season}:${episode}`,c=recall<Name[]>(ck);if(c.hit)return c.value??[];
 try{
  const d=await tmdb(`/tv/${tvId}/season/${season}/episode/${episode}/translations`,key);
  const names=(d.translations??[]).map((t:any)=>({title:String(t?.data?.name??'').trim(),lang:t?.iso_639_1})).filter((n:Name)=>n.title&&!/^(?:episode|épisode|episodio|folge|bölüm|الحلقة)\s*\d+$/i.test(n.title));
  return remember(ck,names,TTL_MS);
 }catch{return remember(ck,[],MISS_MS);}
}
/** Old name, kept for callers. */
export async function tmdbTitles(imdbId:string,type:'movie'|'series',key=process.env.TMDB_API_KEY):Promise<string[]|null>{return (await tmdbInfo(imdbId,type,key))?.titles.map(t=>t.title)??null;}

// ------------------------------------------------------------------------------------------- one stream
export interface MatchFacts {title?:string;year?:string;seasons?:number[];episodes?:number[];filename?:string;languages?:string[];episodeTitle?:string;country?:string}
export interface Request {imdb?:string;type:'movie'|'series';season?:number;episode?:number;isAnime?:boolean;episodeTitles?:Name[]}
export interface Verdict {why:'title'|'ambiguous'|'year'|'episode'|'episodeTitle'|'id'|null;language?:string}
const NON_SPECIFIC=['unknown','dual audio','multi','dubbed'];
const LANG_NAMES=new Intl.DisplayNames(['en'],{type:'language'});
const langName=(code?:string)=>{if(!code)return undefined;try{return LANG_NAMES.of(code);}catch{return undefined;}};
const langCode=(name:string)=>{for(const n of ['ar','en','ja','ko','zh','fr','es','de','it','pt','ru','tr','hi','ta','te','th','id','nl','pl','sv','da','no','fi','he','fa','uk','cs','hu','ro','el','vi','ms'])if(langName(n)?.toLowerCase()===name.toLowerCase())return n;return undefined;};

/** undefined = cannot judge (no episode title read, no names known, or its language not among them). */
function episodeTitleOk(f:MatchFacts,expected:Name[]|undefined):boolean|undefined{
 if(!f.episodeTitle||!expected?.length)return undefined;
 const r=matchTitle(f.episodeTitle,expected,undefined,MATCHING.episodeTitle.threshold);
 if(r.matched)return true;
 const own=(f.languages??[]).filter(l=>!NON_SPECIFIC.includes(l.toLowerCase()));
 if(own.length&&!own.some(l=>{const c=langCode(l);return !!c&&expected.some(e=>e.lang===c);}))return undefined;
 return false;
}

/** Whether a stream is for the requested title, and why not; also the language it may take from the name it matched. */
export function judge(f:MatchFacts,info:TitleInfo|null,req:Request,text=''):Verdict{
 const ids=[...`${f.filename??''} ${text}`.matchAll(/\btt(\d{6,10})\b/g)].map(m=>'tt'+m[1]);
 if(req.imdb&&ids.length&&!ids.includes(req.imdb))return {why:'id'};
 let language:string|undefined;
 if(info){
  // title (exact), then same-name titles
  const t=matchTitle(f.title,info.titles,f.filename);
  if(!t.matched)return {why:'title'};
  const country=countryCode(f.country??t.country);
  if(country&&info.country&&country!==info.country)return {why:'title'};
  if(MATCHING.title.ambiguous==='discard'&&info.conflicts?.length){
   const original=info.year!==undefined&&info.conflicts.every(c=>c.year===undefined||c.year>=info.year!);
   if(!original){
    const y=Number(String(f.year??'').split('-')[0]);
    const years=info.releaseYears?.length?info.releaseYears:info.year?[info.year]:[];
    const yearConfirms=!!y&&years.some(x=>Math.abs(x-y)<=1);
    const countryConfirms=!!country&&country===info.country;
    if(!yearConfirms&&!countryConfirms&&episodeTitleOk(f,req.episodeTitles)!==true)return {why:'ambiguous'};
   }
  }
  // language of the matched name (not English, not Japanese for anime) for a stream with none of its own
  if(MATCHING.languageInference&&t.lang&&t.lang!=='en'&&!(req.isAnime&&t.lang==='ja')&&!(f.languages??[]).some(l=>!NON_SPECIFIC.includes(l.toLowerCase())))language=langName(t.lang);
  // year
  if(info.year){
   const [a,b]=String(f.year??'').split('-').map(Number);
   if(!a){if(MATCHING.year.strictTypes.includes(req.type)||(req.isAnime&&MATCHING.year.strictTypes.includes('anime')))return {why:'year'};}
   else{
    const lo=a-MATCHING.year.tolerance,hi=(b||a)+MATCHING.year.tolerance;
    const overlaps=(s:number,e:number)=>s<=hi&&e>=lo;
    if(req.type==='movie'){if(!overlaps(info.year,info.year))return {why:'year'};}
    else if((f.seasons?.length??0)<2){
     const ok=MATCHING.year.useInitialAirDate?overlaps(info.year,info.year):info.releaseYears?.length?info.releaseYears.some(x=>overlaps(x,x)):overlaps(info.year,info.yearEnd??info.year);
     if(!ok)return {why:'year'};
    }
   }
  }
 }
 // season / episode (not strict)
 if(req.type==='movie'){if(f.seasons?.length||f.episodes?.length)return {why:'episode'};return {why:null,language};}
 if(req.season!==undefined&&req.episode!==undefined){
  const before=info?.seasons.filter(x=>x.n<req.season!).reduce((n,x)=>n+x.count,0)??0;
  const absolute=before?before+req.episode:undefined;
  let seasons=f.seasons??[];const episodes=f.episodes??[];
  if(MATCHING.seasonEpisode.strict){if(!seasons.length&&!episodes.length)return {why:'episode'};if(!seasons.length&&episodes.length)seasons=[1];}
  const firstSeason=!seasons.length||seasons[0]===1;
  if(seasons.length&&!seasons.includes(req.season)&&!(firstSeason&&absolute&&episodes.includes(absolute)))return {why:'episode'};
  if(episodes.length&&!episodes.includes(req.episode)&&!(absolute&&episodes.includes(absolute)&&(firstSeason||seasons.includes(req.season))))return {why:'episode'};
  // episode title
  if(episodeTitleOk(f,req.episodeTitles)===false)return {why:'episodeTitle'};
 }
 return {why:null,language};
}
/** Old name: the reason only. */
export function mismatch(f:MatchFacts,info:TitleInfo|null,req:Request,text=''):Verdict['why']{return judge(f,info,req,text).why;}
