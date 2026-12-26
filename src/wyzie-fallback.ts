import {providerSaysAi} from './provider-ai.js';
import { yifyEnabled } from './yify.js';
import {buildWyzieAIResultLabel} from './label/label.js';
import {createHash} from 'node:crypto';
import {join,dirname} from 'node:path';
import {readdir,stat} from 'node:fs/promises';
import {PrivateRecords} from './private-records.js';
import {SubtitleDiskCache} from './subtitle-cache.js';
import {remoteFetch} from './public-fetch.js';
import {ProviderError} from './provider-error.js';
import {readBoundedBody} from './bounded-body.js';
import {parseTimeline} from './verify/cues.js';
import {decodeSubtitle} from './shift/encoding.js';
import {WorkLimiter} from './work-limit.js';
import {parseMediaId} from './media-id.js';
import type {RawSubtitle} from './types.js';

/** Daily credits per owner for searches and AI translation (25 each). */
const DAILY_CREDITS=30;
/** Separate daily allowance for regular-file verification, so it never spends AI translation credits. */
export const WYZIE_VERIFICATION_DAILY=30;
/** Per viewer (client address, IPv6 /64) and day, searches+AI and verification apart, across every install it lists from. */
export const WYZIE_VIEWER_DAILY=60;
/** Every install and viewer together per UTC day: the operator key's own ceiling (WYZIE_TOTAL_DAILY_CREDITS). */
const totalDaily=()=>{const value=Number(process.env.WYZIE_TOTAL_DAILY_CREDITS?.trim()||5000);return Number.isInteger(value)&&value>=1?value:5000;};
/** A ticket is rewritten only when its stored expiry is this close. */
const TICKET_REFRESH_MS=12*3600000;
const TICKET_TTL_MS=86400000;

