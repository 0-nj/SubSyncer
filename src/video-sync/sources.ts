import { createHash } from 'node:crypto';
import type { Config } from '../config.js';
import type { RequestExtras } from '../types.js';
import { findWebdavFile, webdavConfig } from './webdav.js';
import { publicFetch } from '../public-fetch.js';
import { isFetchableUrl } from '../net.js';
import {isAioProxyStream,isAioUsenetStream,isExternalProxyStream,isPublicVideoUrl,isTorBoxVideo,isStremThruTorBoxLink} from './range.js';
import {selfHostServiceAllowed,homeServer} from '../runtime-settings.js';
import {TimingError,timingFailure,retryAfterMs,refusalDetail,errorDetail,type TimingDiagnostic,type TimingFailure} from './diagnostics.js';
export interface VideoFile {url:string;name:string;size:number;hash?:string;source:'torbox'|'premiumize'|'realdebrid'|'alldebrid'|'stream-addon'|'aiostreams-usenet'|'aiostreams-debrid'|'aiostreams-webdav';
 /** An AIOStreams debrid row served through the MediaFlow or StremThru proxy set in AIOStreams (not its own proxy). */proxy?:'mediaflow'|'stremthru';
 /** A self-hosted Usenet row: its size is the NZB's, the served file is a little smaller. */nzb?:boolean;
 /** AIOStreams Usenet: its streamData.size (the same NZB-listed size as videoSize, kept for the size log). */fileSize?:number;
 /** A same-name AIOStreams Usenet repost: use it only if its served file is a little under this size (the played row's NZB size,
  *  which counts yEnc/PAR2 overhead: served files measured 0.926 and 0.934 of it, 2026-12-02). */confirmSize?:number}
/** Served file ÷ NZB size accepted for a same-name repost. */
export const NZB_FILE_RATIO={min:.85,max:1};
/** AIOStreams' size of the file inside a Usenet row (what its formatter shows), when it sent one. */
export function aioFileSize(stream:any):number|undefined{const v=stream?.streamData?.size;return Number.isSafeInteger(v)&&v>0?v:undefined;}
export interface VideoSourceOptions {
 fetch?:typeof fetch;onDiagnostic?:(event:TimingDiagnostic)=>void;
 freshAccount?:boolean;skipStreamLookup?:boolean;
 /** Tests: the fetch for the owner's AIOStreams WebDAV (a private address, so never the public fetch). */webdavFetch?:typeof fetch;skipImmediateRefresh?:boolean;discoveryDeadlineAt?:number;
 /** Wait before asking AIOStreams a second time (tests set 0). */aioRetryMs?:number;
}
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
/** `read`: when the whole list was read; `ids`: the newest items seen per kind, to notice when a top-up missed some. */
interface SavedList {expires:number;files:any[];checked:number;read:number;ids:Map<string,Set<number>>}
const filesCache=new Map<string,SavedList>();
/** A list is read whole again after this long; a large one (TORBOX_SLOW_LIST_FILES) after TORBOX_LARGE_LIST_MS, and in
 *  between only topped up, also when a poll asks for a fresh one: whole lists of large accounts, read again every two
 *  minutes and on every poll, were about 45 GB a day (prod 2026-12-29, 37 million files listed for 285 accounts). */
export const TORBOX_LIST_MS=120000;
export const TORBOX_LARGE_LIST_MS=30*60000;
/** Saved lists together hold at most this many files (about 100 MB); the oldest go first. */
export const TORBOX_SAVED_FILES=300000;
const TORBOX_SAVED_LISTS=100;
function saveList(identity:string,list:SavedList):void{
  filesCache.delete(identity);filesCache.set(identity,list);
  let files=0;for(const saved of filesCache.values())files+=saved.files.length;
  for(const [oldest,saved]of filesCache){
    if(oldest===identity||(files<=TORBOX_SAVED_FILES&&filesCache.size<=TORBOX_SAVED_LISTS))break;
    filesCache.delete(oldest);files-=saved.files.length;
  }
}
const peeks=new Map<string,Promise<any[]>>();
/** A saved list older than this is topped up with TorBox's newest items before use: the debrid addon adds the
 *  torrent when play is pressed, about two seconds before the subtitle request (2026-11-20: a 2-minute-old list
 *  missed it, and the fresh list came 6.5 s later, after the response). */
export const TORBOX_PEEK_AFTER_MS=3000;
/** TorBox lists newest first: this many rows per kind cover what a play just added. */
export const TORBOX_PEEK_ROWS=25;
function torboxEntries(item:any,kind:string):any[]{
  const out:any[]=[];
  for(const file of Array.isArray(item?.files)?item.files:[]){
    const entry={containerId:Number(item.id),fileId:Number(file.id),kind,addedAt:Date.parse(item.created_at)||0,container:String(item.name||'').slice(0,500),name:String(file.short_name||file.name||''),size:Number(file.size),hash:typeof file.opensubtitles_hash==='string'?file.opensubtitles_hash:undefined};
    if(Number.isSafeInteger(entry.containerId)&&Number.isSafeInteger(entry.fileId)&&Number.isSafeInteger(entry.size)&&usable(entry))out.push(entry);
  }
  return out;
}
/** The newest rows of every kind, fresh from TorBox (one small request each, in parallel); a failing kind adds nothing. */
interface NewestRows {kind:string;ids:number[];files:any[]}
function newestByKind(key:string,fetcher:typeof fetch):Array<Promise<NewestRows>>{
  return ['torrents','usenet','webdl'].map(kind=>sourceJson(`https://api.torbox.app/v1/api/${kind}/mylist?limit=${TORBOX_PEEK_ROWS}&offset=0&bypass_cache=true`,{Authorization:'Bearer '+key},fetcher)
    .then(data=>{const items:any[]=Array.isArray(data.data)?data.data:[];return {kind,ids:items.map(item=>Number(item?.id)),files:items.flatMap(item=>torboxEntries(item,kind))};}).catch(()=>({kind,ids:[],files:[]})));
}
const pending=new Map<string,Promise<any[]>>();
/** Beside a slow full listing: the newest rows of each kind. */
const newestPending=new Map<string,Array<Promise<any[]>>>();
/** Files last listed per account. A known large account's newest rows are asked at once; any other's only when its full
 *  list takes longer than this, so a quick list or a refused key costs no extra request. */
export const TORBOX_NEWEST_AFTER_MS=400;
const accountSizes=new Map<string,number>();
export const TORBOX_SLOW_LIST_FILES=500;
function askNewest(identity:string,key:string,fetcher:typeof fetch,task:Promise<any[]>):void{
  const slow=(accountSizes.get(identity)??0)>=TORBOX_SLOW_LIST_FILES;
  const start=slow?Promise.resolve(newestByKind(key,fetcher)):new Promise<Array<Promise<NewestRows>>>(resolve=>{const timer=setTimeout(()=>resolve(pending.get(identity)===task?newestByKind(key,fetcher):[]),TORBOX_NEWEST_AFTER_MS);timer.unref?.();});
  newestPending.set(identity,[0,1,2].map(i=>start.then(async kinds=>(await kinds[i])?.files??[])));
}
/** The full list, or as soon as one kind's newest rows satisfy `enough`, those rows: 1,000+ files take 2.9 s to list
 *  (median, prod 2026-12-22), and the played file is usually the newest. The full listing goes on and fills the cache. */
