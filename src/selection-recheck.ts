import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {breathe} from './breathe.js';
import {readdirSync} from 'node:fs';
import type {Config} from './config.js';
import type {RequestExtras} from './types.js';
import {PrivateRecords} from './private-records.js';
import {SelectionStore} from './selection-store.js';
import {VideoTimingService} from './video-sync/service.js';
import {beforeDeadline} from './search-readiness.js';
import {SELECTION_RESPONSE_MS,SELECTION_TIMING_MS,PLAYBACK_FILE_MS} from './playback-budget.js';
import {rewriteSubtitle,type ShiftRequest} from './shift/route.js';
import {isFetchableUrl} from './net.js';
import {fetchAndInspect,DEFAULT_FETCH_OPTIONS,type Fetched,inspectContent,subtitleTextHash} from './verify/fetch.js';
import {timingReady,partialTiming} from './label/timing.js';
import {withVideoTimingPaced,lineRetimePlan} from './verify/video-timing.js';
import {retimeSubtitle} from './verify/line-retime.js';
import {planByWords} from './verify/word-timing.js';
import {isShiftSafeToApply} from './shift/rewrite.js';
import {ResponseCache} from './response-cache.js';
import {WorkLimiter} from './work-limit.js';
import {withExternalTiming,type ExternalTimingService} from './external-timing.js';
import type {TimingStatus} from './support-diagnostics.js';
import {subtitleFailure} from './subtitle-failure.js';
import {canonicalLanguage} from './languages.js';
import {fileAtFault} from './download-budget.js';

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
 /** The site charged for each quota-limited link among sourceUrl and backupUrls. */
 limitedSites?:Record<string,string>;
}
/** A link as stored: its texts (the picked file, then the alternatives) are kept apart, once each. */
interface StoredSelection extends Omit<SelectionInput,'original'|'alternatives'> {alternatives:Array<Omit<SelectionAlternative,'original'>>}
/** What a pick taught about one provider file for one video: its words (as the list-time textHash) and whether it
 *  fit the video (`misfit`: its own check failed and another file was served in its place). */
export interface PickedRow {hash:string;misfit:boolean}
/** One video of one title for one install; null when the app sent nothing that tells two videos apart. */
export function pickedVideoKey(owner:string,mediaId:string,extras:RequestExtras):string|null{
 const video=extras.videoHash?'h:'+extras.videoHash.toLowerCase():extras.filename?'f:'+extras.filename+'|'+(extras.videoSize??''):null;
 return video&&createHash('sha256').update(owner+'|'+mediaId+'|'+video).digest('hex');
}
const PICKED_TTL_MS=24*3600000,PICKED_VIDEOS=2000,PICKED_ROWS=60;
/** `shareable` describes the delivered body (picked file, backup or alternative), not the ticket. */
/** `moved`: seconds the timing check moved the served file by (most of any line), when it moved it. */
/** `closer`: the picked file fit loosely and a same-language file fit clearly closer; `wordTimed`: the picked file was
 *  timed by the words it shares with a file that synced. */
export interface SelectionResult {closer?:boolean;wordTimed?:boolean;moved?:number;body:string;shareable?:boolean;timingStatus:TimingStatus;agreement?:number;offset:number;rate:number;cached:boolean;filename?:string;fallbackUsed?:boolean;attempts?:number;referenceSource?:'embedded'|'hash'|'release'|'none'}
const originalUrl='https://selected.invalid/subtitle.srt';
/** Time left below which no further backup download starts when a checked file is in hand, and how long that file stands in. */
const SELECTION_HELD_MS=9000,HELD_TTL_MS=60000;
/** A picked file that syncs but starts fewer than LOOSE of its lines within NEAR seconds of the video's (or, timed by voices,
 *  meets fewer of them) is compared with the same-language files after it; one CLOSER takes its place (the idea of BttrSubs'
 *  closest subtitle). A synced translation still starts ~45-60% of its lines that close to an English track. */