/** Wyzie AI is a last resort: offered only when no human subtitle was found. */
export function shouldOfferWyzieAI(humanCount:number):boolean {return humanCount===0;}

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const WYZIE_SECRET_ID=hash('operator-wyzie-key-v1');
type Usage={day:string;credits:number};
type RemoteRow={id?:string;url:string;language?:string;source?:string;release?:string;fileName?:string;ai?:boolean};
type Ticket={cachedOnly?:boolean;owner:string;/** Hashed viewer that listed it: its daily bucket pays for the download. */viewer?:string;mediaId:string;mediaType:'movie'|'series';url:string;cacheKey:string;ai:boolean;expires:number};
type Search={expires:number;rows:RemoteRow[]};
type CompletedTranslation={mediaId:string;mediaType:'movie'|'series';createdAt:number};
/** Operator credentials and signed URLs are never part of an install or public response. */
export class WyzieFallback {
 private secret:PrivateRecords<{key:string}>;
 private usage:PrivateRecords<Usage>;
 private tickets:PrivateRecords<Ticket>;
 private searches:PrivateRecords<Search>;
 private completed:PrivateRecords<CompletedTranslation>;
 private disk:SubtitleDiskCache;
 private key?:string;
 private pendingSearch=new Map<string,Promise<RemoteRow[]>>();
 private pendingBody=new Map<string,Promise<string>>();
 private bodies=new Map<string,string>();
 private translationWork=new WorkLimiter(2,8);
 private root?:string;
 private lastPrune=0;
 private pruning?:Promise<void>;
 /** Stored ticket expiries, so a repeated search does not re-encrypt every row. */
 private ticketExpiry=new Map<string,{expires:number;signature:string}>();
 private lastCompletedPrune=0;
 private completedRecovery?:Promise<void>;
 constructor(private options:{dir?:string;fetch?:typeof fetch;active?:(owner:string)=>boolean;beforeGenerate?:(owner:string)=>void}={}){
  const root=options.dir??(process.env.CONFIG_DIR?join(dirname(process.env.CONFIG_DIR),'wyzie-fallback'):undefined);
  this.root=root;
  this.secret=new PrivateRecords(root?join(root,'secrets'):undefined);
  this.usage=new PrivateRecords(root?join(root,'usage'):undefined);
  this.tickets=new PrivateRecords(root?join(root,'tickets'):undefined);
  this.searches=new PrivateRecords(root?join(root,'searches'):undefined);
  this.completed=new PrivateRecords(root?join(root,'completed'):undefined);
  this.disk=new SubtitleDiskCache(root?join(root,'subtitles'):undefined,256_000_000,30*86400000);
  this.key=this.secret.get(WYZIE_SECRET_ID)?.key;
 }
 get enabled(){return !!this.key;}
 /** Directory scans run in the background at most every five minutes, never on the request path. */
 private prune(){
  if(!this.root||this.pruning||Date.now()-this.lastPrune<300000)return;this.lastPrune=Date.now();
  const root=this.root;
  const timer=setTimeout(()=>{this.pruning=this.pruneFiles(root).catch(()=>{}).finally(()=>{this.pruning=undefined;});},0);timer.unref?.();
 }
 private async pruneFiles(root:string){
  for(const [name,store,limit,ttl] of [['tickets',this.tickets,20000,TICKET_TTL_MS],['searches',this.searches,1000,1800000]] as const){
   const dir=join(root,name),names=(await readdir(dir)).filter(f=>/^(?:[a-f0-9]{64}|[\w-]{32})\.bin$/.test(f));
   const files:Array<{file:string;at:number}>=[];
   for(const file of names){try{files.push({file,at:(await stat(join(dir,file))).mtimeMs});}catch{/* removed meanwhile */}}
   files.sort((a,b)=>b.at-a.at);
   for(const [i,file] of files.entries())if(i>=limit||Date.now()-file.at>ttl){const id=file.file.slice(0,-4);try{store.delete(id);}catch{}if(name==='tickets')this.ticketExpiry.delete(id);}
  }
 }
 /** Used only by the server-side provisioning command; never exposed over HTTP. */
 setKey(key:string){if(!/^wyzie-[A-Za-z0-9_-]{12,200}$/.test(key))throw Error('Invalid Wyzie key');this.secret.put(WYZIE_SECRET_ID,{key});this.key=key;}
 /** Search and AI credits left today; verification downloads use `verificationRemaining`. */
 remaining(owner:string,now=Date.now(),viewer?:string){return Math.min(...this.buckets(owner,false,viewer).map(([id,limit])=>this.left(id,limit,now)));}
 verificationRemaining(owner:string,now=Date.now(),viewer?:string){return Math.min(...this.buckets(owner,true,viewer).map(([id,limit])=>this.left(id,limit,now)));}
 /** Owner, viewer and operator-wide buckets one spend is checked against (all must have room). `viewer` is already hashed. */
 private buckets(owner:string,verification:boolean,viewer?:string):Array<[string,number]>{
  return [[verification?hash([owner,'verification']):hash(owner),verification?WYZIE_VERIFICATION_DAILY:DAILY_CREDITS],
   ...(viewer?[[hash(['viewer',viewer,verification?'verification':'credits']),WYZIE_VIEWER_DAILY] as [string,number]]:[]),
   [hash(['operator-total']),totalDaily()]];
 }
 private left(id:string,limit:number,now:number){
  const entry=this.usage.get(id),day=new Date(now).toISOString().slice(0,10);
  if(entry&&(!/^\d{4}-\d{2}-\d{2}$/.test(entry.day)||!Number.isSafeInteger(entry.credits)||entry.credits<0))throw Error('Wyzie usage unavailable');
  return Math.max(0,limit-(entry?.day===day?entry.credits:0));
 }
 /** Mirrors the built-in AI budget: per install, per viewer (rate subject) and one ceiling for the operator key. */
 private reserve(owner:string,cost:number,verification=false,viewer?:string){
  const now=Date.now(),day=new Date(now).toISOString().slice(0,10),rows=this.buckets(owner,verification,viewer).map(([id,limit])=>({id,limit,left:this.left(id,limit,now)}));
  if(rows.some(row=>row.left<cost))throw new ProviderError(429,'wyzie_daily_limit',Date.parse(day+'T00:00:00Z')+86400000);
  for(const row of rows)this.usage.put(row.id,{day,credits:row.limit-row.left+cost});
 }
 private safeURL(url:string,ai:boolean){
  const u=new URL(url);
  if(u.origin!=='https://sub.wyzie.io'||u.username||u.password||!(ai?u.pathname==='/translate':u.pathname.startsWith('/c/')))throw Error('Unexpected Wyzie link');
  return u;
 }
 private async request(url:string,timeout:number){
  const response=await (this.options.fetch??remoteFetch)(url,{signal:AbortSignal.timeout(Math.max(1,timeout)),redirect:'error'});
  if(!response.ok)throw new ProviderError(response.status,'wyzie_unavailable');
  return response;
 }
 /** `viewerSubject`: the requester's rate subject (address, IPv6 /64); it is hashed before use or storage. */
 async search(owner:string,type:string,id:string,publicUrl:string,deadline:number,viewerSubject?:string):Promise<{regular:RawSubtitle[];ai:RawSubtitle|null}>{
  const viewer=viewerSubject?hash(['viewer-subject',viewerSubject]):undefined;
  const media=parseMediaId(id);if(!this.key||!media||!['movie','series'].includes(type)||deadline<=Date.now()||this.options.active?.(owner)===false)return {regular:[],ai:null};
  this.prune();
  if(type==='series'&&(media.season===undefined||media.episode===undefined))return {regular:[],ai:null};
  const cacheKey=hash([this.key,type,id,'ar','without-charlie-v1']),saved=this.searches.get(cacheKey);
  let rows:RemoteRow[];
  if(saved&&saved.expires>Date.now())rows=saved.rows;
  else {
   let pending=this.pendingSearch.get(cacheKey);
   if(!pending){
    this.reserve(owner,1,false,viewer);
    const q=new URLSearchParams({id:media.tmdb?media.id.slice(5):media.id,language:'ar',source:'all',format:'srt',limit:'200',key:this.key});
    if(media.season!==undefined){q.set('season',media.season);q.set('episode',media.episode!);}
    pending=(async()=>{
     const response=await (this.options.fetch??remoteFetch)('https://sub.wyzie.io/search?'+q,{signal:AbortSignal.timeout(Math.max(1,Math.min(20000,deadline-Date.now()))),redirect:'error'});
     const text=Buffer.from(await readBoundedBody(response,2_000_000)).toString('utf8');
     // 404 is Wyzie's "title unknown": an empty answer, cached like one, not a failure.
     if(response.status===404){this.searches.put(cacheKey,{expires:Date.now()+30*60000,rows:[]});return [];}
     // Error pages are often HTML; only a JSON error body is read for its message.
     let data:any=null;
     if(response.ok)data=JSON.parse(text);
     else if((response.headers.get('content-type')??'').includes('json')){try{data=JSON.parse(text);}catch{}}
     if(!response.ok&&!(response.status===400&&data?.message==='No subtitles found'))throw new ProviderError(response.status,'wyzie_unavailable');
     const raw=Array.isArray(data)?data:data?.data??data?.subtitles??[];
     const result:RemoteRow[]=(Array.isArray(raw)?raw:[]).filter((r:any)=>r&&typeof r.url==='string'&&r.url.length<8192&&['ar','ara'].includes(String(r.language).toLowerCase())).slice(0,200);
     const valid=result.filter(r=>{try{this.safeURL(r.url,r.ai===true||r.source==='ai');return true;}catch{return false;}});
     this.searches.put(cacheKey,{expires:Date.now()+30*60000,rows:valid});return valid;
    })().finally(()=>this.pendingSearch.delete(cacheKey));
    this.pendingSearch.set(cacheKey,pending);
   }
   rows=await pending;
  }
  // Charlie is never built in; YIFY rows join only while YIFY_SOURCE is on.
  const regular=rows.filter(r=>!r.ai&&r.source!=='ai'&&!/charlie/i.test(r.source??'')&&(yifyEnabled()||!/(?:yify|yts)/i.test(r.source??''))).map(r=>this.ticket(owner,type,id,publicUrl,r,false,false,viewer));
  // An empty Arabic search may omit AI rows. Translation can still use an
  // English or other-language original, so issue one lazy server-only offer.
  const translation=new URL('https://sub.wyzie.io/translate');
  translation.searchParams.set('id',media.tmdb?media.id.slice(5):media.id);translation.searchParams.set('target','Arabic');translation.searchParams.set('key',this.key);
  if(media.season!==undefined){translation.searchParams.set('season',media.season);translation.searchParams.set('episode',media.episode!);}
  const aiRow=rows.find(r=>r.ai===true||r.source==='ai')??{id:'ai-ar',language:'ar',source:'ai',ai:true,url:translation.href};
  // A cached translation remains available even after today's allowance is used.
  let ai:RawSubtitle|null=null;
  const aiKey=hash([this.key,type,id,'ar','translation']);
  if(this.remaining(owner,Date.now(),viewer)>=25||this.bodies.has(aiKey)||await this.disk.has(aiKey))ai=this.ticket(owner,type,id,publicUrl,aiRow,true,false,viewer);
  return {regular,ai};
 }
 private ticket(owner:string,type:string,id:string,publicUrl:string,row:RemoteRow,ai:boolean,cachedOnly=false,viewer?:string):RawSubtitle {
   const mediaType=type==='series'?'series':'movie';
   const bodyKey=hash([this.key,type,id,'ar',ai?'translation':[row.source,row.id??this.safeURL(row.url,false).pathname]]);
   const token=createHash('sha256').update(JSON.stringify(cachedOnly?[owner,bodyKey,'cache-only']:[owner,bodyKey])).digest('base64url').slice(0,32);
   // Tokens are deterministic, so the stored ticket is rewritten only when new
   // or close to expiry; a signed URL refresh is not worth an encrypted write per row per search.
   const known=this.ticketExpiry.get(token),signature=hash([row.url,id,ai,cachedOnly,viewer??'']);
   if(!known||known.signature!==signature||known.expires-Date.now()<TICKET_REFRESH_MS||!this.root){
    const expires=Date.now()+TICKET_TTL_MS;
    this.tickets.put(token,{owner,...(viewer?{viewer}:{}),mediaId:id,mediaType,url:row.url,cacheKey:bodyKey,ai,...(cachedOnly?{cachedOnly:true}:{}),expires});
    this.ticketExpiry.delete(token);this.ticketExpiry.set(token,{expires,signature});
    while(this.ticketExpiry.size>20000)this.ticketExpiry.delete(this.ticketExpiry.keys().next().value!);
   }
   const label=ai?buildWyzieAIResultLabel(cachedOnly,'en'):undefined;
   return {id:label??'wyzie-'+row.source+':'+row.id,url:publicUrl+'/file/'+token+'.srt',lang:'ar',releaseName:row.release??row.fileName??'',upstream:'wyzie-'+(row.source??'all'),origin:'builtin',...(label?{label,machineTranslated:true}:providerSaysAi(row)?{providerAi:true}:{})};
 }
 /** Cache-only: this must never search, reserve credits, or start generation. */
 async cachedAI(owner:string,type:string,id:string,publicUrl:string):Promise<{raw:RawSubtitle;body:string}|null>{
  if(!this.key||this.options.active?.(owner)===false)return null;
  const key=hash([this.key,type,id,'ar','translation']);
  let body=this.bodies.get(key),createdAt=Date.now();
  const saved=await this.disk.getWithTimestamp(key);if(saved){body=saved.body;createdAt=saved.createdAt;}
  if(body===undefined)return null;
  this.indexCompleted(key,type,id,createdAt);
  const raw=this.ticket(owner,type,id,publicUrl,{id:'ai-ar',source:'ai',url:'https://sub.wyzie.io/translate'},true,true);
  return {raw:{...raw,title:'Wyzie AI',upstream:'Wyzie AI',wyzieAiCached:true},body};
 }
 private indexCompleted(key:string,type:string,id:string,createdAt:number){
  if(!/^[a-f0-9]{64}$/.test(key)||!['movie','series'].includes(type)||!parseMediaId(id)||!Number.isFinite(createdAt))return;
  const mediaType=type as 'movie'|'series',prior=this.completed.get(key);
  if(!prior||createdAt>prior.createdAt)this.completed.put(key,{mediaId:id,mediaType,createdAt});
  if(Date.now()-this.lastCompletedPrune>3600000){this.lastCompletedPrune=Date.now();const entries=this.completed.list().sort((a,b)=>b.value.createdAt-a.value.createdAt);for(const entry of entries)if(Date.now()-entry.value.createdAt>=30*86400000)this.completed.delete(entry.id);for(const entry of entries.filter(e=>Date.now()-e.value.createdAt<30*86400000).slice(4096))this.completed.delete(entry.id);}
 }
 async latest(type?:'movie'|'series',limit=100){
  await (this.completedRecovery??=this.recoverCompletedFromTickets().catch(()=>{}));
  const rows:Array<{id:string;mediaId:string;mediaType:'movie'|'series';createdAt:number}>=[];
  for(const {id,value} of this.completed.list()){
   if(!/^[a-f0-9]{64}$/.test(id)||!['movie','series'].includes(value.mediaType)||!parseMediaId(value.mediaId)||!Number.isFinite(value.createdAt)||Date.now()-value.createdAt>=30*86400000)continue;
   if(type&&value.mediaType!==type)continue;
   if(!this.bodies.has(id)&&!await this.disk.has(id))continue;
   rows.push({id,mediaId:value.mediaId,mediaType:value.mediaType,createdAt:value.createdAt});
  }
  return rows.sort((a,b)=>b.createdAt-a.createdAt||a.id.localeCompare(b.id)).slice(0,Math.max(1,Math.min(limit,500)));
 }
 private async recoverCompletedFromTickets(){
  for(const {value} of this.tickets.list()){
   if(!value.ai||! /^[a-f0-9]{64}$/.test(value.cacheKey))continue;
   let mediaId:string|undefined=value.mediaId,mediaType:CompletedTranslation['mediaType']|undefined=value.mediaType,createdAt=Date.now();
   if(!mediaId||!['movie','series'].includes(mediaType)){
    try{
     const url=new URL(value.url);if(url.origin!=='https://sub.wyzie.io'||url.pathname!=='/translate')continue;
     const rawId=url.searchParams.get('id')||'',season=url.searchParams.get('season'),episode=url.searchParams.get('episode');
     if(/^tt\d+$/.test(rawId))mediaId=rawId;else if(/^\d+$/.test(rawId))mediaId='tmdb:'+rawId;else continue;
     mediaType=season!==null&&episode!==null?'series':'movie';
     if(mediaType==='series'&&/^\d+$/.test(season!)&&/^\d+$/.test(episode!))mediaId+=':'+season+':'+episode;
    }catch{continue;}
   }
   const cached=await this.disk.getWithTimestamp(value.cacheKey);if(!cached||parseTimeline(cached.body).length===0)continue;
   createdAt=cached.createdAt;this.indexCompleted(value.cacheKey,mediaType,mediaId,createdAt);
  }
 }
 async requestInfo(token:string){const row=this.tickets.get(token);return row&&row.expires>Date.now()?{owner:row.owner,startsAI:row.ai&&!row.cachedOnly&&!this.pendingBody.has(row.cacheKey)&&!this.bodies.has(row.cacheKey)&&!await this.disk.has(row.cacheKey)}:undefined;}
 hasTicket(token:string){const row=this.tickets.get(token);return !!row&&row.expires>Date.now();}
 /** The file behind this link is already held here: reading it spends no credit. */
 async isStored(token:string):Promise<boolean>{const row=this.tickets.get(token);return !!row&&row.expires>Date.now()&&this.options.active?.(row.owner)!==false&&(this.bodies.has(row.cacheKey)||await this.disk.has(row.cacheKey));}
 async canDownload(token:string){const row=this.tickets.get(token);return !!row&&row.expires>Date.now()&&(this.bodies.has(row.cacheKey)||await this.disk.has(row.cacheKey)||(!row.cachedOnly&&(row.ai?this.remaining(row.owner,Date.now(),row.viewer)>=25:this.verificationRemaining(row.owner,Date.now(),row.viewer)>=1)));}
 async downloadOwned(owner:string,token:string,deadline=Date.now()+95000):Promise<string|null>{const row=this.tickets.get(token);if(!row||row.owner!==owner)return null;return this.download(token,deadline);}
 async cachedOwned(owner:string,token:string):Promise<string|null>{const row=this.tickets.get(token);if(!row||row.owner!==owner||row.expires<=Date.now()||this.options.active?.(owner)===false)return null;return this.bodies.get(row.cacheKey)??await this.disk.get(row.cacheKey)??null;}
 async download(token:string,deadline=Date.now()+95000):Promise<string|null>{
  const row=this.tickets.get(token);if(!row||row.expires<=Date.now()||this.options.active?.(row.owner)===false)return null;
  const cached=this.bodies.get(row.cacheKey)??await this.disk.get(row.cacheKey);if(cached!==undefined)return cached;
  if(row.cachedOnly)return null;
  const existing=this.pendingBody.get(row.cacheKey);if(existing)return existing;
  const load=async()=>{
   if(deadline<=Date.now())throw new ProviderError(504,'wyzie_timeout');
   if(this.options.active?.(row.owner)===false)throw new ProviderError(403,'wyzie_install_revoked');
   if(row.ai)this.options.beforeGenerate?.(row.owner);
   this.reserve(row.owner,row.ai?25:1,!row.ai,row.viewer);
   const url=this.safeURL(row.url,row.ai);
   const response=await this.request(url.href,Math.min(row.ai?90000:4000,deadline-Date.now()));
   const bytes=await readBoundedBody(response,2_000_000),body=decodeSubtitle(Buffer.from(bytes),'ar').text;
   if(parseTimeline(body).length===0)throw new ProviderError(502,'wyzie_invalid_subtitle');
   await this.disk.set(row.cacheKey,body);
   this.bodies.set(row.cacheKey,body);while(this.bodies.size>64)this.bodies.delete(this.bodies.keys().next().value!);
   if(row.ai)this.indexCompleted(row.cacheKey,row.mediaType,row.mediaId,Date.now());
   return body;
  };
  const pending=(row.ai?this.translationWork.run(load,{deadline}):load()).finally(()=>this.pendingBody.delete(row.cacheKey));
  this.pendingBody.set(row.cacheKey,pending);return pending;
 }
}