function fullOrNewest(identity:string,full:Promise<any[]>,enough?:(files:any[])=>boolean):Promise<any[]>{
  const newest=enough?newestPending.get(identity):undefined;if(!newest)return full;
  return Promise.race([full,new Promise<any[]>(resolve=>{for(const rows of newest)void rows.then(files=>{if(enough!(files))resolve(files);});})]);
}
/** A key TorBox refuses (401/403 on every list) stays refused: one dead key asked 311 times in three hours (2026-11-12). */
const AUTH_FAILURE_MS=15*60000;
const PLAN_FAILURE_MS=6*3600000;
const authFailures=new Map<string,{until:number;error:unknown}>();
/** Refusals answered from authFailures (no TorBox call): already logged once, not logged again on every poll. */
const rememberedFailures=new WeakSet<object>();
/** "No file in the account" is logged once per account and video for ten minutes, not on each poll (5,220 lines in 39 h, 2026-12-08). */
const emptyLookupsLogged=new Map<string,number>();
export const sourceJson=async(url:string,headers:Record<string,string>={},fetcher:typeof fetch=publicFetch as typeof fetch):Promise<any>=>{
  const r=await fetcher(url,{headers:{Accept:'application/json','User-Agent':'SubSyncer/1.5.5',...headers},signal:AbortSignal.timeout(12000)});
  if(!r.ok)throw new TimingError('Timing connection unavailable',r.status===429?'rate_limited':'http_error',r.status===429||r.status>=500,r.status,retryAfterMs(r.headers.get('retry-after')),undefined,await refusalDetail(r));
  let data:any;try{data=await r.json();}catch{throw new TimingError('Invalid timing connection response','invalid_response',false,r.status);}
  if(data?.success===false)throw new TimingError('Timing connection rejected','connection_rejected',false,r.status,undefined,undefined,errorDetail([data?.error,data?.detail,data?.message].find(x=>typeof x==='string'&&x)??'success=false'));return data;
};
/** TorBox list paging: up to 2,000 items per kind, as before. */
const TORBOX_PAGE=200,TORBOX_MIN_PAGE=25,TORBOX_LIST_CEILING=2000,TORBOX_PARALLEL_PAGES=3;
const VIDEO_EXTENSION=/\.(mkv|mp4|m4v|webm)$/i;
const basename=(s:string)=>s.replace(/\\/g,'/').split('/').at(-1)!.toLowerCase();
/** Same file name; a missing extension on either side is ignored (Usenet), two different ones are not. Usenet names
 *  also ignore how words are separated: AIOStreams lists `The.Show.S01E10.DDP5.1-NTb` while the app names the played
 *  file `The Show S01E10 DDP5 1-NTb`. */
export function sameName(a:string,b:string):boolean{
  const x=basename(a),y=basename(b);
  if(x===y)return true;
  if(VIDEO_EXTENSION.test(x)&&VIDEO_EXTENSION.test(y))return false;
  const words=(s:string)=>s.replace(VIDEO_EXTENSION,'').replace(/[\s._]+/g,' ').trim();
  return words(x)===words(y);
}
/** The AIOStreams Usenet row last matched to a played file, per AIOStreams link, title and file name. AIOStreams' answers
 *  differ between queries (other indexers, the library row present one time and missing the next: 1 of 3 identical
 *  requests, 2026-12-05), so a row once found keeps the file findable for a few hours. */
const PLAYED_MS=6*3600_000,MAX_PLAYED=2000;
const playedRows=new Map<string,{file:VideoFile;library:boolean;expires:number}>();
const playedKey=(manifest:string,type:string,id:string,filename:string)=>hash(JSON.stringify(['aio-played-v1',manifest,type,id,basename(filename).replace(VIDEO_EXTENSION,'').replace(/[\s._]+/g,' ').trim()]));
function rememberPlayed(key:string,file:VideoFile,library:boolean):void{
 const old=playedRows.get(key);
 // A library row is the file actually played; a plain same-name row never replaces it.
 if(old&&old.library&&!library&&old.expires>Date.now())return;
 playedRows.delete(key);playedRows.set(key,{file,library,expires:Date.now()+PLAYED_MS});
 while(playedRows.size>MAX_PLAYED)playedRows.delete(playedRows.keys().next().value!);
}
function recalledPlayed(key:string):{file:VideoFile;library:boolean}|undefined{
 const row=playedRows.get(key);if(!row)return;
 if(row.expires<=Date.now()){playedRows.delete(key);return;}
 return row;
}
export function clearPlayedRows():void{playedRows.clear();}
/** Some HTTP addons put the exact basename in display metadata instead of behaviorHints. */
function streamFilename(stream:any):string {
 try{const path=decodeURIComponent(new URL(stream.url).pathname.split('/').at(-1)||'');if(/\.(mkv|mp4|m4v|webm)$/i.test(path))return path;}catch{}
 const names=String(stream.description||stream.title||'').split(/\r?\n/).map(line=>line.trim().replace(/^(?:\[[^\]\r\n]{0,100}\]\s*)+/,'').replace(/^[📁📄🎬]\s*/u,''))
  .filter(line=>/^[^<>\r\n]{1,300}\.(mkv|mp4|m4v|webm)$/i.test(line)&&!line.includes('://'));
 return new Set(names).size===1?names[0]!:'';
}

/** Recognize a whole-GiB display estimate; exact basenames are required by callers. */
export function matchesVideoSize(actual:number,reported:number):boolean {
  if(actual===reported)return true;
  const gib=1024**3;
  return Number.isSafeInteger(actual)&&actual>0&&Number.isSafeInteger(reported)&&reported>=gib&&reported%gib===0&&Math.round(actual/gib)*gib===reported;
}

export function matchesFile(file:{name:string;size:number;hash?:string},hint:RequestExtras):boolean {
  if(hint.videoHash&&file.hash?.toLowerCase()===hint.videoHash.toLowerCase())return true;
  if(!file.size&&hint.filename&&sameName(file.name,hint.filename))return true;
  if(hint.videoSize&&file.size===hint.videoSize)return !!hint.videoHash||!hint.filename||sameName(file.name,hint.filename);
  return !!hint.filename&&sameName(file.name,hint.filename)&&(!hint.videoSize||matchesVideoSize(file.size,hint.videoSize));
}
/** A video name, or an extensionless release name that is exactly the file the player reports. */
function videoName(name:string,hint?:RequestExtras):boolean{return VIDEO_EXTENSION.test(name)||!!hint?.filename&&sameName(name,hint.filename);}
function usable(file:{name:string;size:number},hint?:RequestExtras):boolean{return videoName(file.name,hint)&&file.size>128*1024&&!/\bsample\b/i.test(file.name);}

/** The saved list plus what TorBox lists as newest. When a kind's newest rows are all unknown, more was added than one
 *  top-up shows (a season added episode by episode), so the whole list is read again. */