const LOOSE=.45,CLOSER=.15,NEAR=.3;
function nearShare(starts:number[],track:number[]):number{
 const sorted=[...starts].sort((a,b)=>a-b);let j=0,hits=0;
 for(const t of sorted){while(j<track.length&&track[j]!<t-NEAR)j++;if(j<track.length&&Math.abs(track[j]!-t)<=NEAR)hits++;}
 return sorted.length?hits/sorted.length:0;
}
/** Encrypted, bounded tickets retain inspected bytes or a deferred provider URL across restarts. */
export class SelectionRecheck {
 private store:SelectionStore<StoredSelection>;
 private cache=new ResponseCache(100,16_000_000);
 private downloads=new ResponseCache(100,16_000_000);
 private work=new WorkLimiter(8,16);
 /** Picks per video, newest last: a reopened list merges rows that were the same file and drops rows that did not fit. */
 private picked=new Map<string,{expires:number;rows:Map<string,PickedRow>}>();
 /** Bumped per install + video whenever a pick teaches something new, so a cached list of that video is rebuilt. */
 private pickRevisions=new Map<string,number>();
 constructor(private timing:VideoTimingService,private resolve:(owner:string)=>Config|null,dir=process.env.CONFIG_DIR?join(process.env.CONFIG_DIR,'..','selection-recheck'):undefined,private external?:ExternalTimingService,private load?:(url:string,language:string,timeoutMs:number)=>Promise<Fetched>){
  this.store=new SelectionStore(dir);
  // Links from before the shared store (one file each, until 2026-12): moved over once, with the time they had left.
  const files=dir?readdirSync(dir).filter(f=>/^[\w-]{32}\.bin$/.test(f)):[];
  if(files.length){
   const old=new PrivateRecords<SelectionInput&{key:string;expires:number}>(dir);
   for(const id of files.map(f=>f.slice(0,-4))){
    try{const value=old.get(id);if(value&&value.expires>Date.now()&&typeof value.original==='string'){const {key,expires,...input}=value;this.save(key,input,expires,id);}}catch{/* An unreadable old link only means a fresh list. */}
    old.delete(id);
   }
  }
 }
 private save(key:string,input:SelectionInput,expires?:number,id?:string):string|undefined {
  const {original,alternatives=[],...rest}=input;
  return this.store.put(key,{...rest,alternatives:alternatives.map(({original:_text,...file})=>file)},[original,...alternatives.map(a=>a.original)],expires,id);
 }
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
  const limitedSites=Object.fromEntries(Object.entries(input.limitedSites??{}).filter(([url])=>url===input.sourceUrl||backupUrls.includes(url)));
  const {shareableBackups:_given,limitedSites:_sites,...rest}=input;
  input={...rest,alternatives,...(backupUrls.length?{backupUrls}:{}),...(shareableBackups.length?{shareableBackups}:{}),...(Object.keys(limitedSites).length?{limitedSites}:{})};
  const id=this.save(createHash('sha256').update(JSON.stringify(input)).digest('hex'),input);
  return id&&'/select/'+id+'.srt';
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
 private rememberPick(row:SelectionInput,hash:string,misfit:boolean){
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
 ownerOf(id:string):string|undefined {return this.store.value(id)?.owner;}
 get(id:string):SelectionInput|undefined {
  if(!/^[\w-]{32}$/.test(id))return;
  let link;try{link=this.store.get(id);}catch{return;}
  if(!link||!this.resolve(link.value.owner))return;
  const [original='',...texts]=link.texts;
  return {...link.value,original,alternatives:link.value.alternatives.map((file,i)=>({...file,original:texts[i]!}))};
 }
 /** One provider download for a pick: the file, or an error carrying the provider's status. */
 private async loadOne(url:string,language:string,selectionDeadline:number):Promise<{body:string;ttlMs:number}> {
  // The whole pick budget: a slow provider is raced by the backups after PLAYBACK_FILE_MS (download()), not dropped.
  const timeoutMs=Math.max(1,selectionDeadline-Date.now()-1500);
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
  const key=id+(cached?'|ready|'+cached.reference.timeline.length+(cached.reference.voiceChecked?'|'+cached.reference.voiceChecked:''):'|pending')+'|'+(external?.source??'no-english');
  const selectionDeadline=Date.now()+SELECTION_RESPONSE_MS;
  const json=await this.cache.getOrLoad(key,()=>this.work.run(async()=>{
   const preparation=cached?Promise.resolve(cached):this.timing.prepare(config,row.extras,row.type,row.mediaId);
   let selected:SelectionInput=row,picked=true,held=false;
   if(row.sourceUrl){
    const loaded=JSON.parse(await this.downloads.getOrLoad(id,async()=>{
     // The picked file first, then the backups: a provider down (SubSource 502) still gets the viewer a subtitle.
     const urls=[row.sourceUrl!,...(row.backupUrls??[])],held=row.alternatives?.[0];let failure:unknown;const failedSites=new Set<string>();
     // A download still running after PLAYBACK_FILE_MS is not dropped: the next file starts beside it and the first to
     // arrive wins (prod 2026-12-22/23: ~1,650 picks gave up on SubDL/OpenSubtitles/SubSource at 5 s, the download
     // itself went on and was stored, and 161 picks then failed outright).
     type Try={url:string;file?:{body:string;ttlMs:number};error?:unknown};
     const open=new Set<Promise<Try>>();
     const start=(url:string)=>{const p:Promise<Try>=this.loadOne(url,row.language,selectionDeadline).then(file=>({url,file}),error=>({url,error})).then(t=>{open.delete(p);return t;});open.add(p);};
     const settle=(t:Try)=>{failure=t.error;const site=row.limitedSites?.[t.url];if(site&&!fileAtFault(t.error as {status?:number;code?:string}))failedSites.add(site);};
     const waitFor=async(ms:number):Promise<Try|undefined>=>{
      const end=Date.now()+ms;
      while(open.size){
       const left=end-Date.now();if(left<=0)return;
       let timer:ReturnType<typeof setTimeout>|undefined;
       const t=await Promise.race([...open,new Promise<undefined>(resolve=>{timer=setTimeout(()=>resolve(undefined),left);})]);
       clearTimeout(timer);if(!t)return;
       if(t.file)return t;settle(t);
      }
     };
     const won=(t:Try)=>({body:JSON.stringify({body:t.file!.body,picked:t.url===urls[0],shareable:t.url===urls[0]?row.shareable===true:row.shareableBackups?.includes(t.url)===true}),ttlMs:t.file!.ttlMs});
     for(const url of urls){
      // A backup that spends a quota is not worth it when a checked file is in hand, or when its site just failed as a whole.
      const site=row.limitedSites?.[url];
      if(site&&url!==urls[0]&&(held||failedSites.has(site)))continue;
      // With a file already in hand, stop early: players give up on a link after about 15 s.
      if(url!==urls[0]&&selectionDeadline-Date.now()<(held?SELECTION_HELD_MS:2500))break;
      start(url);
      const hit=await waitFor(PLAYBACK_FILE_MS);if(hit)return won(hit);
     }
     // Downloads still running get the rest of the pick's time; with a checked file in hand, about 8 s in all.
     const late=await waitFor(selectionDeadline-Date.now()-(held?7000:1500));if(late)return won(late);
     if(open.size&&failure===undefined)failure=Object.assign(new Error('Selected subtitle download failed'),{name:'TimeoutError'});
     // Every download failed (OpenSubtitles 401, a provider down): a same-language file this list already checked
     // beats no subtitle. Kept a minute only, so a later pick gets the real file once the provider answers again.
     if(!held)throw failure;
     const {reason,providerStatus}=subtitleFailure(failure);
     console.warn(JSON.stringify({event:'selection_alternative_served',mediaId:row.mediaId,reason,...(providerStatus?{status:providerStatus}:{})}));
     return {body:JSON.stringify({body:held.original,picked:false,shareable:held.shareable===true,filename:held.filename}),ttlMs:HELD_TTL_MS};
    })) as {body:string;picked:boolean;shareable:boolean;filename?:string};
    selected={...row,original:loaded.body,shareable:loaded.shareable,...(loaded.filename?{filename:loaded.filename}:{})};
    picked=loaded.picked;held=loaded.filename!==undefined;
   }
   const prepared=await beforeDeadline(preparation,Math.min(selectionDeadline-1500,Date.now()+SELECTION_TIMING_MS),()=>({extras:row.extras,reference:null,status:'timeout' as const}));
   const reference=this.timing.cached(config,prepared.extras,row.type,row.mediaId)?.reference??prepared.reference;
   const fallback=rewriteSubtitle(selected.original,{...row.fallback,url:originalUrl});
   let result:SelectionResult={body:fallback,shareable:false,timingStatus:prepared.status==='timeout'?'timeout':'unconfirmed',offset:row.fallback.offset,rate:row.fallback.rate,cached:!!cached,referenceSource:reference?'embedded':'none'};
   const english=this.external?.peek(row.owner,prepared.extras,row.type,row.mediaId,reference??undefined)??external;
   if(config.verify&&(reference||english)){
    let needsMore=false;
    const check=async(file:SelectionAlternative):Promise<SelectionResult>=>{await breathe('pick_timing');return {...await checkFile(file),shareable:file.shareable===true};};
    const checkFile=async(file:SelectionAlternative):Promise<SelectionResult>=>{
    const clean=rewriteSubtitle(file.original,{url:originalUrl,offset:0,rate:1,flags:row.fallback.flags});
    const inspected=inspectContent(Buffer.from(clean));
    const timingOptions={language:row.language,...(row.originalLanguage?{originalLanguage:row.originalLanguage}:{})};
    const primary=reference?await withVideoTimingPaced('pick_timing',inspected.verification,inspected.timeline,inspected.cues,reference,timingOptions):inspected.verification;
    const verification=withExternalTiming(primary,inspected.timeline,inspected.cues,reference??undefined,english);
    if(primary.speechNeedsMore===true)needsMore=true;
    const shift={offset:verification.offset??0,rate:verification.rate??1};
    let safe=timingReady(verification,config.autoShift);
    const referenceSource=verification.timingSource;
    // Step-wise drift (ad-break gaps): retime each stretch onto the video.
    if(verification.lineRetime===true){
     const plan=config.autoShift&&safe&&reference?lineRetimePlan(inspected.timeline,reference,{...timingOptions,...(inspected.cues?{cues:inspected.cues}:{}),...(verification.rate!==undefined?{rate:verification.rate}:{})}):null;
     const body=plan?retimeSubtitle(clean,plan):null;
     if(body)return {body,timingStatus:'corrected',agreement:verification.agreement,offset:0,rate:1,cached:!!cached,filename:file.filename,referenceSource:'embedded',moved:Math.max(...plan!.segments.map(s=>Math.abs(s.delta)))};
     // The file drifts in steps; without a retimed body (no plan, ASS Dialogue
     // lines, repair disabled) the served file is not in sync.
     if(!(verification.withinSecond===true||verification.shiftVerified===true))return {body:clean,timingStatus:verification.differentCut?'mismatch':'unconfirmed',offset:0,rate:1,cached:!!cached,filename:file.filename,referenceSource:referenceSource==='embedded'||referenceSource==='hash'||referenceSource==='release'?referenceSource:'none'};
     safe=timingReady({...verification,lineRetime:undefined},config.autoShift);
    }
    const corrected=config.autoShift&&safe&&(verification.withinSecond!==true||verification.shiftImproves===true)&&isShiftSafeToApply(shift,verification.agreement,{...shift,agreement:verification.agreement??0,runnerUp:verification.runnerUp,differentCut:verification.differentCut,groupConsistent:verification.groupConsistent,maxMovement:verification.maxMovement})||(!!config.autoShift&&safe&&verification.shiftVerified===true);
    return {body:corrected?rewriteSubtitle(file.original,{...shift,url:originalUrl,flags:row.fallback.flags}):clean,timingStatus:safe?(corrected?'corrected':'confirmed'):partialTiming(verification)?'partial':verification.differentCut?'mismatch':'unconfirmed',agreement:safe?verification.agreement:undefined,offset:corrected?shift.offset:0,rate:corrected?shift.rate:1,cached:!!cached,filename:file.filename,referenceSource:referenceSource==='embedded'||referenceSource==='hash'||referenceSource==='release'?referenceSource:'none',...(corrected?{moved:verification.maxMovement??Math.abs(shift.offset)}:{})};
    };
    result={...await check(selected),attempts:1,fallbackUsed:false};
    const synced=(r:SelectionResult)=>r.timingStatus==='confirmed'||r.timingStatus==='corrected';
    const track=reference&&!reference.speech?[...reference.timeline].sort((a,b)=>a-b):undefined;
    const closeness=(r:SelectionResult)=>track?nearShare(inspectContent(Buffer.from(r.body)).timeline,track):r.agreement??0;
    const own=synced(result)&&reference&&!held?closeness(result):1;
    if(own<LOOSE){
     // Synced, but loosely: a same-language file that fits clearly closer is served instead.
     let best:{result:SelectionResult;closeness:number}|undefined;
     for(const alternative of row.alternatives??[]){
      if(Date.now()>=selectionDeadline)break;
      if(canonicalLanguage(alternative.language)!==canonicalLanguage(row.language))continue;
      const next=await check(alternative);result.attempts=(result.attempts??1)+1;
      if(!synced(next))continue;
      const near=closeness(next);
      if(near>=own+CLOSER&&near>(best?.closeness??0))best={result:next,closeness:near};
     }
     if(best){
      result={...best.result,attempts:result.attempts,fallbackUsed:true,closer:true};
      console.log(JSON.stringify({event:'selection_closer',mediaId:row.mediaId,picked:Math.round(own*100)/100,served:Math.round(best.closeness*100)/100,reference:track?'track':'voices'}));
     }
    }
    if(result.timingStatus!=='confirmed'&&result.timingStatus!=='corrected'){
     for(const alternative of row.alternatives??[]){
      if(Date.now()>=selectionDeadline)break;
      if(canonicalLanguage(alternative.language)!==canonicalLanguage(row.language))continue;
      const next=await check(alternative);result.attempts=(result.attempts??1)+1;
      if(next.timingStatus==='confirmed'||next.timingStatus==='corrected'){
       result={...next,attempts:result.attempts,fallbackUsed:true};break;
      }
     }
    }
    // The picked file did not sync but another file of its language did: the picked file is timed by the words they share
    // (another release of the same text, for another cut or frame rate), and served when that puts it on the synced one.
    if(result.fallbackUsed===true&&result.closer!==true&&!held&&synced(result)&&Date.now()<selectionDeadline){
     const clean=rewriteSubtitle(selected.original,{url:originalUrl,offset:0,rate:1,flags:row.fallback.flags});
     await breathe('pick_words');
     const plan=planByWords(clean,result.body),body=plan?retimeSubtitle(clean,plan):null;
     if(plan&&body){
      result={...result,body,timingStatus:plan.segments.every(s=>Math.abs(s.delta)<.05)&&(plan.rate??1)===1?'confirmed':'corrected',shareable:false,filename:selected.filename,fallbackUsed:false,wordTimed:true,offset:0,rate:1,moved:Math.max(...plan.segments.map(s=>Math.abs(s.delta)))};
      console.log(JSON.stringify({event:'selection_word_timed',mediaId:row.mediaId,steps:plan.segments.length,rate:plan.rate??1,matched:Math.round(plan.matched*100)/100,moved:Math.round(result.moved!*100)/100}));
     }else console.log(JSON.stringify({event:'selection_word_timing_skipped',mediaId:row.mediaId,reason:plan?'retime_failed':'no_plan'}));
    }
    if(needsMore&&result.timingStatus!=='confirmed'&&result.timingStatus!=='corrected')this.timing.densifyAudio(config,prepared.extras,row.type,row.mediaId);
    // Moved a second or more by the file's own tracks: those tracks are checked against the voices once (service checkTrack).
    if(reference&&!reference.speech&&!reference.voiceChecked&&result.referenceSource==='embedded'&&(result.moved??0)>=1)this.timing.checkTrack(config,prepared.extras,row.type,row.mediaId);
   }
   // A conclusive check teaches the next list of this video; a timeout or missing reference teaches nothing.
   if(row.sourceUrl&&picked&&selected.original&&(reference||english)&&result.timingStatus!=='timeout'){
    // A loose fit replaced by a closer one still fitted: it is not taught as a misfit.
    const misfit=result.fallbackUsed===true&&result.closer!==true;
    if(misfit||result.timingStatus==='confirmed'||result.timingStatus==='corrected')this.rememberPick(row,subtitleTextHash(selected.original),misfit);
   }
   if(held)result.fallbackUsed=true;
   return {body:JSON.stringify(result),ttlMs:!(reference||english)?1000:held?HELD_TTL_MS:3600000};
  },{deadline:selectionDeadline}));
  return JSON.parse(json) as SelectionResult;
 }
}
