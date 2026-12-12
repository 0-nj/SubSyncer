import {createHash,randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {readdirSync} from 'node:fs';
import type {Config} from './config.js';
import type {RequestExtras} from './types.js';
import {PrivateRecords} from './private-records.js';
import {VideoTimingService} from './video-sync/service.js';
import {beforeDeadline} from './search-readiness.js';
import {SELECTION_RESPONSE_MS,SELECTION_TIMING_MS,PLAYBACK_FILE_MS} from './playback-budget.js';
import {rewriteSubtitle,type ShiftRequest} from './shift/route.js';
import {isFetchableUrl} from './net.js';
import {fetchAndInspect,DEFAULT_FETCH_OPTIONS,type Fetched,inspectContent,subtitleContentHash} from './verify/fetch.js';
import {timingReady,partialTiming} from './label/timing.js';
import {withVideoTiming,lineRetimePlan} from './verify/video-timing.js';
import {retimeSubtitle} from './verify/line-retime.js';
import {isShiftSafeToApply} from './shift/rewrite.js';
import {ResponseCache} from './response-cache.js';
import {WorkLimiter} from './work-limit.js';
import {withExternalTiming,type ExternalTimingService} from './external-timing.js';
import type {TimingStatus} from './support-diagnostics.js';
import {canonicalLanguage} from './languages.js';

/** `shareable`: our own human row (first-party/builtin, not machine-translated, not shared AI); only then may this file's body enter the shared sync library. */
export interface SelectionAlternative {original:string;filename:string;language:string;shareable?:boolean}
export interface SelectionInput {
 machineTranslated?:boolean;
 /** Set only for our own human rows; required before the body may enter the shared sync library. */
 shareable?:boolean;
 /** Title's original language; ranks embedded timing tracks like the list-time check. */
 originalLanguage?:string;
 video?:Config['playbackVideo'];
 owner:string;mediaId:string;type:'movie'|'series';extras:RequestExtras;
 original:string;sourceUrl?:string;fallback:Pick<ShiftRequest,'offset'|'rate'|'flags'>;filename:string;language:string;
 alternatives?:SelectionAlternative[];
 /** Unchecked rows in the same language, tried in order when the picked file cannot be downloaded (at most 3). */
 backupUrls?:string[];
 /** The backup URLs that are our own human rows; any other backup's body is never shared. */
 shareableBackups?:string[];
}
interface SelectionRecord extends SelectionInput {key:string;expires:number}
/** What a pick taught about one provider file for one video: its text (as the list-time contentHash) and whether it
 *  fit the video (`misfit`: its own check failed and another file was served in its place). */
export interface PickedRow {hash:string;misfit:boolean}
/** One video of one title for one install; null when the app sent nothing that tells two videos apart. */
export function pickedVideoKey(owner:string,mediaId:string,extras:RequestExtras):string|null{
 const video=extras.videoHash?'h:'+extras.videoHash.toLowerCase():extras.filename?'f:'+extras.filename+'|'+(extras.videoSize??''):null;
 return video&&createHash('sha256').update(owner+'|'+mediaId+'|'+video).digest('hex');
}
const PICKED_TTL_MS=24*3600000,PICKED_VIDEOS=2000,PICKED_ROWS=60;
/** `shareable` describes the delivered body (picked file, backup or alternative), not the ticket. */
export interface SelectionResult {body:string;shareable?:boolean;timingStatus:TimingStatus;agreement?:number;offset:number;rate:number;cached:boolean;filename?:string;fallbackUsed?:boolean;attempts?:number;referenceSource?:'embedded'|'hash'|'release'|'none'}
const originalUrl='https://selected.invalid/subtitle.srt';
const retainedBytes=(input:SelectionInput)=>Buffer.byteLength(input.original)+Buffer.byteLength(input.sourceUrl??'')+(input.alternatives??[]).reduce((n,a)=>n+Buffer.byteLength(a.original),0)+(input.backupUrls??[]).reduce((n,u)=>n+Buffer.byteLength(u),0);
/** Encrypted, bounded tickets retain inspected bytes or a deferred provider URL across restarts. */
export class SelectionRecheck {
 private records:PrivateRecords<SelectionRecord>;
 private index=new Map<string,{key:string;expires:number;bytes:number;owner:string}>();
 private byKey=new Map<string,string>();
 private cache=new ResponseCache(100,16_000_000);
 private downloads=new ResponseCache(100,16_000_000);
 private work=new WorkLimiter(8,16);
 /** Picks per video, newest last: a reopened list merges rows that were the same file and drops rows that did not fit. */
 private picked=new Map<string,{expires:number;rows:Map<string,PickedRow>}>();
 /** Bumped per install + video whenever a pick teaches something new, so a cached list of that video is rebuilt. */
 private pickRevisions=new Map<string,number>();
 constructor(private timing:VideoTimingService,private resolve:(owner:string)=>Config|null,dir=process.env.CONFIG_DIR?join(process.env.CONFIG_DIR,'..','selection-recheck'):undefined,private external?:ExternalTimingService,private load?:(url:string,language:string,timeoutMs:number)=>Promise<Fetched>){
  this.records=new PrivateRecords(dir);
  for(const file of dir?readdirSync(dir).filter(f=>/^[\w-]{32}\.bin$/.test(f)):[]){
   const id=file.slice(0,-4);
   try{const value=this.records.get(id);if(!value||!Number.isFinite(value.expires)||value.expires<=Date.now()||typeof value.original!=='string'||(value.video&&(!isFetchableUrl(value.video.url)||value.video.url.length>8192))||(value.sourceUrl!==undefined&&(!isFetchableUrl(value.sourceUrl)||value.sourceUrl.length>8192))||(value.alternatives?.length??0)>3||retainedBytes(value)>2_000_000||!/^[\w-]{32}$/.test(value.owner))throw Error('Invalid ticket');this.index.set(id,{key:value.key,expires:value.expires,bytes:retainedBytes(value),owner:value.owner});this.byKey.set(value.key,id);}catch{this.records.delete(id);}
  }
  this.prune();
 }
 private prune(){let bytes=[...this.index.values()].reduce((n,x)=>n+x.bytes,0);for(const [id,row]of this.index){if(row.expires>Date.now()&&bytes<=64_000_000&&this.index.size<=1000)continue;this.records.delete(id);this.index.delete(id);this.byKey.delete(row.key);bytes-=row.bytes;}}
 ticket(input:SelectionInput):string|undefined {
  if((input.video&&(!isFetchableUrl(input.video.url)||input.video.url.length>8192))||!/^[\w-]{32}$/.test(input.owner)||Buffer.byteLength(input.original)+Buffer.byteLength(input.sourceUrl??'')>2_000_000||(input.sourceUrl!==undefined&&(!isFetchableUrl(input.sourceUrl)||input.sourceUrl.length>8192)))return;
  // Reuse only inspected bytes in the selected language. No provider downloads
  // or quota consumption are needed to try the next candidate during playback.
  const alternatives:SelectionAlternative[]=[],seen=new Set([input.original]);let bytes=Buffer.byteLength(input.original)+Buffer.byteLength(input.sourceUrl??'');
  for(const alternative of input.alternatives??[]){
   if(alternatives.length>=3)break;
   if(canonicalLanguage(alternative.language)!==canonicalLanguage(input.language)||seen.has(alternative.original))continue;
   const size=Buffer.byteLength(alternative.original);if(bytes+size>2_000_000)continue;
   alternatives.push(alternative);seen.add(alternative.original);bytes+=size;
  }
  const backupUrls=(input.backupUrls??[]).filter(u=>typeof u==='string'&&u.length<=2048&&u!==input.sourceUrl&&isFetchableUrl(u)).slice(0,3);
  const shareableBackups=(input.shareableBackups??[]).filter(u=>backupUrls.includes(u));
  const {shareableBackups:_given,...rest}=input;
  input={...rest,alternatives,...(backupUrls.length?{backupUrls}:{}),...(shareableBackups.length?{shareableBackups}:{})};
  this.prune();
  const key=createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const existing=this.byKey.get(key);if(existing)return '/select/'+existing+'.srt';
  const id=randomBytes(24).toString('base64url'),expires=Date.now()+24*3600000;
  this.records.put(id,{...input,key,expires});this.index.set(id,{key,expires,bytes,owner:input.owner});this.byKey.set(key,id);this.prune();
  return this.index.has(id)?'/select/'+id+'.srt':undefined;
 }
 /** Provider files picked for this video in the last day, keyed by their provider URL. */
 pickedRows(owner:string,mediaId:string,extras:RequestExtras):ReadonlyMap<string,PickedRow>|undefined {
  const key=pickedVideoKey(owner,mediaId,extras);if(!key)return;
  const entry=this.picked.get(key);if(!entry)return;
  if(entry.expires<=Date.now()){this.picked.delete(key);return;}
  return entry.rows;
 }
 /** Changes when a pick for this install's video taught the list something; part of the list cache key. */
 pickRevision(owner:string,extras:RequestExtras):number{const key=pickedVideoKey(owner,'',extras);return key?this.pickRevisions.get(key)??0:0;}
 private rememberPick(row:SelectionRecord,hash:string,misfit:boolean){
  const key=pickedVideoKey(row.owner,row.mediaId,row.extras);if(!key||!row.sourceUrl)return;
  const entry=this.picked.get(key)??{expires:0,rows:new Map<string,PickedRow>()};
  this.picked.delete(key);entry.expires=Date.now()+PICKED_TTL_MS;
  const before=entry.rows.get(row.sourceUrl);
  entry.rows.delete(row.sourceUrl);entry.rows.set(row.sourceUrl,{hash,misfit});
  if(!before||before.hash!==hash||before.misfit!==misfit){
   const rev=pickedVideoKey(row.owner,'',row.extras)!;this.pickRevisions.delete(rev);this.pickRevisions.set(rev,Date.now());
   while(this.pickRevisions.size>PICKED_VIDEOS)this.pickRevisions.delete(this.pickRevisions.keys().next().value!);
  }
  while(entry.rows.size>PICKED_ROWS)entry.rows.delete(entry.rows.keys().next().value!);
  this.picked.set(key,entry);
  while(this.picked.size>PICKED_VIDEOS)this.picked.delete(this.picked.keys().next().value!);
 }
 ownerOf(id:string):string|undefined {const row=this.index.get(id);return row&&row.expires>Date.now()?row.owner:undefined;}
 get(id:string):SelectionRecord|undefined {
  if(!/^[\w-]{32}$/.test(id))return;
  let row:SelectionRecord|undefined;try{row=this.records.get(id);}catch{return;}if(!row||row.expires<=Date.now()||!this.resolve(row.owner))return;
  return row;
 }
 /** One provider download for a pick: the file, or an error carrying the provider's status. */
 private async loadOne(url:string,language:string,selectionDeadline:number):Promise<{body:string;ttlMs:number}> {
  const timeoutMs=Math.max(1,Math.min(PLAYBACK_FILE_MS,selectionDeadline-Date.now()-1500));
  const fetched=await (this.load?this.load(url,language,timeoutMs):fetchAndInspect(url,{...DEFAULT_FETCH_OPTIONS,timeoutMs,languageHint:language}));
  if(!fetched.verification.ok||!fetched.content){
   const v=fetched.verification;
   const error=new Error('Selected subtitle download failed');
   if(v.status!==null&&v.status>=400)throw Object.assign(error,{status:v.providerStatus??v.status,code:v.failureCode??'upstream_http',retryAt:v.retryAt});
   if(v.error==='AbortError'||v.error==='TimeoutError')error.name=v.error;
   else if(v.status!==null&&v.status>=200&&v.status<300)throw Object.assign(error,{code:'invalid_subtitle'});
   throw error;
  }
  return {body:fetched.content,ttlMs:3600000};
 }
 async download(id:string):Promise<SelectionResult|null> {
  const row=this.get(id);if(!row)return null;
  const saved=this.resolve(row.owner);if(!saved)return null;
  const config={...saved,...(row.video?{playbackVideo:row.video}:{})};
  const cached=this.timing.cached(config,row.extras,row.type,row.mediaId);
  const external=this.external?.peek(row.owner,row.extras,row.type,row.mediaId,cached?.reference);
  // A richer timing (audio timing given its extra windows) is a new check, not the cached answer of the poorer one.
  const key=id+(cached?'|ready|'+cached.reference.timeline.length:'|pending')+'|'+(external?.source??'no-english');
  const selectionDeadline=Date.now()+SELECTION_RESPONSE_MS;
  const json=await this.cache.getOrLoad(key,()=>this.work.run(async()=>{
   const preparation=cached?Promise.resolve(cached):this.timing.prepare(config,row.extras,row.type,row.mediaId);
   let selected:SelectionRecord&{shareable?:boolean}=row;
   if(row.sourceUrl){
    const loaded=JSON.parse(await this.downloads.getOrLoad(id,async()=>{
     // The picked file first, then the backups: a provider down (SubSource 502) still gets the viewer a subtitle.
     const urls=[row.sourceUrl!,...(row.backupUrls??[])];let failure:unknown;
     for(const url of urls){
      if(url!==urls[0]&&selectionDeadline-Date.now()<2500)break;
      try{const file=await this.loadOne(url,row.language,selectionDeadline);return {body:JSON.stringify({body:file.body,shareable:url===urls[0]?row.shareable===true:row.shareableBackups?.includes(url)===true}),ttlMs:file.ttlMs};}catch(error){failure=error;}
     }
     throw failure;
    })) as {body:string;shareable:boolean};
    selected={...row,original:loaded.body,shareable:loaded.shareable};
   }
   const prepared=await beforeDeadline(preparation,Math.min(selectionDeadline-1500,Date.now()+SELECTION_TIMING_MS),()=>({extras:row.extras,reference:null,status:'timeout' as const}));
   const reference=this.timing.cached(config,prepared.extras,row.type,row.mediaId)?.reference??prepared.reference;
   const fallback=rewriteSubtitle(selected.original,{...row.fallback,url:originalUrl});
   let result:SelectionResult={body:fallback,shareable:false,timingStatus:prepared.status==='timeout'?'timeout':'unconfirmed',offset:row.fallback.offset,rate:row.fallback.rate,cached:!!cached,referenceSource:reference?'embedded':'none'};
   const english=this.external?.peek(row.owner,prepared.extras,row.type,row.mediaId,reference??undefined)??external;
   if(config.verify&&(reference||english)){
    let needsMore=false;
    const check=(file:SelectionAlternative):SelectionResult=>({...checkFile(file),shareable:file.shareable===true});
    const checkFile=(file:SelectionAlternative):SelectionResult=>{
    const clean=rewriteSubtitle(file.original,{url:originalUrl,offset:0,rate:1,flags:row.fallback.flags});
    const inspected=inspectContent(Buffer.from(clean));
    const timingOptions={language:row.language,...(row.originalLanguage?{originalLanguage:row.originalLanguage}:{})};
    const primary=reference?withVideoTiming(inspected.verification,inspected.timeline,inspected.cues,reference,timingOptions):inspected.verification;
    const verification=withExternalTiming(primary,inspected.timeline,inspected.cues,reference??undefined,english);
    if(primary.speechNeedsMore===true)needsMore=true;
    const shift={offset:verification.offset??0,rate:verification.rate??1};
    let safe=timingReady(verification,config.autoShift);
    const referenceSource=verification.timingSource;
    // Step-wise drift (ad-break gaps): retime each stretch onto the video.
    if(verification.lineRetime===true){
     const plan=config.autoShift&&safe&&reference?lineRetimePlan(inspected.timeline,reference,{...timingOptions,...(inspected.cues?{cues:inspected.cues}:{}),...(verification.rate!==undefined?{rate:verification.rate}:{})}):null;
     const body=plan?retimeSubtitle(clean,plan):null;
     if(body)return {body,timingStatus:'corrected',agreement:verification.agreement,offset:0,rate:1,cached:!!cached,filename:file.filename,referenceSource:'embedded'};
     // The file drifts in steps; without a retimed body (no plan, ASS Dialogue
     // lines, repair disabled) the served file is not in sync.
     if(!(verification.withinSecond===true||verification.shiftVerified===true))return {body:clean,timingStatus:verification.differentCut?'mismatch':'unconfirmed',offset:0,rate:1,cached:!!cached,filename:file.filename,referenceSource:referenceSource==='embedded'||referenceSource==='hash'||referenceSource==='release'?referenceSource:'none'};
     safe=timingReady({...verification,lineRetime:undefined},config.autoShift);
    }
    const corrected=config.autoShift&&safe&&(verification.withinSecond!==true||verification.shiftImproves===true)&&isShiftSafeToApply(shift,verification.agreement,{...shift,agreement:verification.agreement??0,runnerUp:verification.runnerUp,differentCut:verification.differentCut,groupConsistent:verification.groupConsistent,maxMovement:verification.maxMovement})||(!!config.autoShift&&safe&&verification.shiftVerified===true);
    return {body:corrected?rewriteSubtitle(file.original,{...shift,url:originalUrl,flags:row.fallback.flags}):clean,timingStatus:safe?(corrected?'corrected':'confirmed'):partialTiming(verification)?'partial':verification.differentCut?'mismatch':'unconfirmed',agreement:safe?verification.agreement:undefined,offset:corrected?shift.offset:0,rate:corrected?shift.rate:1,cached:!!cached,filename:file.filename,referenceSource:referenceSource==='embedded'||referenceSource==='hash'||referenceSource==='release'?referenceSource:'none'};
    };
    result={...check(selected),attempts:1,fallbackUsed:false};
    if(result.timingStatus!=='confirmed'&&result.timingStatus!=='corrected'){
     for(const alternative of row.alternatives??[]){
      if(Date.now()>=selectionDeadline)break;
      if(canonicalLanguage(alternative.language)!==canonicalLanguage(row.language))continue;
      const next=check(alternative);result.attempts=(result.attempts??1)+1;
      if(next.timingStatus==='confirmed'||next.timingStatus==='corrected'){
       result={...next,attempts:result.attempts,fallbackUsed:true};break;
      }
     }
    }
    if(needsMore&&result.timingStatus!=='confirmed'&&result.timingStatus!=='corrected')this.timing.densifyAudio(config,prepared.extras,row.type,row.mediaId);
   }
   // A conclusive check teaches the next list of this video; a timeout or missing reference teaches nothing.
   if(row.sourceUrl&&selected.original&&(reference||english)&&result.timingStatus!=='timeout'){
    const misfit=result.fallbackUsed===true;
    if(misfit||result.timingStatus==='confirmed'||result.timingStatus==='corrected')this.rememberPick(row,subtitleContentHash(selected.original),misfit);
   }
   return {body:JSON.stringify(result),ttlMs:reference||english?3600000:1000};
  },{deadline:selectionDeadline}));
  return JSON.parse(json) as SelectionResult;
 }
}