async function topUp(identity:string,key:string,fetcher:typeof fetch,cached:SavedList):Promise<any[]>{
  const newest=await Promise.all(newestByKind(key,fetcher));
  const known=new Set(cached.files.map(f=>f.kind+':'+f.containerId+':'+f.fileId));
  const added=newest.flatMap(rows=>rows.files).filter(f=>!known.has(f.kind+':'+f.containerId+':'+f.fileId));
  const files=added.length?[...added,...cached.files]:cached.files;
  const missed=newest.some(rows=>rows.ids.length>=TORBOX_PEEK_ROWS&&!rows.ids.some(id=>cached.ids.get(rows.kind)?.has(id)));
  if(missed){filesCache.delete(identity);return accountFiles(key,fetcher,true).catch(()=>files);}
  for(const rows of newest)if(rows.ids.length)cached.ids.set(rows.kind,new Set(rows.ids));
  // Only while it is still the saved list: a newer one, or one dropped meanwhile, is not replaced.
  if(filesCache.get(identity)===cached)filesCache.set(identity,{...cached,files,checked:Date.now()});
  return files;
}
async function accountFiles(key:string,fetcher:typeof fetch,fresh=false,onDiagnostic?:VideoSourceOptions['onDiagnostic'],enough?:(files:any[])=>boolean):Promise<any[]> {
  const identity=hash(key),cached=filesCache.get(identity);
  if(cached&&cached.expires>Date.now()&&(!fresh||cached.files.length>=TORBOX_SLOW_LIST_FILES)){
    if(!fresh&&Date.now()-cached.checked<TORBOX_PEEK_AFTER_MS)return cached.files;
    let peek=peeks.get(identity);
    if(!peek){
      peek=topUp(identity,key,fetcher,cached).finally(()=>peeks.delete(identity));
      peeks.set(identity,peek);
    }
    return peek;
  }
  const refused=authFailures.get(identity);
  if(refused&&refused.until>Date.now()){if(refused.error&&typeof refused.error==='object')rememberedFailures.add(refused.error);throw refused.error;}
  if(refused)authFailures.delete(identity);
  const running=pending.get(identity);
  // A list begun by a caller that needs all of it (the TorBox guess) has no newest rows beside it yet.
  if(running){if(enough&&!newestPending.has(identity))askNewest(identity,key,fetcher,running);return fullOrNewest(identity,running,enough);}
  const task=(async()=>{
    const all:any[]=[],ids=new Map<string,Set<number>>();let answered=0,failed=0,authFailed=0,lastError:unknown;
    await Promise.all(['torrents','usenet','webdl'].map(async kind=>{
      try {
        // Pages of 200: a large account's 1,000-item page (season packs, anime batches) passed the 10 MB response cap
        // and the whole lookup failed. A page still too large is read as two halves, down to 25 rows.
        const readSpan=async(offset:number,count:number):Promise<any[]>=>{
          try{const data=await sourceJson(`https://api.torbox.app/v1/api/${kind}/mylist?limit=${count}&offset=${offset}${fresh?'&bypass_cache=true':''}`,{Authorization:'Bearer '+key},fetcher);answered++;return Array.isArray(data.data)?data.data:[];}
          catch(error){
            if(!(error instanceof Error&&error.message==='Remote response too large'&&count>TORBOX_MIN_PAGE))throw error;
            const half=count>>1,first=await readSpan(offset,half);
            return first.length<half?first:[...first,...await readSpan(offset+half,count-half)];
          }
        };
        // The first page alone (most accounts fit in it), then the rest three pages at a time: 621 torrents took
        // 3.85 s page after page (2026-12-08), most of the time a subtitle request has.
        const first=await readSpan(0,TORBOX_PAGE);
        ids.set(kind,new Set(first.map(item=>Number(item?.id))));
        for(const item of first)all.push(...torboxEntries(item,kind));
        for(let offset=TORBOX_PAGE,full=first.length===TORBOX_PAGE;full&&offset<TORBOX_LIST_CEILING;){
          const spans:Array<Promise<any[]>>=[];
          for(let i=0;i<TORBOX_PARALLEL_PAGES&&offset+i*TORBOX_PAGE<TORBOX_LIST_CEILING;i++)spans.push(readSpan(offset+i*TORBOX_PAGE,TORBOX_PAGE));
          for(const rows of await Promise.all(spans)){
            for(const item of rows)all.push(...torboxEntries(item,kind));
            if(rows.length<TORBOX_PAGE){full=false;break;}
          }
          offset+=spans.length*TORBOX_PAGE;
        }
      }catch(error){failed++;lastError=error;if(error instanceof TimingError&&(error.status===401||error.status===403))authFailed++;onDiagnostic?.({event:'video_timing_failure',stage:'discovery',source:'torbox',operation:'list_'+kind,...timingFailure(error)});}
    }));
    if(!answered){
      // A plan without API access does not change within minutes (two installs asked every 15 min all day, 2026-12-05).
      const plan=lastError instanceof TimingError&&/PLAN_RESTRICTED/i.test(lastError.detail??'');
      if(failed&&authFailed===failed){authFailures.set(identity,{until:Date.now()+(plan?PLAN_FAILURE_MS:AUTH_FAILURE_MS),error:lastError});while(authFailures.size>500)authFailures.delete(authFailures.keys().next().value!);}
      throw lastError;
    }
    // A partial outage is not an authoritative empty inventory. Do not let it
    // conceal files for two minutes on the next retry.
    if(!failed){accountSizes.delete(identity);accountSizes.set(identity,all.length);while(accountSizes.size>2000)accountSizes.delete(accountSizes.keys().next().value!);}
    const now=Date.now();
    if(!failed)saveList(identity,{files:all,ids,read:now,checked:now,expires:now+(all.length>=TORBOX_SLOW_LIST_FILES?TORBOX_LARGE_LIST_MS:all.length?TORBOX_LIST_MS:15000)});
    return all;
  })().finally(()=>{pending.delete(identity);newestPending.delete(identity);});pending.set(identity,task);
  if(enough)askNewest(identity,key,fetcher,task);
  return fullOrNewest(identity,task,enough);
}
/** One TorBox account file, as listed (no download link yet). */
export interface TorBoxEntry {containerId:number;fileId:number;kind:string;addedAt:number;container:string;name:string;size:number;hash?:string}
/** The account's video files (kept as in TORBOX_LIST_MS; `fresh` asks TorBox again, for a large account only its newest rows). */
export function torboxInventory(key:string,fetcher:typeof fetch=publicFetch as typeof fetch,fresh=false,onDiagnostic?:VideoSourceOptions['onDiagnostic']):Promise<TorBoxEntry[]>{return accountFiles(key,fetcher,fresh,onDiagnostic);}
/** A play link for one account file; nothing is added to the account. */
export async function torboxLink(key:string,file:TorBoxEntry,fetcher:typeof fetch=publicFetch as typeof fetch):Promise<VideoFile|null>{
  const param={torrents:'torrent_id',usenet:'usenet_id',webdl:'web_id'}[file.kind as 'torrents'];if(!param)return null;
  const q=new URLSearchParams({token:key,[param]:String(file.containerId),file_id:String(file.fileId)});
  const data=await sourceJson(`https://api.torbox.app/v1/api/${file.kind}/requestdl?${q}`,{},fetcher).catch(error=>{
    // The file may have been deleted since the list was read: an older list is read whole again on the next lookup.
    const identity=hash(key),saved=filesCache.get(identity);
    if(saved&&Date.now()-saved.read>TORBOX_LIST_MS&&!(error instanceof TimingError&&error.status===429))filesCache.delete(identity);
    throw error;
  });
  return typeof data.data==='string'&&isFetchableUrl(data.data)?{...file,url:data.data,source:'torbox'}:null;
}
// ---------- Premiumize ----------
// The link comes from Premiumize's own API for the install's key (cloud file, or an instant link for a cached
// torrent: /transfer/directdl stores nothing in the cloud). SubSyncer then reads parts of it from the server, so the
// account is seen from two addresses (the viewer's and the server's): setup says so.
const PREMIUMIZE_API='https://www.premiumize.me/api';
/** The last path part, as written (basename() lower-cases for comparing). */
const fileName=(s:string)=>s.replace(/\\/g,'/').split('/').at(-1)!.slice(0,500);
const premiumize=(path:string,key:string,fetcher:typeof fetch,body?:URLSearchParams)=>body
 ?fetcher(PREMIUMIZE_API+path,{method:'POST',headers:{Accept:'application/json','User-Agent':'SubSyncer/1.5.5',Authorization:'Bearer '+key,'Content-Type':'application/x-www-form-urlencoded'},body,signal:AbortSignal.timeout(12000)}).then(async r=>{
   if(!r.ok)throw new TimingError('Timing connection unavailable',r.status===429?'rate_limited':'http_error',r.status===429||r.status>=500,r.status,retryAfterMs(r.headers.get('retry-after')));
   let data:any;try{data=await r.json();}catch{throw new TimingError('Invalid timing connection response','invalid_response',false,r.status);}
   if(data?.status!=='success')throw new TimingError('Timing connection rejected','connection_rejected',false,r.status,undefined,undefined,errorDetail(typeof data?.message==='string'?data.message:'status='+String(data?.status)));
   return data;})
 :sourceJson(PREMIUMIZE_API+path,{Authorization:'Bearer '+key},fetcher).then(data=>{if(data?.status!=='success')throw new TimingError('Timing connection rejected','connection_rejected',false,200,undefined,undefined,errorDetail(typeof data?.message==='string'?data.message:'status='+String(data?.status)));return data;});
