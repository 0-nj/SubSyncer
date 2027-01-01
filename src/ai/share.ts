/**
 * AI subtitle sharing between SubSyncer servers (2026-12-15).
 *
 * A self-hosted server that turns sharing on (Self-host tab, or AI_SHARE=true) sends each new public AI subtitle it makes
 * to the hub (AI_SHARE_URL, default https://subsyncer.wixct.cc): the SRT text, the IMDb id, season and episode, languages,
 * AI provider and model, title and release name. No keys, installations, viewers or addresses. In return it reads the hub's
 * reviewed AI subtitles for the title being played.
 *
 * The hub (AI_SHARE_RECEIVE=true) gives each server its own key, checks every file like a local result (parse, public
 * content filter, per-owner cap, duplicates) and keeps it private in the admin's Uploads tab until approved, unless the
 * admin trusts that server (auto-approve). A blocked server can neither send nor read.
 *
 * Ads (shift/ad-memory.ts) go the same way, under the same tick: once a day a sharing server sends the lines its AI
 * translator flagged, its learned lines and its own Block/Allow calls. The hub only lists them (Ads tab, by how many
 * servers reported each line): nothing is removed anywhere until the hub's admin blocks it. Every few hours sharing
 * servers read the hub's Block/Allow list, which their own decisions always beat.
 */
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,renameSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {PrivateRecords} from '../private-records.js';
import {readJsonBody,RequestBodyLimitError} from '../request-body.js';
import {aiShare} from '../runtime-settings.js';
import {MAX_SUBTITLE_BYTES} from './subtitles.js';
import {SharedSubtitleRejected,type SharedSubtitleInput} from './service.js';
import type {AIArtifact,AIMetadata} from './types.js';
import {adMemory,AdMemory,isSoundOrRecap,normaliseLine,AD_SHARE_BATCH,type AdDecision,type AdShareBatch} from '../shift/ad-memory.js';

export const AI_SHARE_DEFAULT_URL='https://subsyncer.wixct.cc';
/** Uploads one server may send, and hub reads it may make, per day. */
export const SHARE_UPLOADS_PER_DAY=300,SHARE_READS_PER_DAY=3000;
/** New servers one address may register per day; servers the hub keeps at most. */
export const SHARE_REGISTRATIONS_PER_DAY=3,SHARE_MAX_SERVERS=10000;
/** Files queued for sending at most; a queued file is given up after this many failed tries. */
export const SHARE_OUTBOX_MAX=1000,SHARE_MAX_ATTEMPTS=12;
/** How long one movie or episode's read from the hub is trusted before it is asked again. */
export const SHARE_READ_FRESH_MS=6*3600000;
/** Files the hub hands back for one movie or episode. */
export const SHARE_READ_LIMIT=3;
/** Ad batches a server sends (once a day normally; a few retries allowed), and how often it reads the hub's list. */
export const AD_SHARE_EVERY_MS=24*3600000,AD_SHARE_BATCHES_PER_DAY=4,AD_HUB_READ_EVERY_MS=6*3600000;
/** Lines the hub keeps from sharing servers, and servers counted per line. */
export const AD_INBOX_MAX=20000,AD_INBOX_SERVERS=50;

const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
const SERVER_ID=/^[\w-]{32}$/,SECRET=/^[\w-]{43}$/;
const MEDIA={movie:/^tt\d+$/,series:/^tt\d+:\d+:\d+$/} as const;

export type ShareService={
 lookup(id:string):Promise<AIArtifact|null>;
 importShared(input:SharedSubtitleInput,owner:string,publish:boolean):Promise<AIArtifact>;
 publicForMedia(mediaId:string,mediaType:'movie'|'series',language?:string):Promise<AIArtifact[]>;
};

/** The hub address: AI_SHARE_URL (http or https, no login, query or fragment), else the public SubSyncer. */
export function shareHubUrl():string{
 const raw=process.env.AI_SHARE_URL?.trim();if(!raw)return AI_SHARE_DEFAULT_URL;
 try{const u=new URL(raw);if((u.protocol!=='https:'&&u.protocol!=='http:')||u.username||u.password||u.search||u.hash)throw Error();return (u.origin+u.pathname).replace(/\/+$/,'');}
 catch{return AI_SHARE_DEFAULT_URL;}
}

