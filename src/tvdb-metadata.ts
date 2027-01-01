import {WorkLimiter} from './work-limit.js';
import type {LibraryEpisode,LibraryMedia} from './library-metadata.js';
export interface TVDBOptions {apiKey?:string;pin?:string;fetch?:typeof fetch}
export interface SeriesOrder {provider:'tvdb';tvdbId:number;seasons:Array<{number:number;name:string}>}
const hasText=(value:unknown):value is string=>typeof value==='string'&&!!value.trim();
function episodeImage(value:unknown):string|undefined{
 if(typeof value!=='string')return undefined;
 try{const url=new URL(value,'https://artworks.thetvdb.com');if(url.protocol!=='https:'||url.hostname!=='artworks.thetvdb.com'||url.username||url.password||(url.port&&url.port!=='443')||!url.pathname.startsWith('/banners/'))return undefined;url.search='';url.hash='';return url.href;}catch{return undefined;}
}
/** Borrow fields only for a uniquely matching air date, preserving TVDB's numbering/order. */
export function enrichTVDBEpisodes(items:LibraryEpisode[],fallback:LibraryEpisode[],locale:string):LibraryEpisode[]{
 const arabic=(value:string|undefined)=>!!value&&/[\u0600-\u06ff]/.test(value);
 return items.map(item=>{
  if(!item.airDate||items.filter(other=>other.airDate===item.airDate).length!==1)return item;
  const matches=fallback.filter(other=>other.airDate===item.airDate);if(matches.length!==1)return item;const other=matches[0]!;
  return {...item,...(!item.image&&other.image?{image:other.image}:{}),
   ...(locale==='ar'&&!arabic(item.name)&&arabic(other.name)?{name:other.name}:{}),
   ...(locale==='ar'&&!arabic(item.description)&&arabic(other.description)?{description:other.description}:{})};
 });
}
/** TVDB credentials and session tokens are never returned to a browser. */
export class TVDBMetadata {
 private token='';private tokenUntil=0;private loginPending?:Promise<string>;
 private cache=new Map<string,{until:number;value:unknown}>();private pending=new Map<string,Promise<unknown>>();private work=new WorkLimiter(3,64);
 constructor(private options:TVDBOptions={apiKey:process.env.TVDB_API_KEY,pin:process.env.TVDB_PIN}){}
 get configured(){return !!this.options.apiKey;}
 private async login():Promise<string>{
  if(this.token&&this.tokenUntil>Date.now())return this.token;
  if(this.loginPending)return this.loginPending;
  this.loginPending=(async()=>{
   if(!this.options.apiKey)throw Error('TVDB is not configured on this server');
   const r=await (this.options.fetch??fetch)('https://api4.thetvdb.com/v4/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({apikey:this.options.apiKey,...(this.options.pin?{pin:this.options.pin}:{})}),signal:AbortSignal.timeout(8000)});
   if(!r.ok)throw Error('TVDB authentication unavailable');const body=await r.json() as any;
   if(typeof body.data?.token!=='string'||!body.data.token)throw Error('TVDB authentication unavailable');
   this.token=body.data.token;this.tokenUntil=Date.now()+20*3600000;return this.token;
  })().finally(()=>this.loginPending=undefined);return this.loginPending;
 }
 private async request(path:string,retry=true):Promise<any>{
  const token=await this.login();let r:Response;
  try{r=await (this.options.fetch??fetch)('https://api4.thetvdb.com/v4/'+path,{headers:{Accept:'application/json',Authorization:'Bearer '+token},signal:AbortSignal.timeout(10000)});}catch{throw Error('TVDB metadata unavailable; try again');}
  if(r.status===401&&retry){this.token='';this.tokenUntil=0;return this.request(path,false);}
  if(!r.ok)throw Error('TVDB metadata unavailable; try again');return r.json();
 }
 private async cached<T>(key:string,load:()=>Promise<T>):Promise<T>{
  const hit=this.cache.get(key);if(hit&&hit.until>Date.now())return hit.value as T;
  const pending=this.pending.get(key);if(pending)return pending as Promise<T>;
  const task=this.work.run(load).then(value=>{this.cache.set(key,{until:Date.now()+6*3600000,value});while(this.cache.size>200)this.cache.delete(this.cache.keys().next().value!);return value;}).finally(()=>this.pending.delete(key));this.pending.set(key,task);return task;
 }
 /** TVDB's id of a film or show by its IMDb id. */
 async remoteId(imdbId:string,type:'movie'|'series'):Promise<number|undefined>{
  if(!/^tt\d+$/.test(imdbId))return undefined;
  return this.cached('remote:'+type+':'+imdbId,async()=>{
   const rows=(await this.request('search/remoteid/'+imdbId)).data;const id=Number((Array.isArray(rows)?rows:[]).map((m:any)=>m?.[type]?.id).find(Boolean));
   return Number.isSafeInteger(id)&&id>0?id:undefined;
  });
 }
 async series(imdbId:string,locale='en'):Promise<SeriesOrder>{
  if(!/^tt\d+$/.test(imdbId))throw Error('Choose a series');
  return this.cached('series:'+imdbId+':'+locale,async()=>{
   const matches=await this.request('search/remoteid/'+imdbId);const id=Number(matches.data?.find((m:any)=>m.series?.id)?.series.id);
   if(!Number.isSafeInteger(id)||id<1)throw Error('No TVDB match for this series');
   const raw=(await this.request('series/'+id+'/extended')).data;
   const seasons=(raw.seasons??[]).filter((s:any)=>s.type?.id===(raw.defaultSeasonType??1)&&s.number>0).map((s:any)=>({number:Number(s.number),name:s.name||(locale==='ar'?'الموسم ':'Season ')+(locale==='ar'?new Intl.NumberFormat('ar-u-nu-latn',{useGrouping:false}).format(s.number):s.number)}));
   seasons.sort((a:any,b:any)=>a.number-b.number);
   if(!seasons.length)throw Error('No TVDB seasons found');return {provider:'tvdb',tvdbId:id,seasons};
  });
 }
 /** Title details when TMDB has no match; TMDB stays the first choice everywhere. */
 async media(imdbId:string,type:'movie'|'series',locale='en'):Promise<LibraryMedia|null>{
  if(!/^tt\d+$/.test(imdbId)||!this.configured)return null;
  return this.cached('media:'+type+':'+imdbId+':'+locale,async()=>{
   const kind=type==='series'?'series':'movie',path=type==='series'?'series':'movies';
   const matches=await this.request('search/remoteid/'+imdbId);const id=Number(matches.data?.find((m:any)=>m[kind]?.id)?.[kind].id);
   if(!Number.isSafeInteger(id)||id<1)return null;
   const raw=(await this.request(`${path}/${id}/extended?short=true`)).data??{};
   const translation=async(language:string)=>{try{return (await this.request(`${path}/${id}/translations/${language}`)).data??{};}catch{return {};}};
   const local=locale==='ar'?await translation('ara'):{},english=await translation('eng');
   const title=[local.name,english.name,raw.name].find(hasText);if(!title)return null;
   const description=[local.overview,english.overview,raw.overview].find(hasText);
   const minutes=Number(type==='series'?raw.averageRuntime:raw.runtime);
   const seasons=type==='series'?(raw.seasons??[]).filter((s:any)=>s.type?.id===(raw.defaultSeasonType??1)&&s.number>0).map((s:any)=>Number(s.number)):[];
   return {id:imdbId,type,title,...(hasText(raw.name)&&raw.name!==title?{originalTitle:raw.name}:{}),
    ...(description?{description}:{}),...(episodeImage(raw.image)?{poster:episodeImage(raw.image)}:{}),
    ...(/^\d{4}$/.test(String(raw.year??''))?{year:String(raw.year)}:{}),
    ...(minutes>0&&Number.isFinite(minutes)?{runtime:minutes+(locale==='ar'?' دقيقة':' min')}:{}),
    ...(Array.isArray(raw.genres)?{genres:raw.genres.map((g:any)=>g?.name).filter(hasText).slice(0,12)}:{}),
    ...(hasText(raw.originalLanguage)?{originalLanguage:raw.originalLanguage}:{}),
    ...(seasons.length?{seasonCount:new Set(seasons).size}:{})} as LibraryMedia;
  });
 }
 /** 2026-11-30: a tvdb:<series>:<season>:<episode> id → the series' IMDb id and that episode's TVDB id and air date. */
 async episodeRef(seriesId:number,season:number,episode:number):Promise<{imdb?:string;episodeId?:number;aired?:string}|null>{
  if(!this.configured||!Number.isSafeInteger(seriesId)||seriesId<1||!Number.isSafeInteger(season)||season<0||!Number.isSafeInteger(episode)||episode<1)return null;
  return this.cached(`ref:${seriesId}:${season}:${episode}`,async()=>{
   const raw=(await this.request(`series/${seriesId}/extended?short=true`)).data??{};
   const imdb=(raw.remoteIds??[]).map((r:any)=>String(r?.id??'')).find((v:string)=>/^tt\d+$/.test(v));
   let ep:any;
   for(let page=0;page<10&&!ep;page++){
    const body=await this.request(`series/${seriesId}/episodes/default?page=${page}&season=${season}`);
    ep=(body.data?.episodes??[]).find((e:any)=>e.seasonNumber===season&&e.number===episode);
    if(!body.links?.next)break;
   }
   return {...(imdb?{imdb}:{}),...(Number.isSafeInteger(ep?.id)?{episodeId:ep.id}:{}),...(/^\d{4}-\d\d-\d\d/.test(String(ep?.aired??''))?{aired:String(ep.aired).slice(0,10)}:{})};
  });
 }
 /** TVDB's absolute number of one episode (One Piece S18E2 → 748), or undefined when TVDB has none. */
 async absoluteNumber(episodeId:number):Promise<number|undefined>{
  if(!Number.isSafeInteger(episodeId)||episodeId<1)return undefined;
  return this.cached(`absolute:${episodeId}`,async()=>{const n=Number((await this.request('episodes/'+episodeId)).data?.absoluteNumber);return Number.isSafeInteger(n)&&n>0?n:undefined;});
 }
 /** Regular episodes per season in TVDB's default order, for anime running numbers (specials left out). */
 async seasonSizes(id:number):Promise<Record<number,number>>{
  if(!Number.isSafeInteger(id)||id<1)throw Error('Invalid TVDB series');
  return this.cached(`sizes:${id}`,async()=>{
   const sizes:Record<number,number>={};
   for(let page=0;page<10;page++){
    const body=await this.request(`series/${id}/episodes/default?page=${page}`);
    for(const e of body.data?.episodes??[])if(Number.isSafeInteger(e.seasonNumber)&&e.seasonNumber>0&&Number.isSafeInteger(e.number)&&e.number>0)sizes[e.seasonNumber]=(sizes[e.seasonNumber]??0)+1;
    if(!body.links?.next)return sizes;
   }
   throw Error('TVDB episode list is too large');
  });
 }
 async episodes(id:number,season:number,locale='en'):Promise<LibraryEpisode[]>{
  if(!Number.isSafeInteger(id)||id<1||!Number.isSafeInteger(season)||season<1||season>100)throw Error('Invalid TVDB season');
  return this.cached(`episodes:${id}:${season}:${locale}`,async()=>{
   const readEpisodes=async(language:string)=>{
    const rows:any[]=[];
    for(let page=0;page<10;page++){
     const body=await this.request(`series/${id}/episodes/default/${language}?page=${page}&season=${season}`);
     rows.push(...(body.data?.episodes??[]));if(!body.links?.next)break;if(page===9)throw Error('TVDB episode list is too large');
    }
    return rows.filter(e=>e.seasonNumber===season&&Number.isSafeInteger(e.number)&&e.number>0);
   };
   let episodes:any[],english:any[]=[];
   try{episodes=await readEpisodes(locale==='ar'?'ara':'eng');}
   catch(error){if(locale!=='ar')throw error;episodes=await readEpisodes('eng');english=episodes;}
   if(locale==='ar'&&!english.length&&episodes.some(e=>!hasText(e.name)||!hasText(e.overview))){
    try{english=await readEpisodes('eng');}catch{/* Keep available Arabic metadata if the English feed is unavailable. */}
   }
   const result=[...new Map<number,LibraryEpisode>(episodes.map(e=>{
    // Match translations by episode identity, never replace TVDB's selected numbering.
    const fallback=english.find(other=>e.id!=null?other.id===e.id:other.number===e.number);
    const name=hasText(e.name)?e.name:fallback?.name,description=hasText(e.overview)?e.overview:fallback?.overview;
    return [e.number,{number:e.number,name:hasText(name)?name:(locale==='ar'?'الحلقة ':'Episode ')+(locale==='ar'?new Intl.NumberFormat('ar-u-nu-latn',{useGrouping:false}).format(e.number):e.number),
     ...(hasText(description)?{description}:{}),...(episodeImage(e.image)?{image:episodeImage(e.image)}:{}),
     ...(typeof e.aired==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(e.aired)?{airDate:e.aired}:{}),
     ...(typeof e.runtime==='number'&&Number.isFinite(e.runtime)&&e.runtime>0?{runtime:e.runtime+(locale==='ar'?' دقيقة':' min')}:{})}];
   })).values()];
   return result.sort((a,b)=>a.number-b.number);
  });
 }
}