const pmCloud=new Map<string,{expires:number;files:Array<{id:string;name:string;size:number}>}>();
/** The cloud's video files (two minutes; `fresh` asks again). */
async function premiumizeCloud(key:string,fetcher:typeof fetch,fresh=false):Promise<Array<{id:string;name:string;size:number}>>{
 const identity=hash('pm:'+key),cached=pmCloud.get(identity);
 if(!fresh&&cached&&cached.expires>Date.now())return cached.files;
 const data=await premiumize('/item/listall',key,fetcher);
 const files=(Array.isArray(data.files)?data.files:[]).map((f:any)=>({id:String(f.id??''),name:fileName(String(f.name||f.path||'')),size:Number(f.size)}))
  .filter((f:any)=>/^[\w-]{1,64}$/.test(f.id)&&Number.isSafeInteger(f.size)&&usable(f));
 pmCloud.set(identity,{files,expires:Date.now()+(files.length?120000:15000)});while(pmCloud.size>50)pmCloud.delete(pmCloud.keys().next().value!);
 return files;
}
/** A cloud file matching the playing video, with its download link. */
export async function premiumizeCloudFile(key:string,hint:RequestExtras,fetcher:typeof fetch=publicFetch as typeof fetch,fresh=false):Promise<VideoFile|null>{
 const file=(await premiumizeCloud(key,fetcher,fresh)).find(f=>matchesFile(f,hint));if(!file)return null;
 const details=await premiumize('/item/details?id='+encodeURIComponent(file.id),key,fetcher);
 return typeof details.link==='string'&&isFetchableUrl(details.link)?{url:details.link,name:file.name,size:file.size,source:'premiumize'}:null;
}
/** Instant links for a cached torrent (nothing is added to the cloud), narrowed to the playing video. */
export async function premiumizeTorrentFile(key:string,infoHash:string,hint:RequestExtras,fetcher:typeof fetch=publicFetch as typeof fetch):Promise<VideoFile|null>{
 if(!/^[a-f0-9]{40}$/i.test(infoHash))return null;
 const data=await premiumize('/transfer/directdl',key,fetcher,new URLSearchParams({src:'magnet:?xt=urn:btih:'+infoHash.toLowerCase()}));
 for(const entry of Array.isArray(data.content)?data.content:[]){
  const file={url:String(entry?.link??''),name:fileName(String(entry?.path??'')),size:Number(entry?.size),source:'premiumize' as const};
  if(isFetchableUrl(file.url)&&Number.isSafeInteger(file.size)&&usable(file,hint)&&matchesFile(file,hint))return file;
 }
 return null;
}
// ---------- Real-Debrid and AllDebrid (home servers only) ----------
// Read only when the admin marked this server as a home server (homeServer()): it is on the viewer's own internet
// connection, so the account is still seen from one IP address. The file is the one the viewer's debrid addon just
// opened: Real-Debrid lists it under downloads, AllDebrid as a ready magnet. Nothing is added to either account.
const RD_API='https://api.real-debrid.com/rest/1.0',AD_API='https://api.alldebrid.com',AD_AGENT='SubSyncer';
const debridLists=new Map<string,{expires:number;files:Array<{name:string;size:number;ref:string}>}>();
const remembered=(identity:string,files:Array<{name:string;size:number;ref:string}>)=>{debridLists.set(identity,{files,expires:Date.now()+(files.length?120000:15000)});while(debridLists.size>100)debridLists.delete(debridLists.keys().next().value!);return files;};
/** Real-Debrid downloads (links its addons unrestricted for this account), newest first. */
async function realDebridDownloads(key:string,fetcher:typeof fetch,fresh=false){
 const identity=hash('rd:'+key),cached=debridLists.get(identity);if(!fresh&&cached&&cached.expires>Date.now())return cached.files;
 const data=await sourceJson(RD_API+'/downloads?limit=100',{Authorization:'Bearer '+key},fetcher);
 return remembered(identity,(Array.isArray(data)?data:[]).map((d:any)=>({name:fileName(String(d?.filename??'')),size:Number(d?.filesize),ref:String(d?.download??'')}))
  .filter(f=>Number.isSafeInteger(f.size)&&usable(f)&&isFetchableUrl(f.ref)));
}
export async function realDebridFile(key:string,hint:RequestExtras,fetcher:typeof fetch=publicFetch as typeof fetch,fresh=false):Promise<VideoFile|null>{
 const file=(await realDebridDownloads(key,fetcher,fresh)).find(f=>matchesFile(f,hint));
 return file?{url:file.ref,name:file.name,size:file.size,source:'realdebrid'}:null;
}
const allDebrid=async(path:string,key:string,fetcher:typeof fetch,params:Record<string,string|string[]>={})=>{
 const q=new URLSearchParams({agent:AD_AGENT});for(const [k,v]of Object.entries(params))for(const one of Array.isArray(v)?v:[v])q.append(k,one);
 const data=await sourceJson(AD_API+path+'?'+q,{Authorization:'Bearer '+key},fetcher);
 if(data?.status!=='success')throw new TimingError('Timing connection rejected','connection_rejected',false,200,undefined,undefined,errorDetail(String(data?.error?.code??data?.status??'status')));
 return data.data??{};
};
/** Files of AllDebrid's file tree ({n,s,l,e}) or of an older flat list ({filename,size,link}). */
function allDebridFiles(node:any,out:Array<{name:string;size:number;ref:string}>=[],depth=0):Array<{name:string;size:number;ref:string}>{
 if(depth>8||out.length>2000)return out;
 for(const f of Array.isArray(node)?node:[]){
  if(Array.isArray(f?.e)){allDebridFiles(f.e,out,depth+1);continue;}
  const file={name:fileName(String(f?.n??f?.filename??'')),size:Number(f?.s??f?.size),ref:String(f?.l??f?.link??'')};
  if(Number.isSafeInteger(file.size)&&usable(file)&&/^https:\/\//.test(file.ref))out.push(file);
 }
 return out;
}
async function allDebridMagnetFiles(key:string,fetcher:typeof fetch,fresh=false){
 const identity=hash('ad:'+key),cached=debridLists.get(identity);if(!fresh&&cached&&cached.expires>Date.now())return cached.files;
 const status=await allDebrid('/v4.1/magnet/status',key,fetcher,{status:'ready'});
 const magnets=(Array.isArray(status.magnets)?status.magnets:Object.values(status.magnets??{})).slice(0,30);
 let files=magnets.flatMap((m:any)=>allDebridFiles(m?.files??m?.links));
 if(!files.length&&magnets.length){
  const ids=magnets.map((m:any)=>String(m?.id??'')).filter((id:string)=>/^\d{1,20}$/.test(id));
  if(ids.length){const listed=await allDebrid('/v4/magnet/files',key,fetcher,{'id[]':ids});files=(Array.isArray(listed.magnets)?listed.magnets:[]).flatMap((m:any)=>allDebridFiles(m?.files));}
 }
 return remembered(identity,files);
}
export async function allDebridFile(key:string,hint:RequestExtras,fetcher:typeof fetch=publicFetch as typeof fetch,fresh=false):Promise<VideoFile|null>{
 const file=(await allDebridMagnetFiles(key,fetcher,fresh)).find(f=>matchesFile(f,hint));if(!file)return null;
 const unlocked=await allDebrid('/v4/link/unlock',key,fetcher,{link:file.ref});
 return typeof unlocked.link==='string'&&isFetchableUrl(unlocked.link)&&!unlocked.delayed?{url:unlocked.link,name:file.name,size:file.size,source:'alldebrid'}:null;
}
/** An account list is only read while it is fresh: drop it then, not when 50 or 100 other accounts have pushed it out
 *  (a large account's list is some 15,000 files). Returns how many lists are still held. */
export function dropExpiredLists(now=Date.now()):number{
  let held=0;
  for(const lists of [filesCache,pmCloud,debridLists] as Array<Map<string,{expires:number}>>){
    for(const [identity,entry]of lists)if(entry.expires<=now)lists.delete(identity);
    held+=lists.size;
  }
  return held;
}
setInterval(()=>dropExpiredLists(),60000).unref();
/** Video links SubSyncer may follow: TorBox itself, or the stream addon's own address redirecting there. */
function torBoxRoute(url:string,config:Config):boolean {
  // A StremThru Torz row for a TorBox file redirects there (2 of 5 titles on a StremThru-backed AIOStreams, 2026-12-08).
  try{const u=new URL(url);return isTorBoxVideo(u)||isStremThruTorBoxLink(u)||(config.streamAddons??[]).some(manifest=>new URL(manifest).origin===u.origin);}catch{return false;}
}
/** Whether a stream addon is AIOStreams, by its manifest id (cached a day; a failed check is retried after ten minutes). */
const aioManifests=new Map<string,{aio:boolean;expires:number}>();
export async function isAioStreamsAddon(manifest:string,fetcher:typeof fetch=publicFetch as typeof fetch):Promise<boolean>{
  const hit=aioManifests.get(manifest);if(hit&&hit.expires>Date.now())return hit.aio;
  let aio=false,ttl=86_400_000;
  try{const data=await sourceJson(manifest,{},fetcher);aio=typeof data?.id==='string'&&/^com\.aiostreams(?:\.|$)/i.test(data.id);}catch{ttl=600_000;}
  aioManifests.delete(manifest);aioManifests.set(manifest,{aio,expires:Date.now()+ttl});
  while(aioManifests.size>2000)aioManifests.delete(aioManifests.keys().next().value!);
  return aio;
}
/** Public AIOStreams instances that anyone can install (IbbyLabs uptime list, uptime.ibbylabs.dev/aiostreams, 2026-12-14).
 *  Their built-in Usenet and their own proxy are shared by thousands of viewers: SubSyncer never reads video through them,
 *  only through an AIOStreams someone runs for themselves. AIOSTREAMS_PUBLIC_HOSTS adds more (comma separated hosts). */
export const PUBLIC_AIOSTREAMS_HOSTS:ReadonlySet<string>=new Set([
  'aiostreams.viren070.me','aiostreams.elfhosted.com',
  'aiostreamsfortheweebs.midnightignite.me','aiostreamsfortheweebsstable.midnightignite.me',
  'aiostreams.stremio.ru','aiostreams-nightly.stremio.ru',
  'aiostreams.fortheweak.cloud','aiostreams-nightly.fortheweak.cloud',
  'aio.atbphosting.com','aiostreams.12312023.xyz',
  'aiostreams.forthewizards.uk','aiostreams-stable.forthewizards.uk',
]);
let extraPublic:{raw:string;hosts:Set<string>}|undefined;
/** True for an AIOStreams link (manifest, playback or proxy) on a public instance. */
export function publicAioInstance(url:string):boolean{
  let host:string;try{host=new URL(url).hostname.toLowerCase().replace(/\.$/,'');}catch{return false;}
  if(PUBLIC_AIOSTREAMS_HOSTS.has(host))return true;
  const raw=process.env.AIOSTREAMS_PUBLIC_HOSTS??'';
  if(extraPublic?.raw!==raw)extraPublic={raw,hosts:new Set(raw.split(',').map(h=>h.trim().toLowerCase().replace(/^https?:\/\//,'').replace(/[/:].*$/,'')).filter(Boolean))};
  return extraPublic.hosts.has(host);
}
/** A link on which an AIOStreams instance itself serves the bytes (its proxy, its Usenet or engine stream). */
function publicAioByteLink(url:string):boolean{
  try{return /^\/api\/v1\/(?:proxy|usenet\/stream|engine\/stream)\//.test(new URL(url).pathname);}catch{return false;}
}
/** AIOStreams adds its own stream data (`streamData`) only for callers whose User-Agent starts with "AIO". */
export const AIO_USER_AGENT='AIO-compatible SubSyncer';
/** A row of AIOStreams' own built-in Usenet (not a debrid service), as AIOStreams labels it. */
export function isAioBuiltinUsenet(stream:any):boolean{return stream?.streamData?.type==='usenet'&&stream?.streamData?.service?.id==='aiostreams';}
/** A cached AIOStreams row of any debrid or Usenet service (not its built-in Usenet, handled on its own), as AIOStreams
 *  labels it. Opened only through the install's AIOStreams proxy: debrid services allow one IP address per account, and
 *  the proxy keeps it to AIOStreams' address. Uncached rows are never opened (that would start a download). */
export function isAioSelfHostRow(stream:any):boolean{
  const data=stream?.streamData,service=data?.service;
  if(!['debrid','usenet'].includes(data?.type)||typeof service?.id!=='string'||!service.id||service.cached===false)return false;
  return !(data.type==='usenet'&&service.id==='aiostreams');
}
/** A link on the addon's own origin that leads to the Usenet stream: the playback link (redirects there) or the stream itself. */
export function aioUsenetLink(url:string,origin:string):boolean{
  let u:URL;try{u=new URL(url);}catch{return false;}
  return u.origin===origin&&!u.username&&!u.password&&(isAioUsenetStream(u)||/^\/api\/v1\/debrid\/playback\/[^?#]{8,2000}$/.test(u.pathname)&&!u.search);
}
/** An AIOStreams reached at another address than its own BASE_URL writes that BASE_URL into its Usenet links: the same path
 *  on the addon's own address (which the install named) is the same server. The other address itself is never contacted,
 *  and a public instance's link is left alone. Undefined when the link is no AIOStreams Usenet link. */
export function ownAioUsenetLink(url:unknown,origin:string):string|undefined{
  if(typeof url!=='string')return undefined;
  if(aioUsenetLink(url,origin))return url;
  let u:URL;try{u=new URL(url);}catch{return undefined;}
  if(!/^https?:$/.test(u.protocol)||u.username||u.password||u.hash||publicAioInstance(url))return undefined;
  const own=origin+u.pathname+u.search;return aioUsenetLink(own,origin)?own:undefined;
}
/** For the log only: why a same-name built-in Usenet row's link is not opened ('' when it is fine); no link is logged. */
export function aioLinkProblem(url:unknown,origin:string):string{
  if(typeof url!=='string')return ':nourl';
  let u:URL;try{u=new URL(url);}catch{return ':badurl';}
  if(aioUsenetLink(url,origin))return '';
  if(u.origin!==origin)return u.hostname===new URL(origin).hostname?':scheme':':origin';
  if(u.username||u.password)return ':auth';
  if(u.search)return ':query';
  return ':path';
}
/** A link to the install's own AIOStreams proxy: AIOStreams fetches the file, so the service sees one address only. */
export function aioProxyLink(url:string,origin:string):boolean{
  try{const u=new URL(url);return u.origin===origin&&isAioProxyStream(u);}catch{return false;}
}
/** A row AIOStreams marks as proxied whose link is on a MediaFlow or StremThru proxy (AIOStreams' proxy setting): which one. */
export function externalProxyLink(stream:any):'mediaflow'|'stremthru'|undefined{
  if(stream?.streamData?.proxied!==true||typeof stream.url!=='string')return undefined;
  try{const u=new URL(stream.url);if(!isExternalProxyStream(u)||isAioProxyStream(u))return undefined;return /\/v0\/proxy\//.test(u.pathname)?'stremthru':'mediaflow';}catch{return undefined;}
}
/** A stream picked from the SubSyncer list on the install's own AIOStreams. The player has already opened this exact link,
 *  so reading it starts nothing new; AIOStreams' answers change between queries (other NZBs, new links), so the link is
 *  not looked up again. Bytes are read only where it leads to AIOStreams' Usenet stream (or TorBox), see range.ts. */
async function aioUsenetRoute(url:string,config:Config,fetcher:typeof fetch):Promise<boolean>{
  for(const manifest of config.streamAddons??[]){
    let origin:string;try{origin=new URL(manifest).origin;}catch{continue;}
    if(publicAioInstance(manifest))continue;
    if(aioUsenetLink(url,origin)&&await isAioStreamsAddon(manifest,fetcher))return true;
  }
  return false;
}
export async function findVideoFiles(config:Config,hint:RequestExtras,type:string,id:string,options:VideoSourceOptions={}):Promise<VideoFile[]> {
  const upstream=options.fetch??publicFetch as typeof fetch;
  const playable=config.playbackVideo&&isPublicVideoUrl(config.playbackVideo.url)?config.playbackVideo:undefined;
  // Usenet via AIOStreams is read as an untrusted source: its timing serves this install only, never the shared library.
  // Checked first: an AIOStreams link is also on a stream addon's origin, which otherwise may only redirect to TorBox.
  const played=playable&&await aioUsenetRoute(playable.url,config,upstream)?{...playable,source:'aiostreams-usenet' as const}
    :playable&&torBoxRoute(playable.url,config)?{...playable,source:'stream-addon' as const}:undefined;
  const signal=options.discoveryDeadlineAt===undefined?undefined:AbortSignal.timeout(Math.max(1,Math.ceil(options.discoveryDeadlineAt-Date.now())));
  const fetcher:typeof fetch=signal?((url,init)=>upstream(url,{...init,signal:init?.signal?AbortSignal.any([signal,init.signal]):signal})):upstream;
  const found:VideoFile[]=[];
  let lastFailure:TimingFailure|undefined;
  const report=(event:TimingDiagnostic)=>{
    if(event.code&&(lastFailure?.status!==429||event.status===429))lastFailure={code:event.code,retryable:event.retryable??false,status:event.status,retryAfterMs:Math.max(event.retryAfterMs??0,event.status===429&&lastFailure?.status===429?lastFailure.retryAfterMs??0:0)||undefined};
    options.onDiagnostic?.(event);
  };
  const accountLookup=async(fresh:boolean)=>{
    if(!config.torboxApiKey)return;
    try{
    const inventory=await accountFiles(config.torboxApiKey,fetcher,fresh,report,files=>files.some(f=>matchesFile(f,hint)));
    const candidates=inventory.filter(f=>matchesFile(f,hint));
    options.onDiagnostic?.({event:'video_timing_discovery',stage:'discovery',source:'torbox',operation:'account_lookup',attempt:fresh?2:1,received:inventory.length,candidates:candidates.length});
    if(!candidates.length){
      const logKey=hash('empty:'+config.torboxApiKey+':'+(hint.videoHash??'')+':'+(hint.filename??'')+':'+(hint.videoSize??''));
      if((emptyLookupsLogged.get(logKey)??0)<=Date.now()){
        emptyLookupsLogged.set(logKey,Date.now()+600000);while(emptyLookupsLogged.size>2000)emptyLookupsLogged.delete(emptyLookupsLogged.keys().next().value!);
        options.onDiagnostic?.({event:'video_timing_failure',stage:'discovery',source:'torbox',operation:'account_lookup',code:'no_candidates',retryable:true,candidates:0});
      }
    }
    candidates.sort((a,b)=>Number(b.hash===hint.videoHash)-Number(a.hash===hint.videoHash));
    for(const file of candidates.slice(0,2))try{
      const link=await torboxLink(config.torboxApiKey,file,fetcher);
      if(link)found.push(link);
    }catch(error){report({event:'video_timing_failure',stage:'discovery',source:'torbox',operation:'download_link',...timingFailure(error)});}
  }catch(error){
    const failure={event:'video_timing_failure' as const,stage:'discovery' as const,source:'torbox' as const,operation:'account_lookup',...timingFailure(error)};
    if(error&&typeof error==='object'&&rememberedFailures.has(error)){if(!lastFailure)lastFailure={code:failure.code,retryable:failure.retryable,status:failure.status,retryAfterMs:failure.retryAfterMs};}
    else report(failure);
  }
  };
  // AIOStreams is asked at the same time as TorBox, not after it: a Usenet play is never in the TorBox account, and the
  // subtitle list has only a few seconds. A failed early answer is asked again in the loop below.
  const streamUrl=(manifest:string)=>`${manifest.replace(/\/manifest\.json$/,'').replace(/\/+$/,'')}/stream/${type}/${encodeURIComponent(id)}.json`;
  const early=new Map<string,Promise<any>>();
  // Also in a TorBox-only round (skipStreamLookup): AIOStreams' answer is already on its way, so it is used then too.
  if(hint.filename&&!played)for(const manifest of config.streamAddons??[]){
    const answer=isAioStreamsAddon(manifest,fetcher).then(aio=>aio?sourceJson(streamUrl(manifest),{'User-Agent':AIO_USER_AGENT},fetcher):undefined);
    answer.catch(()=>{});early.set(manifest,answer);
  }
  await accountLookup(options.freshAccount??false);
  if(found.length)return found;
  if(config.premiumizeApiKey&&(hint.filename||hint.videoSize))try{
   const file=await premiumizeCloudFile(config.premiumizeApiKey,hint,fetcher,options.freshAccount??false);
   options.onDiagnostic?.({event:'video_timing_discovery',stage:'discovery',source:'premiumize',operation:'cloud_lookup',candidates:file?1:0});
   if(file)return [file];
  }catch(error){report({event:'video_timing_failure',stage:'discovery',source:'premiumize',operation:'cloud_lookup',...timingFailure(error)});}
  // Home servers only: the viewer's own Real-Debrid / AllDebrid file, read from the viewer's own IP address.
  if(homeServer()&&(hint.filename||hint.videoSize))for(const [source,key,lookup] of [['realdebrid',config.realdebridApiKey,realDebridFile],['alldebrid',config.alldebridApiKey,allDebridFile]] as const){
   if(!key)continue;
   try{const file=await lookup(key,hint,fetcher,options.freshAccount??false);
    options.onDiagnostic?.({event:'video_timing_discovery',stage:'discovery',source,operation:'account_lookup',candidates:file?1:0});
    if(file)return [file];
   }catch(error){report({event:'video_timing_failure',stage:'discovery',source,operation:'account_lookup',...timingFailure(error)});}
  }
  // The server owner's own AIOStreams library over WebDAV (webdav.ts): its built-in Usenet files, found by the played name.
  if(hint.filename&&webdavConfig())try{
   const file=await findWebdavFile(hint,{...(options.webdavFetch?{fetch:options.webdavFetch}:{}),...(signal?{signal}:{})});
   options.onDiagnostic?.({event:'video_timing_discovery',stage:'discovery',source:'aiostreams-webdav',operation:'library_lookup',candidates:file?1:0});
   if(file)return [file];
  }catch(error){report({event:'video_timing_failure',stage:'discovery',source:'aiostreams-webdav',operation:'library_lookup',...timingFailure(error)});}
  // The stream picked through SubSyncer is the fallback: an account match stays trusted and shareable.
  if(played)return [played];
  // Stream addons rediscover the file from its movie/episode identity. No torrent is added.
  // A skipped stream lookup still runs when TorBox itself failed: the addon is then the only way to the file.
  const aioOnly=!!options.skipStreamLookup&&!lastFailure;
  for(const manifest of aioOnly?[...early.keys()]:config.streamAddons??[])try {
    const aio=await isAioStreamsAddon(manifest,fetcher),origin=new URL(manifest).origin,publicAio=aio&&publicAioInstance(manifest);
    const ask=()=>sourceJson(streamUrl(manifest),aio?{'User-Agent':AIO_USER_AGENT}:{},fetcher);
    const first=aio?await early.get(manifest)?.catch(()=>undefined):undefined;
    if(aioOnly&&!first)continue;
    for(let attempt=1,data=first??await ask();;attempt++){
    const before=found.length;
    let identityRejected=0,unsupportedRejected=0,invalidRejected=0,premiumizeAsked=0,usenetAmbiguous=0,aioUsenetRows=0;const sameRows:string[]=[];
    // AIOStreams' own Usenet rows for the file the app named: used only when exactly one fits, since opening another
    // row's link could make AIOStreams grab a different NZB from the indexer.
    const usenet:VideoFile[]=[],inLibrary:VideoFile[]=[],bySize:VideoFile[]=[],debrid:VideoFile[]=[];let debridRows=0;
    for(const stream of Array.isArray(data.streams)?data.streams:[]){
      if(aio&&isAioBuiltinUsenet(stream)){
        aioUsenetRows++;
        // For the log: how each same-name row compares with the request (size ratio, library mark); no names or links.
        {const h=stream.behaviorHints??{},n=String(h.filename||streamFilename(stream)),z=Number(h.videoSize)||0;
         if(hint.filename&&sameName(n,hint.filename)&&sameRows.length<8)sameRows.push((stream.streamData?.library===true?'L':'')+(z&&hint.videoSize?Math.round(z/hint.videoSize*1000)/1000:'?')+(publicAio?':public':aioLinkProblem(stream.url,origin)));}
        // A public instance's Usenet is everyone's: never opened for timing.
        const ownUrl=publicAio?undefined:ownAioUsenetLink(stream.url,origin);
        if(!ownUrl||!hint.filename){unsupportedRejected++;continue;}
        const h=stream.behaviorHints??{},fileSize=aioFileSize(stream),file:VideoFile={url:ownUrl,name:String(h.filename||streamFilename(stream)),size:Number(h.videoSize)||0,source:'aiostreams-usenet',...(fileSize?{fileSize}:{})};
        if(!(Number.isSafeInteger(file.size)&&file.size>=0&&videoName(file.name,hint)&&(file.size===0||usable(file,hint)))){invalidRejected++;continue;}
        // A library row of the same name is the file just played: AIOStreams' row size can differ from what the player saw.
        const library=stream.streamData?.library===true&&sameName(file.name,hint.filename!);
        if(!library&&!matchesFile(file,hint)){
          // The request names the played row's NZB size; AIOStreams' later answers can list other posts of the same release
          // (other indexers, other NZB sizes). Same name and a near NZB size: kept only if its served file fits (service.ts).
          const ratio=hint.videoSize&&file.size?hint.videoSize/file.size:0;
          if(sameName(file.name,hint.filename!)&&ratio>=.8&&ratio<=1.25)bySize.push({...file,confirmSize:hint.videoSize!});
          identityRejected++;continue;
        }
        if(!library)usenet.push(file);else inLibrary.push(file);continue;
      }
      // A cached row of any debrid or Usenet service for exactly the file the app named (name and size), opened only when
      // its link is the install's own AIOStreams proxy: AIOStreams downloads the file for the player and for this read
      // alike, so the service sees one IP address, AIOStreams'. A plain playback link is never opened: this server would be
      // a second address on the account. Services read with the install's own key (TorBox, Premiumize) keep their own path.
      // The same holds for MediaFlow Proxy or StremThru set as the AIOStreams proxy: AIOStreams makes the debrid link for the
      // proxy's address, and the proxy downloads the file (read with no redirect off the proxy, see range.ts).
      const ownKey=(stream?.streamData?.service?.id==='torbox'&&!!config.torboxApiKey)||(stream?.streamData?.service?.id==='premiumize'&&!!config.premiumizeApiKey);
      const external=aio&&!ownKey?externalProxyLink(stream):undefined;
      // A public instance's own proxy is shared by all its viewers: not used. A MediaFlow/StremThru proxy of the viewer's own
      // (set in that AIOStreams) carries the bytes itself, so such rows stay readable.
      const proxied=aio&&typeof stream?.url==='string'&&!ownKey&&(!publicAio&&aioProxyLink(stream.url,origin)||!!external);
      if(proxied&&isAioSelfHostRow(stream)&&selfHostServiceAllowed(stream.streamData.service.id)){
        debridRows++;
        const h=stream.behaviorHints??{},nzb=stream.streamData?.type==='usenet';
        const file:VideoFile={url:stream.url,name:String(h.filename||stream.streamData?.filename||streamFilename(stream)),size:Number(h.videoSize)||aioFileSize(stream)||0,source:'aiostreams-debrid',...(nzb?{nzb:true}:{}),...(external?{proxy:external}:{})};
        if(!(Number.isSafeInteger(file.size)&&file.size>0&&usable(file,hint))){invalidRejected++;continue;}
        if(!hint.filename||!hint.videoSize||!matchesFile(file,hint)){identityRejected++;continue;}
        debrid.push(file);continue;
      }
      // Other Usenet rows (nzbDAV, AltMount, Easynews, …) are never opened: their playback could reach a provider directly.
      if(aio&&stream?.streamData?.type==='usenet'){unsupportedRejected++;continue;}
      // Premiumize: the row's own torrent, opened through the install's Premiumize key (never through the addon's link).
      const infoHash=typeof stream.infoHash==='string'?stream.infoHash:typeof stream.behaviorHints?.infoHash==='string'?stream.behaviorHints.infoHash:'';
      if(config.premiumizeApiKey&&infoHash&&premiumizeAsked<2){
        const h=stream.behaviorHints??{},row={name:String(h.filename||streamFilename(stream)),size:Number(h.videoSize)||0};
        if(row.name&&matchesFile(row,hint)){premiumizeAsked++;try{const file=await premiumizeTorrentFile(config.premiumizeApiKey,infoHash,hint,fetcher);if(file){found.push(file);continue;}}
          catch(error){report({event:'video_timing_failure',stage:'discovery',source:'premiumize',operation:'directdl',...timingFailure(error)});}}
      }
      if(/\b(?:real[- ]?debrid|all[- ]?debrid|premiumize|debrid[- ]?link)\b|\[(?:RD|AD|PM|DL)\]|\b(?:RD|AD|PM|DL)[+⚡]/i.test(String(stream.name||'')+' '+String(stream.description||'')+' '+String(stream.title||''))){unsupportedRejected++;continue;}
      // A public instance's own proxy (or Usenet stream) link is never a candidate, whatever the row says it is.
      if(publicAio&&typeof stream.url==='string'&&publicAioByteLink(stream.url)){unsupportedRejected++;continue;}
      if(typeof stream.url==='string'&&!torBoxRoute(stream.url,config)){unsupportedRejected++;continue;}
      const hints=stream.behaviorHints??{},file={url:stream.url,name:String(hints.filename||streamFilename(stream)),size:Number(hints.videoSize)||0,hash:typeof hints.videoHash==='string'?hints.videoHash:undefined,source:'stream-addon' as const};
      if(!(typeof file.url==='string'&&isPublicVideoUrl(file.url)&&Number.isSafeInteger(file.size)&&file.size>=0&&videoName(file.name,hint)&&(file.size===0||usable(file,hint)))){invalidRejected++;continue;}
      if(!matchesFile(file,hint)){identityRejected++;continue;}
      found.push(file);
    }
    // A file just played is in the AIOStreams library: that row is the one, even when other NZBs share its name.
    // This answer may lack it (AIOStreams answers differ between queries): the row matched earlier for this file stands in,
    // and a remembered library row is preferred over a plain same-name row, which may be another post of the release.
    const playedAt=aio&&hint.filename?playedKey(manifest,type,id,hint.filename):undefined,recalled=playedAt?recalledPlayed(playedAt):undefined;
    const fresh=inLibrary.length===1?inLibrary[0]:!inLibrary.length&&usenet.length===1?usenet[0]:undefined;
    const pick=inLibrary.length===1?inLibrary[0]:recalled?.library?recalled.file:fresh??(!usenet.length&&!inLibrary.length?recalled?.file:undefined);
    if(playedAt&&fresh)rememberPlayed(playedAt,fresh,inLibrary.length===1);
    if(pick&&pick!==fresh)options.onDiagnostic?.({event:'video_timing_discovery',stage:'discovery',source:'aiostreams-usenet',operation:recalled?.library?'remembered_library_row':'remembered_row',candidates:1});
    if(pick)found.push(pick);else usenetAmbiguous=usenet.length+inLibrary.length;
    // Same name and size from several torrents is one file: open one row only (each playback link adds its torrent).
    if(debrid.length&&!pick)found.push(debrid[0]!);
    // AIOStreams answers differently between queries (other NZBs, the library row added after the play started): ask once more.
    // Also in a TorBox-only round: the played NZB shows up as a library row (with the real file size) only once AIOStreams
    // has resolved it, a few seconds after play (2026-12-02: absent at 1.3 s, present at 5.4 s).
    const retry=aio&&!!hint.filename&&!pick&&!debrid.length&&attempt===1&&!signal?.aborted;
    options.onDiagnostic?.({event:'video_timing_discovery',stage:'discovery',source:'stream-addon',operation:'streams',received:Array.isArray(data.streams)?data.streams.length:0,candidates:found.length-before,identityRejected,unsupportedRejected,invalidRejected,...(usenetAmbiguous?{usenetAmbiguous}:{}),...(debridRows?{debridRows,debridMatches:debrid.length}:{})});
    if(aio&&hint.filename)console.log(JSON.stringify({event:'aiostreams_usenet_rows',mediaId:id,attempt,rows:aioUsenetRows,sameName:sameRows}));
    if(retry&&found.length===before){await new Promise(r=>setTimeout(r,options.aioRetryMs??1000));data=await ask();continue;}
    // Still nothing: the two same-name rows (posts of one release) nearest the played NZB size, each kept only if its file fits.
    if(!pick&&!usenet.length&&!inLibrary.length&&bySize.length&&found.length===before){
      bySize.sort((a,b)=>Math.abs(a.size-hint.videoSize!)-Math.abs(b.size-hint.videoSize!));
      found.push(...bySize.slice(0,2));
      options.onDiagnostic?.({event:'video_timing_discovery',stage:'discovery',source:'aiostreams-usenet',operation:'streams',candidates:Math.min(2,bySize.length),bySize:bySize.length});
    }
    if(found.length===before)options.onDiagnostic?.({event:'video_timing_failure',stage:'discovery',source:'stream-addon',operation:'streams',code:'no_candidates',retryable:true,received:Array.isArray(data.streams)?data.streams.length:0,candidates:0});
    break;}
    if(found.length>=3)break;
  }catch(error){report({event:'video_timing_failure',stage:'discovery',source:'stream-addon',operation:'streams',...timingFailure(error)});}
  // The file may appear during the first lookup: retry once (TorBox cache bypassed), but never after a failure.
  if(!found.length&&!lastFailure&&!options.skipImmediateRefresh&&!signal?.aborted)await accountLookup(true);
  if(!found.length&&lastFailure)throw new TimingError('Timing sources unavailable',lastFailure.code,lastFailure.retryable,lastFailure.status,lastFailure.retryAfterMs);
  return found.slice(0,3);
}
class PlanRestricted extends Error {}
export async function validateTimingConnections(config:Config,fetcher:typeof fetch=publicFetch as typeof fetch):Promise<Array<{id:string;name:string;valid:boolean;required:boolean;message:string}>> {
  const rows:Array<{id:string;name:string;valid:boolean;required:boolean;message:string}>=[];
  const check=async(id:string,name:string,run:()=>Promise<void>)=>{
    try{await run();rows.push({id,name,valid:true,required:true,message:'Connected for video timing'});}catch(error){rows.push({id,name,valid:false,required:true,message:error instanceof PlanRestricted?error.message:'Could not validate the timing connection. Check your key or manifest URL.'});}
  };
  if(config.premiumizeApiKey)await check('premiumize','Premiumize video timing',async()=>{const data=await premiumize('/account/info',config.premiumizeApiKey!,fetcher);if(!data.customer_id)throw Error();});
  if(homeServer()&&config.realdebridApiKey)await check('realdebrid','Real-Debrid video timing',async()=>{const data=await sourceJson(RD_API+'/user',{Authorization:'Bearer '+config.realdebridApiKey},fetcher);if(!data?.username)throw Error();});
  if(homeServer()&&config.alldebridApiKey)await check('alldebrid','AllDebrid video timing',async()=>{const data=await allDebrid('/v4/user',config.alldebridApiKey!,fetcher);if(!data?.user?.username)throw Error();});
  if(config.torboxApiKey)await check('torbox','TorBox video timing',async()=>{
    const data=await sourceJson('https://api.torbox.app/v1/api/user/me',{Authorization:'Bearer '+config.torboxApiKey},fetcher);if(data.success!==true||!data.data)throw Error();
    // user/me answers on every plan, but the file lists (what timing reads) need API access: one install was refused 328 times in 39 h (2026-12-08).
    try{await sourceJson('https://api.torbox.app/v1/api/torrents/mylist?limit=1',{Authorization:'Bearer '+config.torboxApiKey},fetcher);}
    catch(error){if(error instanceof TimingError&&/PLAN_RESTRICTED/i.test(error.detail??''))throw new PlanRestricted('Your TorBox plan has no API access, so video timing cannot read your files. Upgrade the plan or remove the key.');}
  });
  for(const [i,url] of (config.streamAddons??[]).entries())await check('stream-addon-'+(i+1),'Streaming addon '+(i+1),async()=>{const data=await sourceJson(url,{},fetcher);if(!data.resources?.some((r:any)=>r==='stream'||r?.name==='stream'))throw Error();});
  return rows;
}

/** Account additions are a useful fallback, not a watched-episode feed. */
export async function recentTorBoxFiles(config:Config,options:VideoSourceOptions={}):Promise<Array<{name:string;at:number}>> {
 if(!config.torboxApiKey)return [];
 return (await accountFiles(config.torboxApiKey,options.fetch??publicFetch as typeof fetch))
  .sort((a,b)=>b.addedAt-a.addedAt||a.name.localeCompare(b.name,'en',{numeric:true})||a.fileId-b.fileId)
  .slice(0,80).map(file=>({name:file.name,at:file.addedAt}));
}