/** Only what the hub needs to show and check the file; nothing about who made it. */
function payload(a:AIArtifact):SharedSubtitleInput{
 const m=a.metadata,metadata:AIMetadata={};
 for(const name of ['title','mediaId','mediaType','season','episode','release','name','year','imdbId','tmdbId','tvdbId'] as const)if(m[name]!==undefined)(metadata as Record<string,unknown>)[name]=m[name];
 return {srt:a.srt,provider:a.provider,model:a.model,sourceLanguage:a.sourceLanguage,targetLanguage:a.targetLanguage,metadata};
}

interface SenderState {url:string;server?:string;key?:string;sent:number;refused:number;lastSentAt?:number;lastError?:string;blocked?:boolean;adSince?:number;adSentAt?:number;adLines?:number;adReadAt?:number}
interface OutboxEntry {attempts:number;nextAt:number;addedAt:number}
export interface ShareSenderStatus {enabled:boolean;url:string;registered:boolean;server?:string;queued:number;sent:number;refused:number;lastSentAt?:number;lastError?:string;blocked:boolean;adSentAt?:number;adLines:number;adReadAt?:number;hubDecisions:number}

/** The self-hosted side: a queue on disk, sent in the background with growing waits after a failure. */
export class AIShareSender {
 private state:SenderState;private outbox:PrivateRecords<OutboxEntry>;private running?:Promise<void>;private timer?:ReturnType<typeof setInterval>;
 private registering?:Promise<string|undefined>;private checked=new Map<string,number>();
 private readonly fetch:typeof fetch;private readonly now:()=>number;private readonly enabled:()=>boolean;private readonly url:()=>string;
 private readonly adStore:()=>AdMemory;
 constructor(private service:ShareService,private options:{dir?:string;fetch?:typeof fetch;now?:()=>number;enabled?:()=>boolean;url?:()=>string;version?:string;adStore?:()=>AdMemory}={}){
  this.adStore=options.adStore??adMemory;
  this.fetch=options.fetch??fetch;this.now=options.now??Date.now;this.enabled=options.enabled??aiShare;this.url=options.url??shareHubUrl;
  this.outbox=new PrivateRecords<OutboxEntry>(options.dir?join(options.dir,'outbox'):undefined);
  this.state=this.load();
 }
 private load():SenderState{
  const fresh={url:this.url(),sent:0,refused:0};if(!this.options.dir)return fresh;
  try{const s=JSON.parse(readFileSync(join(this.options.dir,'state.json'),'utf8'));return s&&typeof s==='object'&&typeof s.url==='string'?{...fresh,...s}:fresh;}catch{return fresh;}
 }
 private save(){
  if(!this.options.dir)return;mkdirSync(this.options.dir,{recursive:true,mode:0o700});
  const file=join(this.options.dir,'state.json'),temp=file+'.'+randomBytes(6).toString('hex')+'.tmp';
  try{writeFileSync(temp,JSON.stringify(this.state),{mode:0o600,flag:'wx'});renameSync(temp,file);}finally{try{unlinkSync(temp);}catch{}}
 }
 /** A key belongs to one hub: another AI_SHARE_URL starts over (new key, not blocked). */
 private current():SenderState{const url=this.url();if(this.state.url!==url){this.state={url,sent:0,refused:0};this.save();}return this.state;}
 /** Send every few minutes while sharing is on; the timer never keeps the process alive. */
 start(intervalMs=5*60000){if(!this.timer){this.timer=setInterval(()=>this.kick(),intervalMs);this.timer.unref?.();this.kick();}return this;}
 stop(){if(this.timer)clearInterval(this.timer);this.timer=undefined;}
 /** A new public result made here (AISubtitleHTTP's artifact listener). Files read from the hub are never sent back. */
 enqueue(a:AIArtifact){
  if(!this.enabled()||!a.public||a.cacheHit||a.metadata.source==='network'||(a.provider!=='gemini'&&a.provider!=='openrouter'))return false;
  if(!a.metadata.mediaType||!MEDIA[a.metadata.mediaType].test(a.metadata.mediaId??'')||!SERVER_ID.test(a.id))return false;
  if(this.outbox.ids().length>=SHARE_OUTBOX_MAX)return false;
  const at=this.now();this.outbox.put(a.id,{attempts:0,nextAt:at,addedAt:at});this.kick();return true;
 }
 kick(){if(!this.running)this.running=this.flush().then(()=>this.syncAds()).catch(error=>{this.note(error);}).finally(()=>{this.running=undefined;});return this.running;}
 private note(error:unknown){this.current().lastError=String(error instanceof Error?error.message:error).slice(0,200);this.save();}
 private async request(path:string,init:RequestInit&{auth?:boolean}={}){
  const headers:Record<string,string>={Accept:'application/json',...(init.body?{'Content-Type':'application/json'}:{}),...(init.auth?{Authorization:'Bearer '+this.current().key}:{})};
  return this.fetch(this.url()+path,{...init,headers,redirect:'error',signal:AbortSignal.timeout(20000)});
 }
 /** One key per server, asked for the first time something is sent or read. */
 private async key():Promise<string|undefined>{
  const s=this.current();if(s.key)return s.key;if(s.blocked)return undefined;
  return this.registering??=(async()=>{
   try{
    const r=await this.request('/api/ai-share/register',{method:'POST',body:JSON.stringify({version:this.options.version??''})});
    const body=await r.json().catch(()=>({})) as {server?:unknown;key?:unknown;err?:unknown};
    if(!r.ok)throw Error(typeof body.err==='string'?body.err:'The hub refused to register this server ('+r.status+')');
    const key=typeof body.key==='string'?body.key:'',[server,secret]=key.split('.');
    if(!SERVER_ID.test(server??'')||!SECRET.test(secret??'')||body.server!==server)throw Error('The hub answered with an invalid key');
    Object.assign(this.current(),{server,key,lastError:undefined});this.save();return key;
   }catch(error){this.note(error);return undefined;}
   finally{this.registering=undefined;}
  })();
 }
 private forget(){const s=this.current();s.key=undefined;s.server=undefined;this.save();}
 private block(){const s=this.current();s.blocked=true;s.lastError='The hub blocked this server';this.save();for(const id of this.outbox.ids())this.outbox.delete(id);}
 async flush(){
  if(!this.enabled()||this.current().blocked)return;
  const now=this.now(),due=this.outbox.list().filter(e=>e.value.nextAt<=now).sort((a,b)=>a.value.addedAt-b.value.addedAt).slice(0,20);
  for(const {id,value} of due){
   const a=await this.service.lookup(id);
   if(!a||!a.public||a.reportHidden){this.outbox.delete(id);continue;}
   if(!await this.key())return;
   let status=0;
   try{const r=await this.request('/api/ai-share/upload',{method:'POST',auth:true,body:JSON.stringify(payload(a))});status=r.status;
    if(!r.ok){const body=await r.json().catch(()=>({})) as {err?:unknown};if(status!==409)this.current().lastError=(typeof body.err==='string'?body.err:'HTTP '+status).slice(0,200);}}
   catch(error){this.note(error);}
   const s=this.current();
   if(status===200||status===201){s.sent++;s.lastSentAt=this.now();s.lastError=undefined;this.outbox.delete(id);}
   else if(status===409||status===413||status===422){s.refused++;this.outbox.delete(id);}
   else if(status===401){this.forget();return;}
   else if(status===403){this.block();return;}
   else{const attempts=value.attempts+1;if(attempts>=SHARE_MAX_ATTEMPTS)this.outbox.delete(id);else this.outbox.put(id,{...value,attempts,nextAt:this.now()+Math.min(6*3600000,5*60000*2**(attempts-1))});this.save();if(status===429||status===0||status>=500)return;}
   this.save();
  }
 }
 /** Ads: send what changed here once a day, read the hub's Block/Allow list every few hours. */
 async syncAds(){
  if(!this.enabled()||this.current().blocked)return;
  const s=this.current(),at=this.now();
  if(at-(s.adSentAt??0)>=AD_SHARE_EVERY_MS){
   const batch=this.adStore().shareExport(s.adSince??0);
   if(batch.ai.length||batch.learned.length||batch.decisions.length){
    if(!await this.key())return;
    const r=await this.request('/api/ai-share/ads',{method:'POST',auth:true,body:JSON.stringify(batch)});
    if(r.status===401){this.forget();return;}if(r.status===403){this.block();return;}
    if(!r.ok){this.current().lastError=('Ad lines: HTTP '+r.status).slice(0,200);this.save();return;}
    s.adLines=(s.adLines??0)+batch.ai.length+batch.learned.length+batch.decisions.length;
   }
   s.adSince=at;s.adSentAt=at;this.save();
  }
  if(at-(s.adReadAt??0)>=AD_HUB_READ_EVERY_MS){
   if(!await this.key())return;
   const r=await this.request('/api/ai-share/ad-decisions',{auth:true});
   if(r.status===401){this.forget();return;}if(r.status===403){this.block();return;}
   if(!r.ok)return;
   const body=await r.json().catch(()=>null) as {decisions?:unknown}|null;
   if(!Array.isArray(body?.decisions))return;
   this.adStore().setHubDecisions(body.decisions as Array<{text:unknown;decision:unknown}>);s.adReadAt=at;this.save();
  }
 }
 /**
  * The hub's reviewed files for one movie or episode, kept here as public files from 'hub' (at most two per title).
  * Asked once per SHARE_READ_FRESH_MS; returns how many new files were kept.
  */
 async readBack(mediaId:string,mediaType:'movie'|'series',language:string):Promise<number>{
  if(!this.enabled()||this.current().blocked||!MEDIA[mediaType]?.test(mediaId)||!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(language))return 0;
  const id=mediaType+':'+mediaId+':'+language,at=this.now(),last=this.checked.get(id);
  if(last!==undefined&&at-last<SHARE_READ_FRESH_MS)return 0;
  this.checked.delete(id);this.checked.set(id,at);while(this.checked.size>5000)this.checked.delete(this.checked.keys().next().value!);
  if(!await this.key())return 0;
  try{
   const r=await this.request('/api/ai-share/media?'+new URLSearchParams({mediaId,type:mediaType,lang:language}),{auth:true});
   if(r.status===401){this.forget();this.checked.delete(id);return 0;}
   if(r.status===403){this.block();return 0;}
   if(!r.ok)return 0;
   const text=await r.text();if(text.length>SHARE_READ_LIMIT*MAX_SUBTITLE_BYTES*2)return 0;
   const items=(JSON.parse(text) as {items?:unknown}).items;if(!Array.isArray(items))return 0;
   let kept=0;
   for(const item of items.slice(0,SHARE_READ_LIMIT)){
    const meta=(item as SharedSubtitleInput)?.metadata;
    // Only the title asked for: the hub cannot fill another title's rows here.
    if(meta?.mediaId!==mediaId||meta?.mediaType!==mediaType||(item as SharedSubtitleInput).targetLanguage!==language)continue;
    try{await this.service.importShared(item as SharedSubtitleInput,'hub',true);kept++;}catch(error){if(!(error instanceof SharedSubtitleRejected))throw error;}
   }
   return kept;
  }catch{return 0;}
 }
 status():ShareSenderStatus{
  const s=this.current();
  return {enabled:this.enabled(),url:s.url,registered:!!s.key,...(s.server?{server:s.server}:{}),queued:this.outbox.ids().length,sent:s.sent,refused:s.refused,...(s.lastSentAt?{lastSentAt:s.lastSentAt}:{}),...(s.lastError?{lastError:s.lastError}:{}),blocked:!!s.blocked,
   ...(s.adSentAt?{adSentAt:s.adSentAt}:{}),adLines:s.adLines??0,...(s.adReadAt?{adReadAt:s.adReadAt}:{}),hubDecisions:this.adStore().hubList().length};
 }
 /** Admin: forget the block and the key, so the next send registers again (the hub may have unblocked this server). */
 reset(){this.state={url:this.url(),sent:this.state.sent,refused:this.state.refused,adSince:this.state.adSince,adLines:this.state.adLines};this.save();this.kick();}
}

