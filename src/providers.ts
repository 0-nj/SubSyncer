import {playbackSearchDeadline} from './playback-budget.js';
import {parseMediaId} from './media-id.js';
import {readBoundedBody} from './bounded-body.js';
import {ProviderSearchBudget} from './provider-search-budget.js';
import { searchTimeoutMs, settleSearch, SearchBatch } from './search-readiness.js';
import {PrivateRecords} from './private-records.js';
import {errorDetail} from './video-sync/diagnostics.js';
import {dirname,join} from 'node:path';
import {reportedAllowance,type ProviderAllowance} from './provider-usage.js';
import { createHash, randomBytes } from 'node:crypto';
import type { Config } from './config.js';
import type { RawSubtitle, RequestExtras } from './types.js';
import { canonicalLanguage, providerLanguages, subdlLanguage, wyzieLanguage, openSubtitlesLanguages, subsourceLanguage } from './languages.js';
import { remoteFetch } from './public-fetch.js';
const ARCHIVE_BYTES=30_000_000;
import { decodeSubtitle, isBinary } from './shift/encoding.js';
import { extractSubtitle, joinDiscs, isArchive, NoSubtitleInArchive, PictureSubtitle, EpisodeNotInArchive, UnsupportedArchive, type ArchiveTarget } from './archive.js';
import { absoluteEpisodeFor } from './meta/episode.js';
import { beforeDeadline } from './search-readiness.js';
import { communityBase, communitySearch, type PublicSubtitle } from './public-sources.js';
import { hiddenAsAi, providerSaysAi } from './provider-ai.js';
import { validateSources, type SourceValidation } from './source-validation.js';
import { SubtitleCatSource, SUBTITLECAT_HEADERS } from './subtitlecat.js';
import { gestdownSearch } from './gestdown.js';
import { moviesubtitlesSearch, MOVIESUBTITLES_HEADERS } from './moviesubtitles.js';
import { subtitulamosSearch } from './subtitulamos.js';
import { altyazidbSearch, altyazidbDownload } from './altyazidb.js';
import { titloviSearch, subsroSearch, subsroHeaders, jimakuSearch, altyazidbApiSearch, altyazidbHeaders } from './keyed-sources.js';
import { animetoshoSearch, anidbTarget, ANIMETOSHO_STORAGE } from './animetosho.js';
import { tsukihimeSearch, anidbEpisode, TSUKIHIME_STORAGE } from './tsukihime.js';
import { aninzbSearch, ANINZB_FILES } from './aninzb.js';
import { thesubtitledbFile, thesubtitledbSearch, withoutKeyMarks } from './thesubtitledb.js';
import { runningNumbers } from './anime-numbering.js';
import { napisy24Search, NAPISY24_HEADERS, withoutStyleCodes } from './napisy24.js';
import { siteNumbering, withoutClash, type SiteNumbering } from './site-seasons.js';
import { convertSubtitle, MAX_ASS_INPUT_BYTES } from './shift/formats.js';
import { isAssContent } from './shift/timestamps.js';
import { yifyEnabled, yifySearch, YIFY_HEADERS, sourceAllowed, onlySources, disabledSources } from './yify.js';
import { WorkLimiter, workLimit } from './work-limit.js';
import { readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { ProviderError, providerError } from './provider-error.js';
import { SubtitleDiskCache } from './subtitle-cache.js';
import { SearchLibrary } from './search-library.js';
import { parseTimeline } from './verify/cues.js';
import {xzUncompressedSize} from './xz-size.js';
/** Largest decompressed AnimeTosho track accepted (ASS tracks with styling run larger than the 2 MB SRT cap). */
const MAX_XZ_SUBTITLE_BYTES=MAX_ASS_INPUT_BYTES;
const OS='https://api.opensubtitles.com/api/v1';
const SS='https://api.subsource.net/api/v1';
/** Archive target plus a lazy lookup of the absolute episode, tried only when the pack has no SxxEyy match. */
type ArchiveOptions=ArchiveTarget&{absolute?:()=>Promise<number|undefined>};
async function extractFromPack(b:Uint8Array,{absolute,...target}:ArchiveOptions):Promise<string>{
 try{return await extractSubtitle(b,target);}
 catch(err){
  if(!(err instanceof EpisodeNotInArchive)||!absolute)throw err;
  const absoluteEpisode=await absolute().catch(()=>undefined);
  if(absoluteEpisode===undefined||absoluteEpisode===target.episode)throw err;
  return extractSubtitle(b,{...target,absoluteEpisode});
 }
}
const UA='SubSyncer v'+JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version;
type Item=Record<string,any>;
/** OpenSubtitles files of one upload, as rows: a film's discs (cd_number 1..n, 2-4 of them) together, any other file alone. */
export function openSubtitlesParts(files:Item[],episode:boolean):Item[][]{
 const numbers=files.map(f=>Number(f?.cd_number));
 if(!episode&&files.length>=2&&files.length<=4&&new Set(numbers).size===files.length&&numbers.every(n=>Number.isInteger(n)&&n>=1&&n<=files.length))
  return [[...files].sort((a,b)=>Number(a.cd_number)-Number(b.cd_number))];
 return files.map(f=>[f]);
}
type Ticket={ expires:number; key:string; account:string; source:string; /** Same for every account: marks an upload that holds no subtitle. */ upload:string; load:()=>Promise<string>; /** Install whose own key or login `load` spends (keyed sources only); `account` is that credential's digest. */ owner?:string; body?:string; pending?:Promise<string>; /** Media id the row was listed for (logs only). */ mediaId?:string };
/** Keyed sources: a credential can be at fault. The others need no key, so never tell the user to check one. */
const KEYED_SOURCES=new Set(['OpenSubtitles','SubDL','SubSource','Wyzie']);
/** What the user is told about a failed source search. Only 401/403 point at the key: on 2026-11-13..15, 379 Wyzie
 *  "check credentials" notices were really 404 (title unknown), 429 or a slow answer. */
export function searchProblem(name:string,error:unknown):string {
 if(error instanceof ProviderError){
  if(error.code==='local_search_limit')return ' daily search limit reached; retry after '+new Date(error.retryAt!).toISOString();
  if(error.status===401||error.status===403)return KEYED_SOURCES.has(name)?' rejected the key; check it in setup':' refused the request; try again later';
  if(error.status===402||error.code==='download_quota')return ' quota used up; try again later';
  if(error.status===404)return ' has nothing for this title';
  if(error.status===429)return ' is busy (rate limited); try again in a few minutes';
  if(error.status>=500)return ' is down right now; try again later';
 }
 const message=error instanceof Error?error.message:'';
 if(message==='Search timed out'||(error instanceof Error&&(error.name==='AbortError'||error.name==='TimeoutError')))return ' search timed out';
 if(/ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|socket hang up|fetch failed/i.test(message))return ' could not be reached; try again later';
 return KEYED_SOURCES.has(name)?' unavailable; check credentials or quota':' unavailable right now; try again later';
}
/** Rows a source marks as AI-made or machine translated (provider-ai.ts); left out when the install hides them. */
const aiMarked=(row:RawSubtitle,ai:boolean):RawSubtitle=>{if(ai)row.providerAi=true;return row;};
/** A track taken out of the played file itself counts as an exact (hash) match: the list and the English
 *  timing reference anchor other subtitles on it. */
const sameFileRow=(row:RawSubtitle,s:PublicSubtitle):RawSubtitle=>s.sameFile?{...row,moviehash:true}:row;
/** The provider's own hearing-impaired (SDH) mark, for the "Filter hearing-impaired" option. */
const hiMarked=(row:RawSubtitle,hi:boolean):RawSubtitle=>{if(hi)row.hearingImpaired=true;return row;};
const withDownloads=(row:RawSubtitle,downloads:number):RawSubtitle=>{if(Number.isSafeInteger(downloads)&&downloads>0)row.downloads=downloads;return row;};
function rows(x:any):Item[] {return Array.isArray(x)?x:rowsArray(x?.data??x?.subtitles??x?.results);}
function rowsArray(x:any):Item[] {return Array.isArray(x)?x:[];}
export interface ProviderResult {subtitles:RawSubtitle[];errors:string[];stableErrors?:boolean;nextRetryAt?:number;providers?:Array<{name:string;status:'ready'|'loading'|'error';latencyMs?:number;rows?:number;problem?:string}>}
/** Each adapter enters the same ranking/verification pipeline; credentials never enter a result URL. */
/** Sources not waited for when the others already answered (see enough in search). */
const SEARCH_REST_MS=120000,SEARCH_REST_MAX_MS=30*60000,KEY_REFUSED_REST_MS=6*3600000;
/** How long a source's search rests after this failure, for that key (0: not at all). A 429 rests two minutes, doubling
 *  while it keeps coming back (up to 30), or as long as the service asks; a user's own key refused (401/403) rests six
 *  hours: prod 2026-12-22/23 sent three refused SubSource keys on every play, and Wyzie 429s came back in 67 ten-minute windows. */
export function searchRestMs(error:unknown,ownKey:boolean,strikes:number,now=Date.now()):number{
 if(!(error instanceof ProviderError)||error.code!=='upstream_http')return 0;
 if(error.status===429)return Math.min(SEARCH_REST_MAX_MS,Math.max(SEARCH_REST_MS*2**Math.min(strikes,4),(error.retryAt??0)-now));
 if(ownKey&&(error.status===401||error.status===403))return KEY_REFUSED_REST_MS;
 return 0;
}
const LATE_SOURCES=new Set(['AnimeTosho','AltyaziDB','TsukiHime']);
type SearchPart={name:string;subtitles:RawSubtitle[];error:string|null;latencyMs:number};
type SearchState=SearchBatch<SearchPart>;
export class ProviderHub {
 private accountUsage=new Map<string,{expires:number;pending:Promise<ProviderAllowance|undefined>}>();
 private usageKey(provider:string,key:string){return createHash('sha256').update(provider+':'+key).digest('hex');}
 async usage(c:Config){
  const sources:Array<{name:string;calls?:ProviderAllowance;downloads?:ProviderAllowance}>=[];
  if(c.opensubtitlesApiKey){const key=this.usageKey('opensubtitles',JSON.stringify([c.opensubtitlesApiKey,c.opensubtitlesUsername,c.opensubtitlesPassword]));let cached=this.accountUsage.get(key);if(!cached||cached.expires<Date.now()){const pending=(async()=>{try{const auth=await this.osAuth(c),info=await this.json(auth.base+'/infos/user',{headers:auth.headers}),data=info.data??info;return reportedAllowance(data.remaining_downloads,data.allowed_downloads,data.reset_time_utc);}catch{return undefined;}})();cached={expires:Date.now()+300000,pending};this.accountUsage.set(key,cached);while(this.accountUsage.size>500)this.accountUsage.delete(this.accountUsage.keys().next().value!);}sources.push({name:'OpenSubtitles',downloads:await cached.pending});}
  return sources;
 }
 private searches=new Map<string,SearchState>();
 /** SubDL / SubSource search answers shared by every install (2026-11-30): the answer is the same whoever's key asked,
  *  so a popular episode costs one paid search per few hours, not one per install. Keyed by the request without the key;
  *  each install still downloads with its own key. A miss alone spends that install's daily search budget. */
 /*  Kept compressed: as objects, thousands of answers (never dropped until 5,000 were held) made every memory cleaning
  *  longer, and the server stands still meanwhile (prod 2026-12-31: 4 to 12 s with 2 GB in use). */
 private shared=new Map<string,{at:number;ttl:number;value?:Promise<any>;packed?:Buffer}>();
 private sharedSweep=0;
 private sharedAnswer(key:string,ttl:number,load:()=>Promise<any>):Promise<any> {
  const now=Date.now();
  if(now-this.sharedSweep>60_000){this.sharedSweep=now;for(const [k,e]of this.shared)if(now-e.at>=e.ttl)this.shared.delete(k);}
  const hit=this.shared.get(key);
  if(hit&&now-hit.at<hit.ttl)return hit.value??Promise.resolve(JSON.parse(gunzipSync(hit.packed!).toString('utf8')));
  const entry:{at:number;ttl:number;value?:Promise<any>;packed?:Buffer}={at:now,ttl,value:load()},value=entry.value!;
  // nothing found (an empty list, SubDL's "not found"): asked again after 30 minutes, new uploads come in
  value.then(v=>{const list=Array.isArray(v)?v:v?.subtitles??v?.data;if(!Array.isArray(list)||!list.length)entry.ttl=Math.min(ttl,30*60_000);
   entry.packed=gzipSync(JSON.stringify(v??null),{level:1});entry.value=undefined;},()=>{if(this.shared.get(key)===entry)this.shared.delete(key);});
  this.shared.set(key,entry);
  while(this.shared.size>5000)this.shared.delete(this.shared.keys().next().value!);
  return value;
 }
 /** What is held in memory, for the memory_use log line. */
 held(){return {links:this.tickets.size,linkTextMb:Math.round(this.bodyBytes/1e6),answers:this.shared.size,answersMb:Math.round([...this.shared.values()].reduce((n,e)=>n+(e.packed?.length??0),0)/1e6),searches:this.searches.size};}
 private tickets=new Map<string,Ticket>();
 private ticketKeys=new Map<string,string>();
 private bodies=new Map<string,number>();
 private bodyBytes=0;
 private downloads=new WorkLimiter(workLimit(process.env.DOWNLOAD_CONCURRENCY,12),192);
 private loginPending=new Map<string,Promise<{at:number;expires:number;token:string;base:string}>>();
 private logins=new Map<string,{at:number;expires:number;token:string;base:string}>();
 private subtitlecat:SubtitleCatSource;
 private cooldowns=new Map<string,ProviderError>();
 /** Search rests after an upstream 429, per source and key (see search). */
 private searchRests=new Map<string,{until:number;error:ProviderError;strikes:number}>();
 private failureLogged=new Map<string,number>();
 /** Why a source search failed (status/code and the service's own message, cleaned), once per source and reason per ten minutes. */
 private logDownloadFailure(source:string,error:unknown,mediaId?:string){
  try{
   const detail=errorDetail(error),key='download|'+source+'|'+detail+'|'+(mediaId??''),now=Date.now();
   if((this.failureLogged.get(key)??0)>now-600000)return;
   if(this.failureLogged.size>200)this.failureLogged.clear();
   this.failureLogged.set(key,now);
   console.warn(JSON.stringify({event:'subtitle_download_error',source,detail,...(mediaId?{mediaId}:{})}));
  }catch{/* Logging must not break a download. */}
 }
 private logSourceFailure(name:string,error:unknown){
  try{
   const pe=error instanceof ProviderError?error as ProviderError&{status?:number}:undefined;
   const detail=errorDetail(error),key=name+'|'+detail,now=Date.now();
   if((this.failureLogged.get(key)??0)>now-600000)return;
   if(this.failureLogged.size>200)this.failureLogged.clear();
   this.failureLogged.set(key,now);
   console.warn(JSON.stringify({event:'source_search_failed',source:name,...(pe?{code:pe.code,...(pe.status!==undefined?{status:pe.status}:{})}:{}),detail}));
  }catch{/* Logging must not break a search. */}
 }
 private disk:SubtitleDiskCache;
 /** Lists of the keyless sources kept on disk per title (search-library.ts). */
 private library:SearchLibrary;
 private savedTickets:PrivateRecords<{key:string;expires:number}>;
 private ticketWrites=0;
 private searchBudget:ProviderSearchBudget;
 constructor(private fetchImpl:typeof fetch=remoteFetch,cacheDir=process.env.SUBTITLE_CACHE_DIR||(process.env.CONFIG_DIR?join(dirname(process.env.CONFIG_DIR),'subtitle-downloads'):undefined),searchBudget?:ProviderSearchBudget) {this.searchBudget=searchBudget??new ProviderSearchBudget(undefined,cacheDir?join(cacheDir,'search-usage'):undefined);this.subtitlecat=new SubtitleCatSource(fetchImpl);this.disk=new SubtitleDiskCache(cacheDir);this.library=new SearchLibrary(cacheDir?join(cacheDir,'search-library'):undefined);this.savedTickets=new PrivateRecords(cacheDir?join(cacheDir,'tickets'):undefined);}
 async validate(c:Config):Promise<SourceValidation[]> {
  return validateSources(c,this.fetchImpl,()=>this.osAuth(c),(url,language,headers)=>this.text(url,headers, {language}),this.subtitlecat);
 }
 private async json(url:string,init:RequestInit={}):Promise<any> {
  const res=await this.fetchImpl(url,{...init,signal:AbortSignal.timeout(15000)});
  if(!res.ok) throw await providerError(res); return res.json();
 }
 private installs?:(owner:string)=>Config|null;
 /** How download() checks that a ticket's install still exists with the credentials the ticket was made with. */
 bindInstalls(resolve:(owner:string)=>Config|null){this.installs=resolve;}
 /** Drop every ticket that would spend a deleted install's credentials. */
 forget(owner:string){for(const [token,t]of [...this.tickets])if(t.owner===owner)this.removeTicket(token);}
 /** One live ticket per row and install: two installs sharing a key keep their own links (the cache key stays shared). */
 private static slot(key:string,owner?:string){return owner?key+'|'+owner:key;}
 private static credentials(c:Config,source:string):unknown[]{if(source==='titlovi')return [c.titloviUsername,c.titloviPassword];if(source==='subsro')return [c.subsroApiKey];if(source==='jimaku')return [c.jimakuApiKey];if(source==='altyazidb-api')return [c.altyazidbApiKey];return source==='opensubtitles-api'?[c.opensubtitlesApiKey,c.opensubtitlesUsername,c.opensubtitlesPassword]:source==='subdl'?[c.subdlApiKey]:source==='subsource'?[c.subsourceApiKey]:source.startsWith('wyzie-')?[c.wyzieApiKey]:[];}
 private static account(c:Config,source:string):string{return createHash('sha256').update(JSON.stringify([source.startsWith('wyzie-')?'wyzie':source,...ProviderHub.credentials(c,source)])).digest('hex');}
 /** A keyed ticket is live only while its install exists and still has the same credentials (deleted or re-keyed: refused). */
 private live(t:Ticket):boolean{
  if(!t.owner)return true;
  if(!this.installs)return false;
  try{const c=this.installs(t.owner);return !!c&&ProviderHub.account(c,t.source)===t.account;}catch{return false;}
 }
 private ticket(c:Config,source:string,id:string,lang:string,release:string,load:()=>Promise<string>,context=''):RawSubtitle {
  const credentials=ProviderHub.credentials(c,source);
  const account=ProviderHub.account(c,source);
  // Keyed rows remember their install, so its deletion or new keys stop the link from spending the old credential.
  const owner=credentials.some(Boolean)&&typeof c.installOwner==='string'&&/^[A-Za-z0-9_-]{32}$/.test(c.installOwner)?c.installOwner:undefined;
  const key=createHash('sha256').update(JSON.stringify([account,source,id,canonicalLanguage(lang),context,!!c.testingLimitBypass])).digest('hex');
  const upload=createHash('sha256').update(JSON.stringify(['upload',source,id,canonicalLanguage(lang),context])).digest('hex');
  let token=this.ticketKeys.get(ProviderHub.slot(key,owner));
  let t=token?this.tickets.get(token):undefined;
  if(t && t.expires>Date.now() && t.owner===owner) {
   // Refresh signed upstream links while retaining the cached body and token.
   t.load=load;
   t.expires=Date.now()+6*3600000;
   this.tickets.delete(token!);this.tickets.set(token!,t);
  } else {
   if(token) this.removeTicket(token);
   token=randomBytes(24).toString('base64url');
   t={expires:Date.now()+6*3600000,key,account,source,upload,load,...(owner?{owner}:{}),...(/^(?:tt\d+|tmdb:\d+|kitsu:\d+|mal:\d+)(?::\d+){0,2}$/.test(context)?{mediaId:context}:{})};
   this.tickets.set(token,t);this.ticketKeys.set(ProviderHub.slot(key,owner),token);
  }
  while(this.tickets.size>20000) {
   const oldest=this.tickets.keys().next().value!;
   this.removeTicket(oldest);
  }
  return {id:`${source}:${id}`,url:`${c.publicUrl}/file/${token}.srt`,lang:canonicalLanguage(lang),releaseName:release,upstream:source,origin:'first-party',downloadLimited:source==='opensubtitles-api'||source==='subdl'};
 }
 private unusable=new Set<string>();
 private async isUnusable(upload:string):Promise<boolean>{
  if(this.unusable.has(upload))return true;
  if(!await this.disk.isUnusable(upload))return false;
  this.rememberUnusable(upload);return true;
 }
 private async markUnusable(upload:string):Promise<void>{this.rememberUnusable(upload);await this.disk.markUnusable(upload);}
 private rememberUnusable(upload:string):void{this.unusable.add(upload);if(this.unusable.size>20000)this.unusable.delete(this.unusable.values().next().value!);}
 private removeTicket(token:string):void {
  const t=this.tickets.get(token);
  if(t&&this.ticketKeys.get(ProviderHub.slot(t.key,t.owner))===token) this.ticketKeys.delete(ProviderHub.slot(t.key,t.owner));
  this.bodyBytes-=this.bodies.get(token)??0;this.bodies.delete(token);
  this.tickets.delete(token);
 }
 /** A provider's own server error (502/503/504) is usually momentary: one more try a second later. */
 private async fetchRetry(url:string,init:RequestInit,timeoutMs=15000):Promise<Response> {
  const r=await this.fetchImpl(url,{...init,signal:AbortSignal.timeout(timeoutMs)});
  if(r.status!==502&&r.status!==503&&r.status!==504)return r;
  await r.arrayBuffer().catch(()=>{});await new Promise(done=>setTimeout(done,1000));
  return this.fetchImpl(url,{...init,signal:AbortSignal.timeout(timeoutMs)});
 }
 private async text(url:string,headers:Record<string,string>={}, archive: ArchiveOptions = {},timeoutMs?:number,maxBytes=10_000_000):Promise<string> {
  return this.bodyText(await this.fetchRetry(url,{headers,...(maxBytes>10_000_000?{maxBytes}:{})} as RequestInit,timeoutMs),archive,maxBytes);
 }
 private async bodyText(r:Response,archive:ArchiveOptions,maxBytes=10_000_000):Promise<string> {
  if(!r.ok) throw await providerError(r);
  // readBoundedBody already refuses anything over the limit.
  const b=new Uint8Array(await readBoundedBody(r,maxBytes));
  if(isArchive(b)) return extractFromPack(b,archive);
  return decodeSubtitle(Buffer.from(b),archive.language).text;
 }
 private async thesubtitledbText(url:string,language:string):Promise<string> {
  const {response,keyed}=await thesubtitledbFile((link,init)=>this.fetchRetry(link,init),url),text=await this.bodyText(response,{language});
  return keyed?withoutKeyMarks(text):text;
 }
 /** AnimeTosho stores each track xz-compressed; Crunchyroll tracks are ASS, served as SRT like every other row. */
 private async animetoshoText(url:string,language:string,storage=ANIMETOSHO_STORAGE):Promise<string> {
  if(!url.startsWith(storage)||!/\.xz(?:\?|$)/.test(url))throw Error('Bad AnimeTosho link');
  const r=await this.fetchImpl(url,{headers:{'User-Agent':'SubSyncer'},signal:AbortSignal.timeout(15000)});if(!r.ok) throw await providerError(r);
  const {xz}=await import('@napi-rs/lzma');
  // 2 MB of xz can expand ~6500:1; check the size the file declares before allocating any output.
  const packed=new Uint8Array(await readBoundedBody(r,4_000_000)),size=xzUncompressedSize(packed);
  if(size===undefined||size>MAX_XZ_SUBTITLE_BYTES)throw Error('AnimeTosho subtitle is too large or damaged'+(size===undefined?'':' ('+Math.ceil(size/1e6)+' MB)'));
  const raw=Buffer.from(await xz.decompress(packed));if(isBinary(raw))throw new PictureSubtitle();
  const text=decodeSubtitle(raw,language).text;
  return convertSubtitle(text).content;
 }
 private async savedDownload(token:string):Promise<string|null> {
  if(!/^[A-Za-z0-9_-]{32}$/.test(token))return null;
  try {
   const saved=this.savedTickets.get(token);
   if(!saved || !Number.isFinite(saved.expires) || saved.expires<=Date.now() || !/^[a-f0-9]{64}$/.test(saved.key)){if(saved)this.savedTickets.delete(token);return null;}
   return await this.disk.get(saved.key)??null;
  }catch{return null;}
 }
 private rememberDownload(token:string,key:string):void {
  try {
   this.savedTickets.put(token,{key,expires:Date.now()+7*86400000});
   if(++this.ticketWrites%128===0){const records=this.savedTickets.list().sort((a,b)=>a.value.expires-b.value.expires);for(const [index,entry]of records.entries())if(entry.value.expires<=Date.now()||index<records.length-20000)this.savedTickets.delete(entry.id);}
  }catch{/* Keep successful playback usable when persistence is unavailable. */}
 }
 async download(token:string):Promise<string|null> {
  const t=this.tickets.get(token);if(!t) return this.savedDownload(token);
  if(t.expires<Date.now()) {this.removeTicket(token);return this.savedDownload(token);}
  // Deleted install or replaced keys: never call the provider with the withdrawn credential (a stored copy may still be served).
  if(!this.live(t)) {this.removeTicket(token);return this.savedDownload(token);}
  this.tickets.delete(token);this.tickets.set(token,t);
  if(t.body!==undefined) {const bytes=this.bodies.get(token)!;this.bodies.delete(token);this.bodies.set(token,bytes);return t.body;}
  if(t.pending) return t.pending;
  t.pending=this.downloads.run(async()=>{
   const stored=await this.disk.get(t.key);if(stored!==undefined)return stored;
   const cooldown=this.cooldowns.get(t.account)??await this.disk.getCooldown(t.account);
   if(cooldown && cooldown.code!=='local_daily_limit' && (cooldown.retryAt??0)>Date.now())throw cooldown;
   if(cooldown)this.cooldowns.delete(t.account);
   return t.load();
  }).then(async body=>{
   // A typeset ASS file is mostly styling: over 2 MB it is served as its dialogue only, like AnimeTosho's tracks.
   if(Buffer.byteLength(body)>2000000&&isAssContent(body))body=convertSubtitle(body).content;
   const bytes=Buffer.byteLength(body);if(bytes>2000000) throw Error('Subtitle too large');
   if(parseTimeline(body).length>=5){await this.disk.set(t.key,body);this.rememberDownload(token,t.key);}
   if(this.tickets.get(token)===t) {
    while(this.bodyBytes+bytes>64_000_000) {
     const oldest=this.bodies.keys().next().value!;
     this.bodyBytes-=this.bodies.get(oldest)!;this.bodies.delete(oldest);
     const old=this.tickets.get(oldest);if(old) old.body=undefined;
    }
    t.body=body;this.bodies.set(token,bytes);this.bodyBytes+=bytes;
   }
   return body;
  }).catch(async err=>{
   // Permanent for this upload: no subtitle, a format we cannot open, or (for an upload tied to one episode) a pack
   // without that episode. Each would otherwise be downloaded again on every pick.
   if(err instanceof NoSubtitleInArchive||err instanceof UnsupportedArchive||(err instanceof EpisodeNotInArchive&&/:\d+:\d+$/.test(t.mediaId??'')))await this.markUnusable(t.upload).catch(()=>{});
   // Anything that is not a provider HTTP answer (archive, episode or decoding problem) is a 502 to the player:
   // keep the real reason in the log, once per source per reason per 10 min.
   if(!(err instanceof ProviderError))this.logDownloadFailure(t.source,err,t.mediaId);
   const error=err instanceof ProviderError?err:new ProviderError(502,'download_failed');
   error.provider=t.source;
   if(error.retryAt){this.cooldowns.set(t.account,error);while(this.cooldowns.size>2000)this.cooldowns.delete(this.cooldowns.keys().next().value!);await this.disk.setCooldown(t.account,error);}
   throw error;
  }).finally(()=>{t.pending=undefined;});return t.pending;
 }
 /** The source a link's file comes from; undefined once its ticket is gone. */
 sourceOf(token:string):string|undefined{return this.tickets.get(token)?.source;}
 /** The file behind this link is already held here (memory or disk): reading it spends no download. */
 async isStored(token:string):Promise<boolean>{
  const t=this.tickets.get(token);
  if(!t||t.expires<=Date.now()||!this.live(t))return this.hasTicket(token);
  try{return t.body!==undefined||await this.disk.has(t.key);}catch{return false;}
 }
 async hasTicket(token:string):Promise<boolean>{
  const current=this.tickets.get(token);if(current&&current.expires>Date.now()&&this.live(current))return true;
  if(!/^[\w-]{32}$/.test(token))return false;
  try{const saved=this.savedTickets.get(token);return !!saved&&saved.expires>Date.now()&&await this.disk.has(saved.key);}catch{return false;}
 }
 private async osAuth(c:Config):Promise<{headers:Record<string,string>,base:string}> {
  const headers:Record<string,string>={'Api-Key':c.opensubtitlesApiKey!,'User-Agent':UA,Accept:'application/json'};
  if(!c.opensubtitlesUsername) return {headers,base:OS};
  const key=ProviderHub.loginKey(c);
  let login=this.logins.get(key);
  if(!login || login.expires<Date.now()) {
   let pending=this.loginPending.get(key);
   if(!pending) {
    pending=(async()=>{
   const r=await this.json(OS+'/login',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({username:c.opensubtitlesUsername,password:c.opensubtitlesPassword})});
   if(!r.token) throw Error('Login failed');
   // The API may direct VIP accounts to its alternate official API host.
   const base=r.base_url==='vip-api.opensubtitles.com' || r.base_url==='https://vip-api.opensubtitles.com'?'https://vip-api.opensubtitles.com/api/v1':OS;
   const entry={token:r.token as string,base,at:Date.now(),expires:Date.now()+20*3600000};this.logins.set(key,entry);
   while(this.logins.size>500) this.logins.delete(this.logins.keys().next().value!);
   return entry;
    })().finally(()=>this.loginPending.delete(key));
    this.loginPending.set(key,pending);
   }
   login=await pending;
  }
  headers.Authorization='Bearer '+login.token;return {headers,base:login.base};
 }
 /** OpenSubtitles searches with a refused login but does not download (401), and a login is kept for 20 hours: on a 401
  *  the login is made again, once. A login younger than a minute is not (then the account itself is refused). */
 private async osDownload(c:Config,fileId:unknown):Promise<any> {
  const key=ProviderHub.loginKey(c);
  for(let again=false;;again=true){
   const auth=await this.osAuth(c),used=this.logins.get(key);
   try{
    const answer=await this.json(auth.base+'/download',{method:'POST',headers:{...auth.headers,'Content-Type':'application/json'},body:JSON.stringify({file_id:fileId})});
    if(again)console.log(JSON.stringify({event:'opensubtitles_login_renewed',ok:true}));
    return answer;
   }catch(error){
    if(again)console.warn(JSON.stringify({event:'opensubtitles_login_renewed',ok:false}));
    if(again||!(error instanceof ProviderError)||error.status!==401||!used||Date.now()-used.at<60000)throw error;
    if(this.logins.get(key)===used)this.logins.delete(key);
   }
  }
 }
 private static loginKey(c:Config):string{return createHash('sha256').update(JSON.stringify([c.opensubtitlesApiKey,c.opensubtitlesUsername,c.opensubtitlesPassword])).digest('hex');}
 /** Starts the slow title search when the player asks for streams, so the subtitle request a few seconds later finds it done. */
 warm(c:Config,type:string,id:string){
  const media=parseMediaId(id);
  if(!c.publicUrl||!media||media.tmdb)return;
  if(c.subtitlecat&&sourceAllowed('subtitlecat')){const lang=providerLanguages(c.langPref)[0]??'ar';void this.library.list('subtitlecat',[type,id,lang],()=>this.subtitlecat.search(type,id,lang)).catch(()=>{});}
  // anime: season sizes, release lists and details land in AnimeTosho's caches before the subtitle request
  if(sourceAllowed('animetosho'))void animetoshoSearch(this.fetchImpl,type,media.id,media.season,media.episode,providerLanguages([...c.langPref,'en'])).catch(()=>{});
  if(sourceAllowed('tsukihime'))void tsukihimeSearch(this.fetchImpl,type,media.id,media.season,media.episode,providerLanguages(c.langPref)).catch(()=>{});
 }
 async search(c:Config,type:string,id:string,extras:RequestExtras={}):Promise<ProviderResult> {
  if(!c.publicUrl) return {subtitles:[],errors:[]};
  const media=parseMediaId(id);
  const imdb=media&&!media.tmdb?media.id:'',season=media?.season,episode=media?.episode; const langs=providerLanguages(c.langPref);
  // asked: every language of the shared request (queryLangs), in the same order for each search that shares it
  const asked=providerLanguages([...(c.queryLangs??[]),...langs]),others=new Set(asked.filter(l=>!langs.includes(l)));
  const jobs:Array<[string,()=>Promise<RawSubtitle[]>]>=[];
  if(c.subtitlecat && imdb) jobs.push(['Subtitle Cat',async()=>{
   const list=await this.library.list('subtitlecat',[type,id,asked[0]??'ar'],()=>this.subtitlecat.search(type,id,asked[0]??'ar'));
   return list.map(s=>aiMarked(this.ticket(c,'subtitlecat',s.id,s.language,s.release,()=>this.text(s.url,SUBTITLECAT_HEADERS,{language:s.language})),true));
  }]);
  if(yifyEnabled() && imdb && type==='movie') jobs.push(['YIFY',async()=>{
   const list=await this.library.list('yify',[type,imdb,asked[0]??'ar'],()=>yifySearch(this.fetchImpl,type,imdb,asked[0]??'ar'));
   return list.map(s=>this.ticket(c,'yify',s.id,s.language,s.release,()=>this.text(s.url,YIFY_HEADERS,{language:s.language}),id));
  }]);
  if(c.communityToken==='shared'&&communityBase()) jobs.push(['Stremio Community Subtitles',async()=>{
   const list=await communitySearch(this.fetchImpl,type,id,asked[0]??'ar',extras);
   return list.flatMap(s=>!s.id||s.id==='undefined'?[]:[aiMarked(this.ticket(c,'community',s.id,s.language,s.release,()=>this.text(s.url,{}, {language:s.language}),id),s.ai===true)]);
  }]);
  // Free sources without keys (no daily search cap): Addic7ed through Gestdown for TV episodes,
  // AnimeTosho for the subtitle tracks of anime releases.
  // Absolutely numbered anime packs ("Show - 19.srt" for S2E7): looked up only when a pack has no SxxEyy match.
  const absolute=imdb&&season&&episode&&Number(season)>1?()=>beforeDeadline(absoluteEpisodeFor(imdb,Number(season),Number(episode)),Date.now()+3000,()=>undefined):undefined;
  const ep={season:season?Number(season):undefined,episode:episode?Number(episode):undefined,...(absolute?{absolute}:{})};
  // Long anime AniDB numbers 1..N (One Piece): the key-based sources file it as one season, so they are asked for
  // S1E<running number> (see runningNumbers: kitsu episode, file name, TVDB absolute number) instead of the player's season/episode.
  const longRun=imdb&&season&&episode&&anidbTarget('series',imdb,Number(season),Number(episode))?.kind==='running'
   ?runningNumbers(this.fetchImpl,imdb,Number(season),Number(episode),extras).then(n=>n[0]).catch(()=>undefined):Promise.resolve(undefined);
  const keyed=async()=>{const n=await longRun;return n===undefined?{season,episode}:{season:'1',episode:String(n)};};
  // Anime the sites cut into other seasons (site-seasons.ts): asked for under the player's numbering and under theirs.
  const siteNumbers:Promise<SiteNumbering>=imdb&&type==='series'&&season&&episode
   ?beforeDeadline(siteNumbering(this.fetchImpl,imdb,Number(season),Number(episode)).catch(()=>({})),Date.now()+3000,()=>({})):Promise.resolve({});
  type Place={season:string|undefined;episode:string|undefined;absolute?:()=>Promise<number|undefined>};
  const everyPlace=async(run:(place:Place)=>Promise<RawSubtitle[]>):Promise<RawSubtitle[]>=>{
   const [asked,site]=await Promise.all([keyed(),siteNumbers]);
   const first=run({...asked,...(absolute?{absolute}:{})}).then(list=>withoutClash(list,site,Number(season),Number(episode),r=>String(r.releaseName??'')));
   if(!site.alternate)return first;
   const parts=await Promise.allSettled([first,run({season:String(site.alternate.season),episode:String(site.alternate.episode),absolute:async()=>site.running})]);
   const found=parts.flatMap(p=>p.status==='fulfilled'?[p.value]:[]);if(!found.length)throw (parts[0] as PromiseRejectedResult).reason;
   const seen=new Set<string>();return found.flat().filter(row=>!seen.has(row.id)&&!!seen.add(row.id));
  };
  if(imdb && type==='series' && season && episode) jobs.push(['Gestdown',async()=>{
   const list=await this.library.list('gestdown',[type,imdb,season,episode,asked],()=>gestdownSearch(this.fetchImpl,type,imdb,season,episode,asked));
   return list.map(s=>this.ticket(c,'gestdown',s.id,s.language,s.release,()=>this.text(s.url,{'User-Agent':'SubSyncer'},{language:s.language}),id));
  }]);
  // Keyless sites added 2026-12-02 (from USS's source list): Moviesubtitles.org (films, many languages incl. Arabic and
  // Brazilian Portuguese), Subtitulamos.tv (series: English, Spanish, French, Catalan, Galician), AltyaziDB (Turkish, English).
  if(imdb && type==='movie' && sourceAllowed('moviesubtitles')) jobs.push(['Moviesubtitles.org',async()=>{
   const list=await this.library.list('moviesubtitles',[type,imdb,asked],()=>moviesubtitlesSearch(this.fetchImpl,type,imdb,asked));
   return list.map(s=>this.ticket(c,'moviesubtitles',s.id,s.language,s.release,()=>this.text(s.url,MOVIESUBTITLES_HEADERS,{language:s.language}),id));
  }]);
  if(imdb && type==='series' && season && episode && sourceAllowed('subtitulamos')) jobs.push(['Subtitulamos',async()=>{
   const list=await this.library.list('subtitulamos',[type,imdb,season,episode,asked],()=>subtitulamosSearch(this.fetchImpl,type,imdb,season,episode,asked));
   return list.map(s=>this.ticket(c,'subtitulamos',s.id,s.language,s.release,()=>this.text(s.url,{'User-Agent':'Mozilla/5.0'},{...ep,language:s.language}),id));
  }]);
  // Napisy24.pl: Polish films and episodes, keyless.
  if(imdb && asked.includes('pl') && sourceAllowed('napisy24')) jobs.push(['Napisy24',async()=>{
   const list=await this.library.list('napisy24',[type,imdb,season,episode],()=>napisy24Search(this.fetchImpl,type,imdb,season,episode,asked));
   return list.map(s=>this.ticket(c,'napisy24',s.id,s.language,s.release,async()=>withoutStyleCodes(await this.text(s.url,NAPISY24_HEADERS,{...ep,language:s.language})),id));
  }]);
  // Language-specific sources with the install's own account or key (keyed-sources.ts).
  if(imdb && c.titloviUsername && c.titloviPassword) jobs.push(['Titlovi.com',async()=>{
   const list=await titloviSearch(this.fetchImpl,{username:c.titloviUsername!,password:c.titloviPassword!},type,imdb,season,episode,asked);
   return list.map(s=>this.ticket(c,'titlovi',s.id,s.language,s.release,()=>this.text(s.url,{'User-Agent':'SubSyncer'},{...ep,language:s.language}),id));
  }]);
  if(imdb && c.subsroApiKey) jobs.push(['Subs.ro',async()=>{
   const list=await subsroSearch(this.fetchImpl,c.subsroApiKey!,imdb,asked);
   return list.map(s=>this.ticket(c,'subsro',s.id,s.language,s.release,()=>this.text(s.url,subsroHeaders(c.subsroApiKey!),{...ep,language:s.language}),id));
  }]);
  if(imdb && c.jimakuApiKey) jobs.push(['Jimaku',async()=>{
   const list=await jimakuSearch(this.fetchImpl,c.jimakuApiKey!,type,imdb,season,episode,[...asked,...(c.queryLangs??[])]);
   return list.map(s=>this.ticket(c,'jimaku',s.id,s.language,s.release,()=>this.text(s.url,{'User-Agent':'SubSyncer',Authorization:c.jimakuApiKey!},{language:'ja'}),id));
  }]);
  if(imdb && c.altyazidbApiKey) jobs.push(['AltyaziDB API',async()=>{
   const list=await altyazidbApiSearch(this.fetchImpl,c.altyazidbApiKey!,type,imdb,season,episode,asked);
   return list.map(s=>this.ticket(c,'altyazidb-api',s.id,s.language,s.release,()=>this.text(s.url,altyazidbHeaders(c.altyazidbApiKey!),{...ep,language:s.language}),id));
  }]);
  // Without a key, AltyaziDB's public pages (the API with the install's key above replaces them).
  if(imdb && !c.altyazidbApiKey && sourceAllowed('altyazidb')) jobs.push(['AltyaziDB',async()=>{
   const list=await this.library.list('altyazidb',[type,imdb,season,episode,asked],()=>altyazidbSearch(this.fetchImpl,type,imdb,season,episode,asked));
   return list.map(s=>this.ticket(c,'altyazidb',s.id,s.language,s.release,async()=>{
    const b=new Uint8Array(await readBoundedBody(await altyazidbDownload(this.fetchImpl,s.url),ARCHIVE_BYTES));
    return isArchive(b)?extractFromPack(b,{...ep,language:s.language}):decodeSubtitle(Buffer.from(b),s.language).text;
   },id));
  }]);
  if(imdb) jobs.push(['AnimeTosho',async()=>{
   const list=await animetoshoSearch(this.fetchImpl,type,imdb,season,episode,asked,extras);
   return list.map(s=>sameFileRow(this.ticket(c,'animetosho',s.id,s.language,s.release,()=>this.animetoshoText(s.url,s.language),id),s));
  }]);
  // TsukiHime and aninzb: the subtitle tracks of anime releases (keyless, AniDB-mapped episodes only);
  // TheSubtitleDB: an open database by IMDb id for any film or episode.
  if(imdb) jobs.push(['TsukiHime',async()=>{
   const list=await tsukihimeSearch(this.fetchImpl,type,imdb,season,episode,asked,extras);
   return list.map(s=>sameFileRow(this.ticket(c,'tsukihime',s.id,s.language,s.release,()=>this.animetoshoText(s.url,s.language,TSUKIHIME_STORAGE),id),s));
  }]);
  if(imdb) jobs.push(['aninzb',async()=>{
   const list=await aninzbSearch(this.fetchImpl,type,imdb,season,episode,asked,extras);
   return list.map(s=>sameFileRow(this.ticket(c,'aninzb',s.id,s.language,s.release,async()=>{if(!s.url.startsWith(ANINZB_FILES))throw Error('Bad aninzb link');return convertSubtitle(await this.text(s.url,{'User-Agent':'SubSyncer'},{language:s.language})).content;},id),s));
  }]);
  if(media) jobs.push(['TheSubtitleDB',async()=>{
   const list=await this.library.list('thesubtitledb',[type,media.id,season,episode,asked],async()=>{
    const anime=imdb?await anidbEpisode(this.fetchImpl,type,imdb,season,episode,extras).catch(()=>null):null;
    return thesubtitledbSearch(this.fetchImpl,type,media.id,season,episode,asked,anime);
   });
   const site=await siteNumbers,kept=withoutClash(list,site,Number(season),Number(episode),s=>s.release),place=site.alternate;
   if(place){
    const there=await this.library.list('thesubtitledb',[type,media.id,String(place.season),String(place.episode),asked],()=>thesubtitledbSearch(this.fetchImpl,type,media.id,String(place.season),String(place.episode),asked,null)).catch(()=>[]);
    const known=new Set(kept.map(s=>s.id));kept.push(...there.filter(s=>!known.has(s.id)));
   }
   return kept.map(s=>aiMarked(this.ticket(c,'thesubtitledb',s.id,s.language,s.release,()=>this.thesubtitledbText(s.url,s.language),id),s.ai===true));
  }]);
  if(c.opensubtitlesApiKey && imdb) jobs.push(['OpenSubtitles',()=>everyPlace(async({season,episode,absolute})=>{
   // The API redirects queries that are not canonical: an episode is searched by
   // its series (parent_imdb_id), ids carry no leading zeros, keys are sorted and values lowercase.
   const auth=await this.osAuth(c),numeric=String(Number(imdb.slice(2))),q=new URLSearchParams({languages:[...new Set(asked.flatMap(openSubtitlesLanguages))].sort().join(',').toLowerCase()});
   if(season && episode) {q.set('parent_imdb_id',numeric);q.set('season_number',String(Number(season)));q.set('episode_number',String(Number(episode)));}
   else q.set('imdb_id',numeric);
   if(extras.videoHash) q.set('moviehash',extras.videoHash.toLowerCase());
   q.sort();
   const r=await this.json(auth.base+'/subtitles?'+q,{headers:auth.headers});
   const fetchFile=async(fileId:unknown,language:string|undefined)=>{
    // Only this account's cached allowance is now stale.
    this.accountUsage.delete(this.usageKey('opensubtitles',JSON.stringify([c.opensubtitlesApiKey,c.opensubtitlesUsername,c.opensubtitlesPassword])));const download=await this.osDownload(c,fileId);
    if(typeof download.link!=='string') throw Error('No download link');return this.text(download.link,{}, {language});
   };
   return rows(r).flatMap(s=>openSubtitlesParts(s.attributes?.files??[],!!(season&&episode)).map((part:Item[])=>{
    const a=s.attributes,f=part[0]!;
    // A film on 2-4 discs (cd_number 1..n) is one row: each disc downloaded, then joined (a failed join keeps the longest disc).
    const result=part.length>1
     ?this.ticket(c,'opensubtitles-api',part.map(p=>String(p.file_id)).join('+'),a.language??'en',a.release??f.file_name??'',async()=>{
       const texts:string[]=[];for(const p of part)texts.push(await fetchFile(p.file_id,a.language));
       return joinDiscs(texts)??texts.reduce((best,t)=>t.length>best.length?t:best);
      })
     :this.ticket(c,'opensubtitles-api',String(f.file_id),a.language??'en',a.release??f.file_name??'',()=>fetchFile(f.file_id,a.language));if(a.moviehash_match===true) result.moviehash=true;const downloads=Number(a.download_count);if(Number.isSafeInteger(downloads)&&downloads>0)result.downloads=downloads;return hiMarked(aiMarked(result,providerSaysAi(s)),a.hearing_impaired===true);
   })).slice(0,100);
  })]);
  if(c.subdlApiKey && imdb) jobs.push(['SubDL',()=>everyPlace(async({season,episode,absolute})=>{
   const q=new URLSearchParams({api_key:c.subdlApiKey!,imdb_id:imdb,languages:[...new Set(asked.map(subdlLanguage))].join(','),type:type==='series'?'tv':'movie',subs_per_page:'30'});
   if(season && episode) {q.set('season_number',season);q.set('episode_number',episode);}
   const shareKey=(()=>{const k=new URLSearchParams(q);k.delete('api_key');k.sort();return 'subdl?'+k;})();
   const r=await this.sharedAnswer(shareKey,4*3600_000,async()=>{this.searchBudget.reserve('subdl',c.subdlApiKey!);return this.json('https://api.subdl.com/api/v1/subtitles?'+q);});
   return rows(r.subtitles).slice(0,100).flatMap(s=>{
    const match=/\/subtitle\/([\w-]+)\.zip/.exec(s.url??'');if(!match) return [];
    // Only what the download needs: a link lives for hours, and naming `s` in it would keep the whole answer row.
    const file=match[1]!,language=s.language??s.lang;
    return [hiMarked(aiMarked(this.ticket(c,'subdl',match[1]!,s.language??s.lang??'en',s.release_name??s.name??'',()=>this.text('https://dl.subdl.com/subtitle/'+file+'.zip?api_key='+encodeURIComponent(c.subdlApiKey!),{}, {season:season?Number(season):undefined,episode:episode?Number(episode):undefined,language,...(absolute?{absolute}:{})},undefined,ARCHIVE_BYTES),id),providerSaysAi(s)),s.hi===true||s.hearing_impaired===true)];
   });
  })]);
  if(c.subsourceApiKey && imdb) jobs.push(['SubSource',()=>everyPlace(async({season,episode,absolute})=>{
   const headers={'X-API-Key':c.subsourceApiKey!};const q=new URLSearchParams({searchType:'imdb',imdb});if(season) q.set('season',season);
   // one daily-budget unit per search that reaches SubSource (either of its two calls), none when both answers are shared
   let spent=false;const spend=()=>{if(!spent){spent=true;this.searchBudget.reserve('subsource',c.subsourceApiKey!);}};
   const movies=rows(await this.sharedAnswer('subsource-movies?'+q,24*3600_000,async()=>{spend();return this.json(SS+'/movies/search?'+q,{headers});}));
   // A season search can list every season of the show; take the requested one when it is listed.
   const movie=(season?movies.find(m=>m?.season!=null&&Number(m.season)===Number(season)):undefined)??movies[0];if(!movie) return [];
   const params=new URLSearchParams({movieId:String(movie.id??movie.movieId),language:[...new Set(asked.map(subsourceLanguage))].join(','),sort:'popular',limit:'100'});
   const list=rows(await this.sharedAnswer('subsource-subtitles?'+params,4*3600_000,async()=>{spend();return this.json(SS+'/subtitles?'+params,{headers});}));
   return list.flatMap(s=>{
    // Prefer explicit episode metadata; release parsing in the pipeline handles missing metadata.
    // null/'' is a season pack (Number(null) is 0), kept for the archive pick.
    if(episode && s.episode!=null && s.episode!=='' && Number(s.episode)!==Number(episode)) return [];
    const subId=String(s.subtitleId??s.id??'');if(!/^\d+$/.test(subId)) return [];
    const language=s.language;
    const release=Array.isArray(s.releaseInfo)?s.releaseInfo.join(' / '):s.releaseInfo??s.releaseName??s.name??'';
    const downloads=Number(s.downloads??s.downloadCount??s.download_count);
    return [withDownloads(hiMarked(aiMarked(this.ticket(c,'subsource',subId,s.language??'en',release,async()=>{
     // Season packs pass 10 MB (17 SubSource downloads refused as too large, 2026-11-13..15).
     const r=await this.fetchRetry(SS+'/subtitles/'+subId+'/download',{headers,maxBytes:ARCHIVE_BYTES} as RequestInit);
     if(!r.ok) throw await providerError(r);
     if((r.headers.get('content-type')??'').includes('json')) {const j:any=await r.json();const link=j.downloadUrl??j.download_url??j.url??j.data?.downloadUrl??j.data?.url;if(typeof link!=='string') throw Error('No download link');return this.text(link,{}, {season:season?Number(season):undefined,episode:episode?Number(episode):undefined,language,...(absolute?{absolute}:{})});}
     const b=new Uint8Array(await readBoundedBody(r,ARCHIVE_BYTES));return isArchive(b)?extractFromPack(b,{season:season?Number(season):undefined,episode:episode?Number(episode):undefined,language,...(absolute?{absolute}:{})}):decodeSubtitle(Buffer.from(b),language).text;
    },id),providerSaysAi(s)),s.hearingImpaired===true||s.hearing_impaired===true||s.hi===true),downloads)];
   });
  })]);
  if(c.wyzieApiKey && media) jobs.push(['Wyzie',()=>everyPlace(async({season,episode,absolute})=>{
   const q=new URLSearchParams({id:media.tmdb?media.id.slice(5):media.id,language:[...new Set(asked.map(wyzieLanguage))].join(','),format:'srt',source:'all',key:c.wyzieApiKey!,limit:'200'});
   if(season && episode) {q.set('season',season);q.set('episode',episode);}
   // Wyzie answers a title with no subtitles as HTTP 400 "No subtitles found": an empty result, not a key problem.
   const res=await this.fetchImpl('https://sub.wyzie.io/search?'+q,{signal:AbortSignal.timeout(15000)});
   // 404 is "title unknown" to Wyzie: no subtitles, not a failure.
   if(res.status===404){await res.arrayBuffer().catch(()=>{});return [];}
   if(!res.ok){const body:any=res.status===400?await res.clone().json().catch(()=>null):null;if(body?.message==='No subtitles found')return [];throw await providerError(res);}
   const r=await res.json();
   return rows(r).filter(s=>s.ai!==true&&s.source!=='ai'&&!/(?:yify|yts)/i.test(String(s.source??''))).slice(0,200).flatMap(s=>typeof s.url!=='string'?[]:[hiMarked(aiMarked(this.ticket(c,'wyzie-'+(s.source??'all'),s.id===undefined||s.id===null||String(s.id)==='undefined'?s.url:String(s.id),s.language??'en',s.release??s.fileName??'',()=>this.text(s.url,{}, {language:s.language}),id),providerSaysAi(s)),s.isHearingImpaired===true||s.hearingImpaired===true)]);
  })]);
  const sourceKeys:Record<string,string>={Gestdown:'gestdown','Moviesubtitles.org':'moviesubtitles',Subtitulamos:'subtitulamos',Napisy24:'napisy24',AltyaziDB:'altyazidb','Titlovi.com':'titlovi','Subs.ro':'subsro',Jimaku:'jimaku','AltyaziDB API':'altyazidb-api',AnimeTosho:'animetosho',TsukiHime:'tsukihime',aninzb:'aninzb',TheSubtitleDB:'thesubtitledb','Subtitle Cat':'subtitlecat','Stremio Community Subtitles':'community',OpenSubtitles:'opensubtitles',SubDL:'subdl',SubSource:'subsource',Wyzie:'wyzie-byok',YIFY:'yify'};
  if(onlySources()||disabledSources())jobs.splice(0,jobs.length,...jobs.filter(([name])=>sourceAllowed(sourceKeys[name]??name)));
  const timeoutMs=searchTimeoutMs(c.searchDeadlineMs);
  const identity=createHash('sha256').update(JSON.stringify([type,id,asked,extras,c.subdlApiKey,c.subsourceApiKey,c.wyzieApiKey,c.opensubtitlesApiKey,c.opensubtitlesUsername,c.opensubtitlesPassword,c.titloviUsername,c.titloviPassword,c.subsroApiKey,c.jimakuApiKey,c.altyazidbApiKey,c.communityToken,c.subtitlecat,c.publicUrl,yifyEnabled(),process.env.ONLY_SOURCES??'',timeoutMs,!!c.playbackDeadlineAt,!!c.testingLimitBypass,
   // keyed rows are bound to their install (ticket owner), so a search spending an install's own key is that install's alone
   [c.subdlApiKey,c.subsourceApiKey,c.wyzieApiKey,c.opensubtitlesApiKey,c.titloviUsername,c.subsroApiKey,c.jimakuApiKey,c.altyazidbApiKey].some(Boolean)?c.installOwner??'':''])).digest('hex');
  let state=this.searches.get(identity);
  // a finished search is reused for 5 minutes, so reopening a title costs no daily searches
  if(state?.completedAt && Date.now()-state.completedAt>300000){this.searches.delete(identity);state=undefined;}
  if(!state){
    // A source that just answered 429 rests two minutes for that key (or for the server, keyless): Wyzie was refused in
    // about half of all ten-minute windows and SubDL 77 times in 39 h (2026-12-08), each request asking again.
    const ownKeys:Record<string,string|undefined>={SubDL:c.subdlApiKey,SubSource:c.subsourceApiKey,Wyzie:c.wyzieApiKey,OpenSubtitles:c.opensubtitlesApiKey};
    const restKey=(name:string)=>name+'|'+createHash('sha256').update(ownKeys[name]??'').digest('hex').slice(0,16);
    state=new SearchBatch(jobs.map(async([name,run]):Promise<SearchPart>=>{
      const started=Date.now();
      const rest=this.searchRests.get(restKey(name));
      if(rest&&rest.until>started)return {name,subtitles:[],error:name+searchProblem(name,rest.error),latencyMs:0};
      try{
        // SubDL / SubSource spend their budget only when a search actually reaches them (sharedAnswer misses)
        const paid:Record<string,[string,string|undefined]>={OpenSubtitles:['opensubtitles',c.opensubtitlesApiKey],Wyzie:['wyzie',c.wyzieApiKey]};
        const account=paid[name];if(account?.[1])this.searchBudget.reserve(account[0],account[1]);
        const subtitles=await settleSearch(run,timeoutMs);
        if(rest)this.searchRests.delete(restKey(name));
        return {name,subtitles,error:null,latencyMs:Date.now()-started};
      }
      catch(error){
        const restFor=searchRestMs(error,!!ownKeys[name],rest?.strikes??0);
        if(restFor){const strikes=(rest?.strikes??0)+1;this.searchRests.delete(restKey(name));this.searchRests.set(restKey(name),{until:Date.now()+restFor,error:error as ProviderError,strikes});while(this.searchRests.size>2000)this.searchRests.delete(this.searchRests.keys().next().value!);}
        this.logSourceFailure(name,error);return {name,subtitles:[],error:name+searchProblem(name,error),latencyMs:Date.now()-started};
      }
    }));
    this.searches.set(identity,state);
    const current=state;
    void state.pending.finally(()=>{if(!c.playbackDeadlineAt&&this.searches.get(identity)===current)this.searches.delete(identity);});
    // Final per-source times (slow sources finish after the answer), to tune the playback budget.
    void state.pending.then(parts=>console.log(JSON.stringify({event:'search_sources',mediaId:id,sources:parts.map(p=>({name:p.name,ms:p.latencyMs,rows:p.subtitles.length,...(p.error?{error:true}:{})}))})),()=>{});
    while(this.searches.size>500)this.searches.delete(this.searches.keys().next().value!);
  }
  // Stremio receives a single response; late background rows cannot update its picker.
  // Plenty of rows already in: stop waiting for the slow sources (after SearchBatch's short grace).
  // Slow sources that rarely add a row (prod 2026-12-08: AnimeTosho p90 8 s on anime with rows 8% of the time, AltyaziDB
  // over 3 s in 1,168 searches with rows 6%) are not waited for once every other source has answered with something:
  // they finish in the background and the next request (same search, kept 5 minutes) has their rows.
  const early=jobs.map(([name])=>name).filter(name=>!LATE_SOURCES.has(name));
  const enough=(parts:SearchPart[])=>{
   const rows=parts.reduce((n,p)=>n+p.subtitles.filter(s=>!others.has(s.lang)).length,0);
   return rows>=Math.max(1,c.maxResults??8)*3||rows>0&&early.length<jobs.length&&early.every(name=>parts.some(p=>p.name===name));
  };
  const results=c.playbackDeadlineAt ? await state.ready(enough,Math.min(playbackSearchDeadline(c.playbackDeadlineAt),c.searchDeadlineAt??Infinity)) : c.searchDeadlineAt!==undefined?await state.ready(()=>false,c.searchDeadlineAt):await state.pending;
  const loading=jobs.map(([name])=>name).filter(name=>!results.some(r=>r.name===name));
  const providers:NonNullable<ProviderResult['providers']>=results.map(r=>({name:r.name,status:(r.error?'error':'ready') as 'error'|'ready'|'loading',latencyMs:r.latencyMs,rows:r.subtitles.length,...(r.error?{problem:r.error}:{})}));
  providers.push(...loading.map(name=>({name,status:'loading' as const,latencyMs:undefined})));

  const errors=[...results.flatMap(x=>x.error?[x.error]:[]),...loading.map(name=>name+' search still loading')],warnings=new Map<string,ProviderError>(),subtitles:RawSubtitle[]=[];
  // One cooldown read per account per response, not one per row.
  const accountCooldowns=new Map<string,Promise<ProviderError|undefined>>();
  let aiHidden=0;
  for(const s of results.flatMap(x=>x.subtitles)){
   if(others.has(s.lang))continue;
   if(hiddenAsAi(s,c)){aiHidden++;continue;}
   const token=/\/file\/([A-Za-z0-9_-]{32})\.srt$/.exec(s.url)?.[1];const t=token?this.tickets.get(token):undefined;
   // A storage fault in these checks keeps the row (and the rest of the list) rather than failing the search.
   if(t&&!accountCooldowns.has(t.account))accountCooldowns.set(t.account,Promise.resolve().then(()=>this.cooldowns.get(t.account)??this.disk.getCooldown(t.account)).catch(()=>undefined));
   if(t&&await this.isUnusable(t.upload).catch(()=>false))continue;
   const cooldown=t?await accountCooldowns.get(t.account):undefined;
   if(cooldown && cooldown.code!=='local_daily_limit' && (cooldown.retryAt??0)>Date.now()){
    warnings.set(t!.source,cooldown);
    if(t!.body===undefined && !(await this.disk.has(t!.key).catch(()=>false)))continue;
   }
   subtitles.push(s);
  }
  if(aiHidden)console.log(JSON.stringify({event:'provider_ai_hidden',mediaId:id,rows:aiHidden}));
  for(const [source,error] of warnings)errors.push(source+': download quota exhausted; resets '+new Date(error.retryAt!).toISOString());
  const retryAt=Math.min(...[...warnings.values()].map(e=>e.retryAt!));
  return {subtitles,errors,providers,stableErrors:loading.length===0 && errors.length>0 && results.every(r=>!r.error),...(Number.isFinite(retryAt)?{nextRetryAt:retryAt}:{})};
 }
}