interface ShareServer {secret:string;createdAt:number;lastSeenAt:number;sent:number;accepted:number;refused:number;reads:number;autoApprove:boolean;blocked:boolean;files:string[]}
interface AdInboxEntry {ai:string[];learned:string[];block:string[];allow:string[];at:number}
export interface SharedAdLine {text:string;servers:number;ai:number;learned:number;block:number;allow:number;lastAt:number}
export interface ShareServerView {id:string;createdAt:number;lastSeenAt:number;sent:number;accepted:number;refused:number;reads:number;autoApprove:boolean;blocked:boolean}

/** The hub's side: registration, uploads, read-back and the admin's per-server switches. */
export class AIShareReceiver {
 private servers:PrivateRecords<ShareServer>;
 private registrations=new Map<string,number[]>();
 private daily=new Map<string,{day:string;count:number}>();
 private fileOwners?:Map<string,string>;
 private readonly now:()=>number;private readonly enabled:()=>boolean;
 private readonly adStore:()=>AdMemory;
 constructor(private service:ShareService,options:{dir?:string;now?:()=>number;enabled?:()=>boolean;adStore?:()=>AdMemory}={}){
  this.adStore=options.adStore??adMemory;
  this.servers=new PrivateRecords<ShareServer>(options.dir?join(options.dir,'servers'):undefined);
  this.now=options.now??Date.now;this.enabled=options.enabled??(()=>process.env.AI_SHARE_RECEIVE?.trim().toLowerCase()==='true');
  this.adFile=options.dir?join(options.dir,'ad-inbox.json'):undefined;
  if(this.adFile)try{const saved=JSON.parse(readFileSync(this.adFile,'utf8'));if(Array.isArray(saved))this.ads=new Map(saved);}catch{/* None yet. */}
 }
 private ads=new Map<string,AdInboxEntry>();private adFile?:string;
 private saveAds(){
  if(!this.adFile)return;mkdirSync(join(this.adFile,'..'),{recursive:true,mode:0o700});
  const temp=this.adFile+'.'+randomBytes(6).toString('hex')+'.tmp';
  try{writeFileSync(temp,JSON.stringify([...this.ads]),{mode:0o600,flag:'wx'});renameSync(temp,this.adFile);}finally{try{unlinkSync(temp);}catch{}}
 }
 /** One server's batch: each line counts once per server and kind; a later call from the same server replaces its vote. */
 private takeAds(server:string,body:unknown):number{
  const b=(body&&typeof body==='object'?body:{}) as Partial<AdShareBatch>,at=this.now();let taken=0;
  const add=(raw:unknown,kind:'ai'|'learned'|'block'|'allow')=>{
   if(typeof raw!=='string')return;const text=normaliseLine(raw).slice(0,160);
   if(text.length<3||!/\p{L}/u.test(text)||isSoundOrRecap(text))return;
   let e=this.ads.get(text);
   if(!e){if(this.ads.size>=AD_INBOX_MAX)this.pruneAds();e={ai:[],learned:[],block:[],allow:[],at};this.ads.set(text,e);}
   if(kind==='block'||kind==='allow'){const other=kind==='block'?'allow':'block';e[other]=e[other].filter(s=>s!==server);}
   if(!e[kind].includes(server)&&e[kind].length<AD_INBOX_SERVERS)e[kind].push(server);
   e.at=at;taken++;
  };
  for(const row of (Array.isArray(b.ai)?b.ai:[]).slice(0,AD_SHARE_BATCH))add(row?.text,'ai');
  for(const row of (Array.isArray(b.learned)?b.learned:[]).slice(0,AD_SHARE_BATCH))add(row?.text,'learned');
  for(const row of (Array.isArray(b.decisions)?b.decisions:[]).slice(0,AD_SHARE_BATCH))if(row?.decision==='block'||row?.decision==='allow')add(row.text,row.decision as AdDecision);
  this.saveAds();return taken;
 }
 /** Lines reported by one server only go first, oldest first. */
 private pruneAds(){
  const order=[...this.ads].sort((a,b)=>this.serverCount(a[1])-this.serverCount(b[1])||a[1].at-b[1].at);
  for(const [text] of order.slice(0,Math.ceil(AD_INBOX_MAX*0.1)))this.ads.delete(text);
 }
 private serverCount(e:AdInboxEntry,skip?:Set<string>){const all=new Set([...e.ai,...e.learned,...e.block,...e.allow]);if(skip)for(const s of skip)all.delete(s);return all.size;}
 /** Ads tab: lines sharing servers reported, most servers first; blocked servers do not count. */
 adList(limit=500):SharedAdLine[]{
  const blocked=new Set(this.list().filter(s=>s.blocked).map(s=>s.id)),count=(list:string[])=>list.filter(s=>!blocked.has(s)).length;
  return [...this.ads].map(([text,e])=>({text,servers:this.serverCount(e,blocked),ai:count(e.ai),learned:count(e.learned),block:count(e.block),allow:count(e.allow),lastAt:e.at}))
   .filter(r=>r.servers>0).sort((a,b)=>b.servers-a.servers||b.lastAt-a.lastAt).slice(0,limit);
 }
 private send(res:ServerResponse,status:number,value:unknown){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value));}
 /** Count one use of a daily allowance; false once it is spent. */
 private spend(key:string,limit:number){
  const day=new Date(this.now()).toISOString().slice(0,10),row=this.daily.get(key);
  const count=row?.day===day?row.count:0;if(count>=limit)return false;
  this.daily.set(key,{day,count:count+1});if(this.daily.size>50000)this.daily.delete(this.daily.keys().next().value!);return true;
 }
 private auth(req:IncomingMessage):{id:string;server:ShareServer}|undefined{
  const m=/^Bearer ([\w-]{32})\.([\w-]{43})$/.exec(String(req.headers.authorization??''));if(!m)return;
  const server=this.servers.get(m[1]!);if(!server)return;
  const a=Buffer.from(digest(m[2]!),'hex'),b=Buffer.from(server.secret,'hex');
  return a.length===b.length&&timingSafeEqual(a,b)?{id:m[1]!,server}:undefined;
 }
 /** `/api/ai-share/*`; `subject` is the caller's rate-limit address. */
 async handle(req:IncomingMessage,res:ServerResponse,url:URL,subject:string):Promise<boolean>{
  if(!url.pathname.startsWith('/api/ai-share/'))return false;
  if(!this.enabled()){this.send(res,404,{err:'This server does not receive shared AI subtitles'});return true;}
  const path=url.pathname;
  try{
   if(path==='/api/ai-share/register'&&req.method==='POST'){
    const at=this.now(),recent=(this.registrations.get(subject)??[]).filter(t=>at-t<86400000);
    if(recent.length>=SHARE_REGISTRATIONS_PER_DAY){this.send(res,429,{err:'Too many new servers from this address today'});return true;}
    if(this.servers.ids().length>=SHARE_MAX_SERVERS){this.send(res,503,{err:'The hub is not taking new servers'});return true;}
    recent.push(at);this.registrations.set(subject,recent);if(this.registrations.size>10000)this.registrations.delete(this.registrations.keys().next().value!);
    const id=randomBytes(24).toString('base64url'),secret=randomBytes(32).toString('base64url');
    this.servers.put(id,{secret:digest(secret),createdAt:at,lastSeenAt:at,sent:0,accepted:0,refused:0,reads:0,autoApprove:false,blocked:false,files:[]});
    console.log(JSON.stringify({event:'ai_share_registered',server:id}));
    this.send(res,201,{server:id,key:id+'.'+secret});return true;
   }
   const caller=this.auth(req);
   if(!caller){this.send(res,401,{err:'Unknown server key'});return true;}
   const {id,server}=caller;
   if(server.blocked){this.send(res,403,{err:'This server is blocked'});return true;}
   server.lastSeenAt=this.now();
   if(path==='/api/ai-share/upload'&&req.method==='POST'){
    if(!this.spend('up:'+id,SHARE_UPLOADS_PER_DAY)){this.send(res,429,{err:'Daily upload limit reached'});return true;}
    let body:SharedSubtitleInput;
    try{body=await readJsonBody(req,MAX_SUBTITLE_BYTES*2+16384);}catch(error){if(error instanceof RequestBodyLimitError){this.send(res,413,{err:'Subtitle too large'});return true;}throw error;}
    server.sent++;
    try{
     const a=await this.service.importShared(body,id,server.autoApprove);
     server.accepted++;server.files=[...server.files.slice(-499),a.id];this.fileOwners?.set(a.id,id);this.servers.put(id,server);
     console.log(JSON.stringify({event:'ai_share_received',server:id,mediaId:a.metadata.mediaId,public:a.public}));
     this.send(res,201,{status:a.public?'public':'pending'});return true;
    }catch(error){
     if(!(error instanceof SharedSubtitleRejected))throw error;
     server.refused++;this.servers.put(id,server);
     console.log(JSON.stringify({event:'ai_share_refused',server:id,reason:error.reason}));
     this.send(res,error.reason==='duplicate'?409:422,{err:error.reason});return true;
    }
   }
   if(path==='/api/ai-share/ads'&&req.method==='POST'){
    if(!this.spend('ads:'+id,AD_SHARE_BATCHES_PER_DAY)){this.send(res,429,{err:'Daily ad batch limit reached'});return true;}
    let body:unknown;
    try{body=await readJsonBody(req,1_500_000);}catch(error){if(error instanceof RequestBodyLimitError){this.send(res,413,{err:'Batch too large'});return true;}throw error;}
    const taken=this.takeAds(id,body);this.servers.put(id,server);
    console.log(JSON.stringify({event:'ai_share_ads_received',server:id,lines:taken}));
    this.send(res,200,{lines:taken});return true;
   }
   if(path==='/api/ai-share/ad-decisions'&&req.method==='GET'){
    if(!this.spend('adread:'+id,48)){this.send(res,429,{err:'Daily read limit reached'});return true;}
    this.servers.put(id,server);
    this.send(res,200,{decisions:this.adStore().manualList().map(m=>({text:m.key,decision:m.decision}))});return true;
   }
   if(path==='/api/ai-share/media'&&req.method==='GET'){
    const mediaId=url.searchParams.get('mediaId')??'',type=url.searchParams.get('type'),lang=url.searchParams.get('lang')??'ar';
    if((type!=='movie'&&type!=='series')||!MEDIA[type].test(mediaId)||!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(lang)){this.send(res,400,{err:'Send mediaId, type and lang'});return true;}
    if(!this.spend('read:'+id,SHARE_READS_PER_DAY)){this.send(res,429,{err:'Daily read limit reached'});return true;}
    server.reads++;this.servers.put(id,server);
    const own=new Set(server.files);
    const items=(await this.service.publicForMedia(mediaId,type,lang)).filter(a=>!own.has(a.id)&&(a.provider==='gemini'||a.provider==='openrouter')).slice(0,SHARE_READ_LIMIT).map(payload);
    this.send(res,200,{items});return true;
   }
   this.send(res,404,{err:'Not found'});return true;
  }catch{this.send(res,400,{err:'Send a valid shared subtitle'});return true;}
 }
 /** Admin list, newest activity first; never the key. */
 list():ShareServerView[]{
  return this.servers.list().map(({id,value:s})=>({id,createdAt:s.createdAt,lastSeenAt:s.lastSeenAt,sent:s.sent,accepted:s.accepted,refused:s.refused,reads:s.reads,autoApprove:s.autoApprove,blocked:s.blocked})).sort((a,b)=>b.lastSeenAt-a.lastSeenAt);
 }
 /** Which server sent a file (admin Uploads tab), for the files kept in each server's recent list. */
 serverOf(fileId:string):string|undefined{
  if(!this.fileOwners){this.fileOwners=new Map();for(const {id,value} of this.servers.list())for(const f of value.files)this.fileOwners.set(f,id);}
  return this.fileOwners.get(fileId);
 }
 update(id:string,change:{autoApprove?:unknown;blocked?:unknown}):boolean{
  if(!SERVER_ID.test(id))return false;const server=this.servers.get(id);if(!server)return false;
  if(typeof change.autoApprove==='boolean')server.autoApprove=change.autoApprove;
  if(typeof change.blocked==='boolean')server.blocked=change.blocked;
  this.servers.put(id,server);return true;
 }
}
