import { ORACLE_LANGUAGES, pickOracle } from './ai/oracle.js';
import { spendsQuota } from './download-budget.js';
import {checkAISource,SourceMismatchError,NO_SOURCE_MESSAGE,markSourceBusy} from './ai/source-timing.js';
import {chooseSource,compareEnglishSources,scoreEnglishSource,CLEAN_SOURCE,type SourceCandidate,type SourceQuality} from './ai/source-quality.js';
import {readJsonBody} from './request-body.js';
import {ACTIVITY_PAGE_LIMIT,effectiveDailyLimit,queueLimit} from './runtime-settings.js';
import {beforeDeadline} from './search-readiness.js';
import { RecentPlayback } from './recent-playback.js';
import { bypassAppLimits } from './testing-limits.js';
import {SharedSyncLibrary,libraryBody} from './shared-sync.js';
import {subtitleDisposition} from './subtitle-filename.js';
import {embeddedText} from './video-sync/text.js';
import {normalizeSubtitle} from './shift/formats.js';
import {formatArabic} from './shift/arabic.js';
import {arabicRtl} from './shift/rtl.js';
/** Library and uploaded files are human Arabic: served as written, punctuation never moved. */
const asWritten=<T extends {punctuation?:boolean}|undefined>(arabic:T):T=>arabic?{...arabic,punctuation:false}:arabic;
import {SyncActivity} from './sync-activity.js';
import {PrivateRecords} from './private-records.js';
import {randomBytes,createHash} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {Config} from './config.js';
import type {RawSubtitle,RequestExtras} from './types.js';
import {ProviderHub} from './providers.js';
import {AISubtitleHTTP,failureCause} from './ai-http.js';
import {ProviderError} from './provider-error.js';
import type {WyzieFallback} from './wyzie-fallback.js';
import {AITranslationService} from './ai/service.js';
import {TVDBMetadata,enrichTVDBEpisodes} from './tvdb-metadata.js';
import {releaseTags} from './release-tags.js';
import {LibraryMetadata,type DiscoveryOptions} from './library-metadata.js';
import {fetchForRequest} from './upstream/fetch.js';
import {runPipeline} from './pipeline.js';
import {canonicalLanguage,displayLanguage,stremioLanguage} from './languages.js';
import {expandLangs} from './config.js';
import {parseRelease} from './parse/release.js';
import {isRemovedSubtitleSource} from './public-sources.js';
import {isTrustedSubtitleOrigin} from './source-priority.js';
import {parseAISubtitles,renderAISrt} from './ai/subtitles.js';
import {stripAds} from './shift/ads.js';
import {applyShift,removeExpiredCues,isShiftSafeToApply,MAX_APPLY_OFFSET_SECONDS} from './shift/rewrite.js';
import {parseShiftPath} from './shift/route.js';
import {withVideoTimingPaced} from './verify/video-timing.js';
import {parseCueIntervals} from './verify/groups.js';
import {isAmbiguous,parseTimeline} from './verify/cues.js';
import {VideoReader,videoHash,isPublicVideoUrl,isTorBoxVideo} from './video-sync/range.js';
import {VideoTimingService,videoFingerprint} from './video-sync/service.js';
import {WorkLimiter} from './work-limit.js';
import {join} from 'node:path';
import {SyncDailyBudget,DailySyncLimitError} from './sync-budget.js';
import {SubtitleRequests,SubtitleRequestError,requestTarget} from './subtitle-requests.js';
import type {RequestTarget} from './subtitle-requests.js';
import {requestedFilename,requestReleaseMatch,sameRequestedEpisode} from './request-matching.js';
import {TimingCache,timingCacheDir,timingKey,TIMING_CACHE_TTL} from './video-sync/cache.js';

/** How long the other English candidates may still take once the pipeline's own choice is in: clean, or not. */
const QUALITY_GRACE_CLEAN_MS=500,QUALITY_GRACE_MS=4000;
type LoadedSource={subtitle:string;trusted:boolean;timing?:{status:string;agreement?:number;offset:number;rate:number}};
type Source={owner:string;config:Config;raw:RawSubtitle;media:{id:string;type:string;title?:string};expires:number;body?:string;requestId?:string};
/** Show human-written Error messages; log and replace anything else so internals never reach the browser. */
function publicError(error:unknown):string{
 const message=error instanceof Error?error.message:'';
 if(error instanceof ProviderError){
  console.warn(JSON.stringify({event:'workflow_request_failed',error:'ProviderError',provider:error.provider,status:error.status,code:error.code}));
  return providerErrorMessage(error);
 }
 if(error instanceof Error&&error.constructor===Error&&!(error as NodeJS.ErrnoException).code&&message.length<=300&&!/https?:\/\/|[\\/][\w.-]+[\\/]|\b(?:undefined|null|NaN)\b/.test(message))return message;
 console.warn(JSON.stringify({event:'workflow_request_failed',error:error instanceof Error?error.name:typeof error,cause:failureCause(error)}));
 return 'Request failed; try again';
}
const PROVIDER_NAMES:Record<string,string>={'opensubtitles-api':'OpenSubtitles',subdl:'SubDL',subsource:'SubSource'};
/** A subtitle site's refusal, told plainly: whose limit or key it was and what to do instead. */
export function providerErrorMessage(error:ProviderError):string{
 const name=PROVIDER_NAMES[error.provider??'']??(error.provider?.startsWith('wyzie')?'Wyzie':'The subtitle site');
 const until=error.retryAt&&error.retryAt>Date.now()?` until ${new Date(error.retryAt).toISOString().slice(11,16)} UTC`:'';
 if(error.code==='download_quota'||error.code==='local_daily_limit')return `${name}: your daily download limit is used up${until}. Pick a result from another source, or try again later.`;
 if(error.status===429)return `${name} is getting too many requests right now. Wait a minute, or pick a result from another source.`;
 if(error.status===401||error.status===403)return `${name} rejected your API key or login. Check it in Setup, or pick a result from another source.`;
 if(error.status===404||error.status===410)return `${name} no longer has this subtitle. Pick a result from another source.`;
 if(error.status===406)return `${name} refused this download (it may be your daily limit). Pick a result from another source.`;
 if(error.status>=500)return `${name} could not send this subtitle right now (HTTP ${error.status}). Try again, or pick a result from another source.`;
 return `${name} refused this download (HTTP ${error.status}). Pick a result from another source.`;
}
const EMBEDDED_DAILY_BYTES=2*1024**3;
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
type SyncedResult={body:string;corrected:boolean;agreement:number;offset:number;rate:number};
/** The language an install's AI translates into (Arabic for the site's own pages without an install). */
const targetOf=(config?:Config|null)=>canonicalLanguage(config?.ai?.targetLanguage??config?.langPref?.[0]??'ar');
export class MediaWorkflow {
 private recent:RecentPlayback;
 private timing:VideoTimingService;
 private readLocal?: (url:string,timeoutMs:number)=>Promise<string|undefined>;
 private isStored?: (url:string)=>Promise<boolean>;
 /** `metadata` serves install holders (queue, requests, activity); `browseMetadata` serves the anonymous browse routes, so
  *  anonymous traffic cannot use up the install holders' metadata lookups. */
 private metadata:LibraryMetadata;private browseMetadata:LibraryMetadata;private service:AITranslationService;private tvdb:TVDBMetadata;private requests:SubtitleRequests;
 private wyzieFallback?:WyzieFallback;
 private sources=new Map<string,Source>();private files=new Map<string,{owner:string;body:string;expires:number}>();private work=new WorkLimiter(10,6);private syncBudget:SyncDailyBudget;
 private feedback:PrivateRecords<{owner:string;subtitleId:string;kind:string;message:string;createdAt:number}>;
 private syncLibrary:SharedSyncLibrary;private syncActivity:SyncActivity;private synced:TimingCache<SyncedResult>;private timingDir?:string;
 constructor(private base:Config,private providers:ProviderHub,private ai:AISubtitleHTTP,private resolve:(owner:string)=>Config|null,options:{isStored?:(url:string)=>Promise<boolean>;readLocal?:(url:string,timeoutMs:number)=>Promise<string|undefined>;recent?:RecentPlayback;metadata?:LibraryMetadata;service?:AITranslationService;tvdb?:TVDBMetadata;syncBudgetDir?:string;requestsDir?:string;timingCacheDir?:string;syncLibrary?:SharedSyncLibrary;wyzieFallback?:WyzieFallback;browseMetadata?:LibraryMetadata}={}){
  this.readLocal=options.readLocal;this.isStored=options.isStored;
  this.wyzieFallback=options.wyzieFallback;
  this.recent=options.recent??new RecentPlayback(options.syncBudgetDir?join(options.syncBudgetDir,'..','recent-playback'):undefined);
  this.syncLibrary=options.syncLibrary??new SharedSyncLibrary(options.syncBudgetDir?join(options.syncBudgetDir,'..','shared-sync'):undefined);
  const state=process.env.CONFIG_DIR?join(process.env.CONFIG_DIR,'..','feedback'):options.requestsDir?join(options.requestsDir,'feedback'):undefined;this.feedback=new PrivateRecords(state);
  this.metadata=options.metadata??new LibraryMetadata();this.browseMetadata=options.browseMetadata??(options.metadata?options.metadata:new LibraryMetadata());this.tvdb=options.tvdb??new TVDBMetadata();this.service=options.service??new AITranslationService({cacheDir:process.env.AI_CACHE_DIR??'./data/ai-subtitles'});
  this.ai.setQueueResolver((config,target)=>this.queueSource(config,target));
  this.ai.setOracleResolver?.((config,target)=>this.oracleSource(config,target));
  this.ai.setVoiceResolver?.((config,target)=>this.timing.voiceTrack(config,target.extras??{},target.type,target.mediaId));
  this.syncActivity=new SyncActivity(join(options.syncBudgetDir??join(process.env.CONFIG_DIR??'./data/configs','..','sync-usage'),'..','sync-activity'),id=>this.syncLibrary.get(id,{pending:true})?.body);
  this.syncBudget=new SyncDailyBudget(options.syncBudgetDir??join(process.env.CONFIG_DIR??'./data/configs','..','sync-usage'));
  this.requests=new SubtitleRequests(options.requestsDir??join(process.env.CONFIG_DIR??'./data/configs','..','subtitle-requests'));
  this.ai.setRequestCompletionHandler((owner,id,artifact,allowClosest)=>{this.requests.fulfill(owner,id,artifact,allowClosest);});
  // A newly shared translation may close open requests; reconcile off the request path.
  this.ai.setArtifactListener?.(()=>{setImmediate(()=>void this.reconcileRequests().catch(()=>console.warn(JSON.stringify({event:'request_reconciliation_failed'}))));});
  this.timingDir=options.timingCacheDir??timingCacheDir()??(options.syncBudgetDir?join(options.syncBudgetDir,'..','video-timing'):undefined);
  this.timing=new VideoTimingService({cacheDir:this.timingDir});
  this.synced=new TimingCache(undefined,(value:unknown):value is SyncedResult=>{const v=value as SyncedResult;return !!v&&typeof v.body==='string'&&Buffer.byteLength(v.body)<=2_000_000&&typeof v.corrected==='boolean'&&[v.agreement,v.offset,v.rate].every(Number.isFinite)&&v.rate>0;});
 }
 adminInvalidateSync(key:string){this.synced.delete(key);}
 // Display formatting may differ from the cached body. Moderation must not
 // republish a removed result through another formatting variant.
 adminInvalidateSyncBody(_body:string){this.synced.deleteMatching(()=>true);}
 adminSyncRows(){return this.syncActivity.adminRows();}
 adminRemoveSync(id:string){const body=this.syncActivity.adminRemove(id);if(body===undefined)return false;this.adminInvalidateSyncBody(body);return true;}
 private send(req:IncomingMessage,res:ServerResponse,status:number,body:unknown,type='application/json'){
  res.writeHead(status,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});res.end(req.method==='HEAD'?undefined:typeof body==='string'?body:JSON.stringify(body));
 }
 private body(req:IncomingMessage):Promise<any>{return readJsonBody(req,1_100_000);}
 /** Video bytes one installation may read per UTC day through pasted links. */
 private embeddedBytes=new Map<string,{day:string;bytes:number}>();
 private embeddedBytesLeft(owner:string){const day=new Date().toISOString().slice(0,10),row=this.embeddedBytes.get(owner);return EMBEDDED_DAILY_BYTES-(row?.day===day?row.bytes:0);}
 private chargeEmbeddedBytes(owner:string,bytes:number){const day=new Date().toISOString().slice(0,10),row=this.embeddedBytes.get(owner);this.embeddedBytes.delete(owner);this.embeddedBytes.set(owner,{day,bytes:(row?.day===day?row.bytes:0)+bytes});while(this.embeddedBytes.size>5000)this.embeddedBytes.delete(this.embeddedBytes.keys().next().value!);}
 private reconciled='';
 /** Close open requests a shared translation now answers; runs only when the catalog or requests changed. */
 private async reconcileRequests(){
  const stamp=()=>this.service.publicRevision()+'|'+this.requests.list('public').map(r=>r.id).join(',');
  if(stamp()===this.reconciled)return;
  const available=new Map<string,Awaited<ReturnType<AITranslationService['publicForMedia']>>>();
  for(const request of this.requests.list('public')){
   const key=request.type+':'+request.mediaId;
   if(!available.has(key))available.set(key,await this.service.publicForMedia(request.mediaId,request.type));
   const completed=available.get(key)!;
   const matches=completed.filter(item=>(item.targetLanguage||'ar')===request.language&&sameRequestedEpisode(request,item.metadata.release||item.metadata.title||''));
   matches.sort((a,b)=>requestReleaseMatch(request,b.metadata.release||b.metadata.title||'').score-requestReleaseMatch(request,a.metadata.release||a.metadata.title||'').score);
   for(const artifact of matches){try{this.requests.fulfillAvailable(request.id,artifact);break;}catch(error){if(!(error instanceof SubtitleRequestError)||error.code!=='subtitle_mismatch')throw error;}}
  }
  this.reconciled=stamp();
 }
 private async load(source:Source){if(!this.resolve(source.owner)||source.expires<Date.now())throw Error('Search again to refresh subtitle results');return source.body??=await this.ai.sourceContent(source.raw.url,source.config);}
 /** A Spanish, Portuguese, Russian or Polish subtitle of the title (in that order), for the AI's gender and number hints
  *  (ai/oracle.ts). One search across those languages, first human file that downloads; nothing on any failure. */
 // Hint files for AI gender hints, in ORACLE_LANGUAGES order (Hebrew first). The AI service uses the first two that line up
 // with the source, so the search ends there (2026-12-22: 188 jobs downloaded 547 files). Free and stored files first, up to
 // two per language and five in all; files that spend a provider quota only when no free one lines up, at most two.
 private async oracleSource(config:Config,target:{mediaId:string;type:'movie'|'series';extras?:RequestExtras;source?:string}):Promise<Array<{language:string;subtitle:string}>|undefined>{
  const deadline=Date.now()+20000,extras=target.extras??{};
  const c={...config,ai:undefined,langPref:expandLangs([...ORACLE_LANGUAGES]),dropOtherLangs:true,communityToken:undefined as undefined,subtitlecat:false,maxResults:20,searchDeadlineMs:12000};
  const params=Object.entries(extras).filter(([,value])=>value!==undefined).map(([key,value])=>encodeURIComponent(key)+'='+encodeURIComponent(String(value))).join('&');
  const path='/subtitles/'+target.type+'/'+target.mediaId+(params?'/'+params:'')+'.json';
  const [merged,direct]=await this.searchSources(c,target.type,target.mediaId,extras,path,Date.now()+12000);
  const rank=(lang:string)=>ORACLE_LANGUAGES.indexOf(canonicalLanguage(lang) as typeof ORACLE_LANGUAGES[number]);
  const seen=new Set<string>();
  const found=[...direct.subtitles,...merged.subtitles].filter(s=>rank(s.lang)>=0&&!s.machineTranslated&&!seen.has(s.url)&&!!seen.add(s.url)).sort((a,b)=>rank(a.lang)-rank(b.lang));
  const costly=await this.costlyRows(found);
  const best=(list:RawSubtitle[])=>{const perLanguage=new Map<number,number>();return list.filter(s=>{const r=rank(s.lang),n=perLanguage.get(r)??0;perLanguage.set(r,n+1);return n<2;}).slice(0,5);};
  const free=best(found.filter(s=>!costly.has(s))),paid=best(found.filter(s=>costly.has(s)));
  const parse=(text:string)=>parseAISubtitles(normalizeSubtitle(text));
  let cues:ReturnType<typeof parse>|undefined;try{cues=target.source?parse(target.source):undefined;}catch{/* Without the source every readable file counts. */}
  const out:Array<{language:string;subtitle:string}>=[];let tried=0,limited=0;
  const usable=()=>{out.sort((a,b)=>rank(a.language)-rank(b.language));return cues?pickOracle(cues,out,parse)?.used?.length??0:out.length;};
  const take=async(row:RawSubtitle)=>{
   tried++;
   const body=await beforeDeadline(this.ai.sourceContent(row.url,c).catch(()=>null),Math.min(deadline,Date.now()+8000),()=>null);
   if(body===null)return;
   try{const subtitle=normalizeSubtitle(body);if(parseAISubtitles(subtitle).length>=10)out.push({language:canonicalLanguage(row.lang),subtitle});}catch{}
  };
  for(const row of free){if(Date.now()>=deadline||usable()>=2)break;await take(row);}
  for(const row of paid){if(Date.now()>=deadline||limited>=2||usable()>=1)break;limited++;await take(row);}
  console.log(JSON.stringify({event:'ai_oracle_source',mediaId:target.mediaId,languages:out.map(o=>o.language),rows:free.length+paid.length,tried,limited}));
  return out.length?out:undefined;
 }
 /** The rows whose download would spend a provider quota: from a limited site and not already held here. */
 private async costlyRows(rows:RawSubtitle[]):Promise<Set<RawSubtitle>>{
  const costly=new Set<RawSubtitle>();
  await Promise.all(rows.filter(spendsQuota).map(async row=>{if(!await this.isStored?.(row.url).catch(()=>false))costly.add(row);}));
  return costly;
 }
 private searchSources(config:Config,type:string,id:string,extras:RequestExtras,path:string,deadline:number){
  return Promise.all([
   beforeDeadline(fetchForRequest(config.upstreamBases,path,config.searchDeadlineMs,undefined,undefined,deadline),deadline,()=>({subtitles:[],ok:[],failed:config.upstreamBases.map(base=>({base,error:'Search timed out'})),resolvedPath:null})),
   beforeDeadline(this.providers.search({...config,searchDeadlineAt:deadline},type,id,extras),deadline,()=>({subtitles:[],errors:['Source search timed out']})),
  ]);
 }
 private clean(){for(const [id,s] of this.sources)if(s.expires<Date.now())this.sources.delete(id);while(this.sources.size>1500)this.sources.delete(this.sources.keys().next().value!);for(const [id,f]of this.files)if(f.expires<Date.now())this.files.delete(id);while(this.files.size>50)this.files.delete(this.files.keys().next().value!);}
 /** The best source subtitle for a queued translation, with whether our own adapters produced it. */
 private async queueSource(config:Config,target:{mediaId:string;type:'movie'|'series';extras?:RequestExtras}):Promise<{subtitle:string;trusted:boolean;timing?:{status:string;agreement?:number;offset:number;rate:number}}>{
  const deadline=Date.now()+45000;
  const extras=target.extras??{};
  const timing=(extras.videoHash||extras.filename)?this.timing.prepare(config,extras,target.type,target.mediaId):Promise.resolve(null);
  const media=await beforeDeadline(this.metadata.resolve({mediaId:target.mediaId.split(':')[0],mediaType:target.type},'en').catch(()=>null),Math.min(deadline,Date.now()+5000),()=>null);
  const preferred=['en',media?.originalLanguage].filter((v):v is string=>!!v&&canonicalLanguage(v)!==targetOf(config)).filter((v,i,all)=>all.findIndex(other=>canonicalLanguage(other)===canonicalLanguage(v))===i);
  const searchOrder=[...preferred,''];
  let mismatched=0,unanswered=false,unaligned:{subtitle:string;trusted:boolean}|undefined;
  const parts=target.mediaId.split(':');
  for(const language of searchOrder){
   if(Date.now()>=deadline)break;
   const phaseDeadline=Math.min(deadline,Date.now()+12000);
   const c={...config,langPref:language?expandLangs([language]):[],dropOtherLangs:!!language,communityToken:undefined as undefined,subtitlecat:false,maxResults:12,searchDeadlineMs:Math.max(1,phaseDeadline-Date.now())};
   const base='/subtitles/'+target.type+'/'+target.mediaId;
   const params=Object.entries({...extras,...(language?{langs:stremioLanguage(language)}:{})}).filter(([,value])=>value!==undefined).map(([key,value])=>encodeURIComponent(key)+'='+encodeURIComponent(String(value))).join('&');
   const path=base+(params?'/'+params:'')+'.json';
   const [merged,direct]=await this.searchSources(c,target.type,target.mediaId,extras,path,phaseDeadline);
   if(merged.failed.length||direct.errors.length)unanswered=true;
   const sources=[...merged.subtitles,...direct.subtitles].filter(s=>(!language||canonicalLanguage(s.lang)===canonicalLanguage(language))&&canonicalLanguage(s.lang)!==targetOf(config)&&!s.machineTranslated&&!/community/i.test(s.source||s.upstream||''));
   if(!sources.length)continue;
   const prepared=await beforeDeadline(timing,Math.min(deadline-3000,Date.now()+10000),()=>null);
   // A ranking slower than one language pass gives way to the remaining passes instead of using up the whole search.
   const ranked=await beforeDeadline(runPipeline(sources,extras,{...c,playbackDeadlineAt:deadline},{readLocal:this.readLocal,isStored:this.isStored,...(prepared?.reference?{timingReference:prepared.reference}:{}),...(parts.length===3?{season:Number(parts[1]),episode:Number(parts[2])}:{})}),Math.min(deadline,Date.now()+12000),()=>null);
   if(!ranked){console.warn(JSON.stringify({event:'ai_source_ranking_timeout',mediaId:target.mediaId,language:language||'any'}));continue;}
   const load=async(row:RawSubtitle,timeout:number):Promise<LoadedSource|undefined>=>{try{const body=await beforeDeadline(this.ai.sourceContent(row.url,c),Math.min(deadline,Date.now()+timeout),()=>null);if(body===null)return;const content=normalizeSubtitle(body);parseAISubtitles(content);
    // Another film or cut: try the next candidate rather than translate the wrong dialogue.
    const found={subtitle:content,trusted:isTrustedSubtitleOrigin({origin:ranked.origins?.[row.url]})};
    if(!prepared?.reference)return found;
    const checked=await checkAISource(content,prepared.reference),status=checked.status;
    if(status==='mismatch'){mismatched++;console.log(JSON.stringify({event:'ai_source_skipped',mediaId:target.mediaId,reason:'timing_mismatch'}));return;}
    // Prefer a candidate that lines up with the video, handed over aligned (the job does not check it again); an
    // unaligned one is kept only as the fallback.
    return status==='confirmed'||status==='corrected'?{...found,subtitle:checked.body,timing:{status,agreement:checked.agreement,offset:checked.offset,rate:checked.rate}}:found;
   }catch(error){console.warn(JSON.stringify({event:'ai_source_candidate_failed',mediaId:target.mediaId,...(error instanceof ProviderError?{provider:error.provider,status:error.status}:{}),cause:failureCause(error)}));return;}};
   // A ranked row may be a cleaned or shifted link: what it costs is told by the source row behind it.
   const behind=new Map(sources.map(s=>[s.url,s]));
   const originals=ranked.subtitles.map(row=>{let inner;try{inner=parseShiftPath(new URL(row.url).pathname)?.url;}catch{}return behind.get(row.url)??behind.get(inner??'');});
   const costlySources=await this.costlyRows(originals.filter((s):s is RawSubtitle=>!!s));
   const costly=new Set<RawSubtitle>(ranked.subtitles.filter((_,i)=>originals[i]&&costlySources.has(originals[i]!)));
   if(language&&canonicalLanguage(language)==='en'){
    const chosen=await this.bestWritten(ranked.subtitles,load,{mediaId:target.mediaId,deadline,timed:!!prepared?.reference,costly});
    // With nothing to check the timing against, the choice is final, as it is for the other languages below.
    if(chosen&&(chosen.timing||!prepared?.reference))return chosen;
    unaligned??=chosen;
   }else for(const row of ranked.subtitles.slice(0,3).sort((a,b)=>Number(costly.has(a))-Number(costly.has(b)))){
    if(Date.now()>=deadline)break;
    const found=await load(row,12000);if(!found)continue;
    if(found.timing||!prepared?.reference)return found;
    unaligned??=found;
   }
   if(unaligned)return unaligned;
  }
  if(mismatched)throw new SourceMismatchError();
  throw unanswered?markSourceBusy(Error(NO_SOURCE_MESSAGE)):Error(NO_SOURCE_MESSAGE);
 }
 /** The best-written of the top English candidates, among those that fit the video equally well. They load together, so
  *  a slow or dead first file costs no extra time; once one is good enough the others only get a moment to arrive.
  *  Files that spend a provider quota wait: they are loaded one by one, only while no free file is good enough. */
 private async bestWritten(rows:RawSubtitle[],load:(row:RawSubtitle,timeout:number)=>Promise<LoadedSource|undefined>,{mediaId,deadline,timed,costly}:{mediaId:string;deadline:number;timed:boolean;costly:ReadonlySet<RawSubtitle>}):Promise<LoadedSource|undefined>{
  const ready:Array<SourceCandidate&{source:LoadedSource}>=[],started=new Set<number>(),settled=new Set<number>();let closed=false;
  const wave=(ranks:number[],timeout:number)=>new Promise<void>(resolve=>{
   let left=ranks.length,timer:ReturnType<typeof setTimeout>|undefined,graceEnd=Infinity;
   const finish=()=>{clearTimeout(timer);resolve();};if(!left){finish();return;}
   for(const rank of ranks)started.add(rank);
   for(const rank of ranks)void load(rows[rank]!,timeout).then(source=>{
    if(closed)return;
    settled.add(rank);left--;
    if(source)ready.push({rank,source,aligned:!!source.timing,agreement:source.timing?.agreement,quality:scoreEnglishSource(source.subtitle)});
    if(!left){finish();return;}
    // Today's choice is known once every better-ranked file has answered; only a better-written one is still worth waiting for.
    const first=ready.filter(x=>(x.aligned||!timed)&&[...started].every(r=>r>=x.rank||settled.has(r)));
    if(!first.length)return;
    const end=Date.now()+(first.some(x=>x.quality.score>=CLEAN_SOURCE)?QUALITY_GRACE_CLEAN_MS:QUALITY_GRACE_MS);
    if(end<graceEnd){graceEnd=end;clearTimeout(timer);timer=setTimeout(finish,end-Date.now());}
   }).catch(()=>{if(!left)finish();});
  });
  const choose=()=>{
   // Only files on the video's clock can be laid side by side.
   const aligned=ready.filter(x=>x.aligned),compared:SourceQuality[]=aligned.length>1?compareEnglishSources(aligned.map(x=>x.source.subtitle)):[];
   const scored=ready.map(x=>{const quality=compared[aligned.indexOf(x)];return quality?{...x,quality}:x;}).sort((a,b)=>a.rank-b.rank);
   return {scored,chosen:chooseSource(scored)};
  };
  const ranks=rows.map((_,i)=>i),limited=ranks.filter(i=>costly.has(rows[i]!)).slice(0,3);
  // Free files from further down may belong to another release: with limited files about, only the first five rows count.
  const free=ranks.filter(i=>!costly.has(rows[i]!)&&(!limited.length||i<5));
  await wave(free.slice(0,3),12000);let {scored,chosen}=choose();
  // Every good file may sit just below the first three. Two more downloads only when the best so far is poor.
  if(chosen?.aligned&&chosen.quality.score<CLEAN_SOURCE&&free.length>3&&deadline-Date.now()>10000){await wave(free.slice(3,5),6000);({scored,chosen}=choose());}
  for(const rank of limited){
   if(chosen&&(((chosen.aligned||!timed)&&chosen.quality.score>=CLEAN_SOURCE)||deadline-Date.now()<=10000)||Date.now()>=deadline)break;
   await wave([rank],chosen?6000:12000);({scored,chosen}=choose());
  }
  closed=true;
  if(chosen)console.log(JSON.stringify({event:'ai_source_quality',mediaId,chosen:chosen.rank,limited:limited.filter(i=>started.has(i)).length,aligned:chosen.aligned,candidates:scored.map(x=>({rank:x.rank,aligned:x.aligned,score:x.quality.score,issues:x.quality.issues}))}));
  return chosen?.source;
 }
 private async subtitleInput(owner:string,config:Config,body:any){return (await this.subtitleSource(owner,config,body)).content;}
 /** The subtitle to sync and whether it may be shared: our own human provider rows and library files are.
  *  AI translations (public or Wyzie), addon rows, embedded text and raw uploads are not: the library holds human files only. */
 private async subtitleSource(owner:string,config:Config,body:any):Promise<{content:string;trusted:boolean;mediaId?:string}>{if(body.subtitleId){const id=String(body.subtitleId);if(id.startsWith('sync:')){const file=this.syncLibrary.get(id.slice(5));if(!file)throw Error('Subtitle not found');return {content:libraryBody(file.body),trusted:true,mediaId:file.mediaId};}if(id.startsWith('wyzie:')){const content=await this.wyzieFallback?.downloadOwned(owner,id.slice(6));if(!content)throw Error('Subtitle not found');return {content,trusted:false};}const item=await this.service.lookup(id);if(!item||(!item.public&&item.scopeHash!==digest(digest('subsyncer-install:'+owner))))throw Error('Subtitle not found');return {content:item.srt,trusted:false,...(item.metadata.mediaId?{mediaId:String(item.metadata.mediaId)}:{})};}if(body.sourceToken){const source=this.sources.get(body.sourceToken);if(!source||source.owner!==owner)throw Error('Search again to refresh subtitle results');return {content:normalizeSubtitle(await this.load(source)),trusted:isTrustedSubtitleOrigin(source.raw)&&source.raw.machineTranslated!==true&&source.raw.sharedAi!==true&&source.raw.source!=='Embedded text',mediaId:source.media.id};}const content=normalizeSubtitle(String(body.subtitle||''));parseAISubtitles(content);return {content,trusted:false};}
 /** `ip` is the client address; queued AI jobs record it for the per-address queue cap. */
 async handle(req:IncomingMessage,res:ServerResponse,url:URL,ip?:string):Promise<boolean>{
  void ip;
  const publicDownload=/^\/sync\/download\/([a-f0-9]{64})\.srt$/.exec(url.pathname);
  if(publicDownload){if(!['GET','HEAD'].includes(req.method||'')){this.send(req,res,405,{err:'Method not allowed'});return true;}const file=this.syncLibrary.get(publicDownload[1]!);if(!file){this.send(req,res,404,{err:'Subtitle not found'});return true;}res.setHeader('Access-Control-Allow-Origin','*');res.setHeader('Content-Disposition',subtitleDisposition(file.release));this.send(req,res,200,arabicRtl(formatArabic(libraryBody(file.body),asWritten(this.base.arabic))),'application/x-subrip');return true;}
  const match=/^(?:\/u\/([\w-]{32}))?\/api\/subtitles\/(recent|search|sync-latest|discover|recommendations|person|requests|request-action|series-order|episodes|versions|preview|sources|source-preview|translate-source|sync|synced|usage|provider-usage|manual-sync|embedded|queue|report|inbox|activity)$/.exec(url.pathname);
  if(!match)return false;const owner=match[1]||'',action=match[2]!,config=owner?this.resolve(owner):null;this.clean();
  if(owner&&!config){this.send(req,res,404,{err:'Setup not found'});return true;}
  const mutate=['translate-source','sync','request-action','manual-sync','embedded','queue','report'].includes(action)||(action==='requests'&&req.method==='POST');
  if(req.method!==(mutate?'POST':'GET')&&!(req.method==='HEAD'&&!mutate)){this.send(req,res,405,{err:'Method not allowed'});return true;}
  if(mutate&&this.base.trustAuthProxy&&!req.headers['remote-user']){this.send(req,res,401,{err:'Sign in first'});return true;}
  if(mutate&&req.headers.origin&&!([this.base.publicUrl,'http://'+req.headers.host,'https://'+req.headers.host].includes(req.headers.origin))){this.send(req,res,403,{err:'Invalid origin'});return true;}
  const locale=url.searchParams.has('locale')?(url.searchParams.get('locale')==='ar'?'ar':'en'):(config?.resultLocale==='ar'?'ar':'en');
  try{
   if(action==='sync-latest'){const type=url.searchParams.get('type')==='series'?'series':'movie';const items=await Promise.all(this.syncLibrary.latest(type,url.searchParams.get('limit')==='12'?12:6).map(async f=>({id:'sync:'+f.id,title:f.mediaId,mediaId:f.mediaId,mediaType:f.mediaType,release:f.release,quality:f.quality,source:f.sourceQuality,createdAt:f.createdAt,versionCount:f.versionCount,media:await this.browseMetadata.resolve({mediaId:f.mediaId.split(':')[0],mediaType:f.mediaType},locale).catch(()=>null),downloadUrl:'/sync/download/'+f.id+'.srt'})));this.send(req,res,200,{items});return true;}
   if(action==='activity'){if(!config)throw Error('Open Setup first');const sync=await Promise.all(this.syncActivity.items(owner).sort((a,b)=>b.createdAt-a.createdAt).slice(0,ACTIVITY_PAGE_LIMIT).map(async job=>{const media=job.mediaId?await this.metadata.resolve({mediaId:job.mediaId.split(':')[0],mediaType:job.mediaType},locale).catch(()=>null):null;return{...job,title:media?.title??job.mediaId};}));const translations=(await this.ai.localizedActivity(owner,locale)).map(job=>({...job,kind:'translation'}));this.send(req,res,200,{items:[...translations,...sync].sort((a,b)=>(b.createdAt??0)-(a.createdAt??0)).slice(0,ACTIVITY_PAGE_LIMIT)});return true;}
   if(action==='recent'){if(!config){this.send(req,res,428,{err:'Open Setup first'});return true;}this.send(req,res,200,await this.recent.list(owner,config,this.metadata,locale));return true;}
   if(action==='usage'){if(!config)throw Error('Open Setup first');this.send(req,res,200,{ai:this.ai.usage(owner,config),sync:this.syncBudget.status(owner),limits:{queue:queueLimit()}});return true;}
   if(action==='provider-usage'){if(!config)throw Error('Open Setup first');const [provider,sources]=await Promise.all([this.ai.providerUsage(config),this.providers.usage(config)]);this.send(req,res,200,{provider,sources});return true;}
   if(action==='inbox'){if(!config)throw Error('Open Setup first');const items=await Promise.all(this.requests.inbox(owner).map(async row=>{const media=await this.metadata.resolve({mediaId:row.mediaId.split(':')[0],mediaType:row.type},locale).catch(()=>null);return{...row,title:media?.title??row.title,poster:media?.poster??row.poster};}));this.send(req,res,200,{items});return true;}
   if(action==='report'){if(!config)throw Error('Open Setup first');const body=await this.body(req),item=await this.service.lookup(String(body.id));if(!item||(!item.public&&item.scopeHash!==digest(digest('subsyncer-install:'+owner))))throw Error('Subtitle not found');if(!['translation','timing','episode'].includes(body.kind)||typeof body.message!=='string'||body.message.length>1000)throw Error('Choose a valid problem and a note under 1000 characters');this.feedback.put(digest(owner+':'+item.id+':'+body.kind),{owner,subtitleId:item.id,kind:body.kind,message:body.message,createdAt:Date.now()});
    // Reports from distinct installations hide a shared AI file until an administrator restores it.
    const status=item.public?this.ai.reportArtifact(owner,item.id):undefined;
    this.send(req,res,200,{reported:true,...(status?.hidden?{hidden:true}:{})});return true;}
   if(action==='manual-sync'){if(!config)throw Error('Open Setup first');const body=await this.body(req),subtitle=await this.subtitleInput(owner,config,body);let offset=Number(body.offset??0),rate=1;
    if(body.anchors){if(!Array.isArray(body.anchors)||body.anchors.length!==2)throw Error('Provide two timing anchors');const [a,b]=body.anchors;if(![a?.subtitle,a?.video,b?.subtitle,b?.video].every(n=>typeof n==='number'&&Number.isFinite(n)&&n>=0)||b.subtitle-a.subtitle<10||b.video<=a.video)throw Error('The second anchor must follow the first by at least 10 seconds');rate=(b.video-a.video)/(b.subtitle-a.subtitle);offset=a.video-a.subtitle*rate;}
    if(!Number.isFinite(offset)||Math.abs(offset)>600||!Number.isFinite(rate)||rate<.8||rate>1.25)throw Error('Use an offset within 10 minutes and a valid timing rate');const content=removeExpiredCues(applyShift(formatArabic(subtitle,asWritten(config.arabic)),{offset,rate}));parseAISubtitles(content);const id=randomBytes(24).toString('base64url');this.files.set(id,{owner,body:content,expires:Date.now()+TIMING_CACHE_TTL});this.send(req,res,200,{downloadUrl:'/u/'+owner+'/api/subtitles/synced?id='+id,offset,rate,syncRemaining:this.syncBudget.status(owner).remaining});return true;}
   if(action==='embedded'){if(!config)throw Error('Open Setup first');const body=await this.body(req),target=requestTarget({mediaId:body.mediaId,type:body.type}),url=String(body.streamUrl||'');if(url.length>6000||!isPublicVideoUrl(url)||!isTorBoxVideo(new URL(url)))throw Error('Paste a TorBox video link');const left=this.embeddedBytesLeft(owner);if(left<=0)throw Error('Daily video reading allowance reached; try again tomorrow');const reader=new VideoReader(url,[],Math.min(32*1024*1024,left),90000);try{const header=await reader.read(0,65535),result=await this.work.run(()=>embeddedText(reader,header.url,header.size)),token=randomBytes(24).toString('base64url'),media=await this.metadata.resolve({mediaId:target.mediaId,mediaType:target.type},'en');this.sources.set(token,{owner,config,raw:{id:'embedded:'+token,url:'',lang:result.language,source:'Embedded text',releaseName:media?.title||target.mediaId},media:{id:target.mediaId,type:target.type,title:media?.title},body:result.subtitle,expires:Date.now()+3600000});this.send(req,res,200,{token,language:result.language,title:result.name||media?.title,cueCount:parseAISubtitles(result.subtitle).length,preview:renderAISrt(parseAISubtitles(result.subtitle).slice(0,12))});}finally{reader.close();this.chargeEmbeddedBytes(owner,reader.bytesRead);}return true;}
   if(action==='queue'){if(!config?.ai||config.ai.builtin)throw Error('Enable AI in Setup first');const body=await this.body(req);if(!['preview','start'].includes(body.action)||!Array.isArray(body.targets)||!body.targets.length||body.targets.length>queueLimit()&&!bypassAppLimits(owner))throw Error('Choose 1–'+queueLimit()+' episodes');const targets=body.targets.map((row:any)=>requestTarget(row));if(new Set(targets.map((t:RequestTarget)=>t.mediaId)).size!==targets.length)throw Error('Do not select an episode twice');const planned=await Promise.all(targets.map(async(target:RequestTarget)=>{const cached=(await this.service.publicForMedia(target.mediaId,target.type)).some(a=>a.targetLanguage==='ar');return{...target,cached};})),usage=this.ai.usage(owner,config),estimatedAI=planned.filter((row:any)=>!row.cached).length;if(body.action==='preview'){this.send(req,res,200,{items:planned,estimatedAI,remaining:usage.remaining,resetAt:usage.resetAt,...(usage.enforced===false||bypassAppLimits(owner)?{enforced:false}:{})});return true;}if(estimatedAI>usage.remaining&&!bypassAppLimits(owner))throw Error('Not enough AI allowance for these episodes; select fewer or wait for the reset');if(!bypassAppLimits(owner)&&this.ai.activeCount(owner)+estimatedAI>queueLimit())throw Error('Finish your queued jobs before adding more');const releaseQueue=this.ai.reserveQueue(owner,estimatedAI,bypassAppLimits(owner)?200:queueLimit());try{const ready=await Promise.all(planned.filter((t:RequestTarget&{cached:boolean})=>!t.cached).map(async(target:RequestTarget)=>{const media=await this.metadata.resolve({mediaId:target.mediaId,mediaType:target.type},'en');if(!media?.title)throw Error('Episode metadata unavailable');return{mediaId:target.mediaId,mediaType:target.type,title:media.title,...(target.season!==undefined?{season:target.season,episode:target.episode}:{})};}));const jobs=ready.map(target=>this.ai.enqueueTarget(owner,config,target,ip,true));this.send(req,res,202,{jobs,skipped:planned.length-jobs.length,estimatedAI});return true;}finally{releaseQueue();}}
   if(action==='requests'&&!mutate){
    const view=url.searchParams.get('view')||'public',requestedLocale=url.searchParams.get('locale')||'en',type=url.searchParams.get('type')||'all',sort=url.searchParams.get('sort')||'top-voted';
    if((view!=='public'&&view!=='mine')||!['en','ar'].includes(requestedLocale)||!['all','movie','series'].includes(type)||!['top-voted','latest'].includes(sort))throw new SubtitleRequestError(400,'Choose a valid request view and language');
    await this.reconcileRequests();
    // The board shows requests for the viewer's own subtitle language (Arabic installs see Arabic requests); your own list shows all of yours.
    const language=view==='public'&&config?targetOf(config):undefined;
    const rows=this.requests.list(view,owner,{type:type==='all'?undefined:type as 'movie'|'series',sort:sort as 'top-voted'|'latest',language});
    const newest=view==='public'?this.requests.list('public',owner,{sort:'latest',language}):[];
    const movies=newest.filter(row=>row.type==='movie').slice(0,12),series=newest.filter(row=>row.type==='series').slice(0,12);
    const unique=[...new Map([...rows,...movies,...series].map(row=>[row.id,row])).values()];
    const localized=new Map(await Promise.all(unique.map(async row=>{
     const media=await this.metadata.resolve({mediaId:row.mediaId.split(':')[0],mediaType:row.type},locale).catch(()=>null);
     return [row.id,{...row,title:media?.title??row.title,poster:media?.poster??row.poster}] as const;
    })));
    this.send(req,res,200,{items:rows.map(row=>localized.get(row.id)),latest:{movies:movies.map(row=>localized.get(row.id)),series:series.map(row=>localized.get(row.id))}});return true;
   }
   if(action==='search'){const query=(url.searchParams.get('query')||'').trim();this.send(req,res,200,{items:await this.browseMetadata.search(query,locale)});return true;}
   if(action==='discover'){
    const type=url.searchParams.get('type'),requestedLocale=url.searchParams.get('locale')||'en',sort=url.searchParams.get('sort')||'popular';
    const numeric=(name:string):number|undefined=>{const raw=url.searchParams.get(name);if(raw===null)return undefined;if(!/^\d+$/.test(raw))throw Error('Choose valid browse filters');return Number(raw);};
    const genre=numeric('genre'),year=numeric('year'),page=numeric('page')??1;
    if((type!=='movie'&&type!=='series')||!['en','ar'].includes(requestedLocale)||!['popular','rating','newest','upcoming','anime','airing','acclaimed','streaming'].includes(sort)||
      (genre!==undefined&&(!Number.isSafeInteger(genre)||genre<1))||(year!==undefined&&(!Number.isInteger(year)||year<1900||year>new Date().getUTCFullYear()+1))||
      !Number.isInteger(page)||page<1||page>500)throw Error('Choose valid browse filters');
    if(!this.browseMetadata.configured){this.send(req,res,503,{err:'Browse is not configured on this server',code:'metadata_unavailable'});return true;}
    try{this.send(req,res,200,await this.browseMetadata.discover(type,{genre,year,page,sort:sort as DiscoveryOptions['sort']},requestedLocale));}
    catch{this.send(req,res,503,{err:'Browse unavailable; try again later',code:'metadata_unavailable'});}
    return true;
   }
   if(action==='person'){
    const rawId=url.searchParams.get('id')||'',requestedLocale=url.searchParams.get('locale')||'en',id=Number(rawId);
    if(!/^\d+$/.test(rawId)||!Number.isSafeInteger(id)||id<1||!['en','ar'].includes(requestedLocale))throw Error('Choose a valid person and language');
    if(!this.browseMetadata.configured){this.send(req,res,503,{err:'People are not available on this server',code:'metadata_unavailable'});return true;}
    try{this.send(req,res,200,{person:await this.browseMetadata.person(id,requestedLocale)});}
    catch{this.send(req,res,503,{err:'This person is unavailable; try again later',code:'metadata_unavailable'});}
    return true;
   }
   if(action==='recommendations'){
    const type=url.searchParams.get('type'),rawId=url.searchParams.get('id')||'',requestedLocale=url.searchParams.get('locale')||'en',id=Number(rawId);
    if((type!=='movie'&&type!=='series')||!/^\d+$/.test(rawId)||!Number.isSafeInteger(id)||id<1||!['en','ar'].includes(requestedLocale))throw Error('Choose a valid movie or series and language');
    if(!this.browseMetadata.configured){this.send(req,res,503,{err:'Recommendations are not configured on this server',code:'metadata_unavailable'});return true;}
    try{this.send(req,res,200,{items:await this.browseMetadata.recommendations(type,id,requestedLocale)});}
    catch{this.send(req,res,503,{err:'Recommendations unavailable; try again later',code:'metadata_unavailable'});}
    return true;
   }
   if(action==='series-order'){this.send(req,res,200,await this.tvdb.series(url.searchParams.get('imdbId')||'',locale));return true;}
   if(action==='episodes'){
    const provider=url.searchParams.get('provider')||'tmdb';if(!['tmdb','tvdb'].includes(provider))throw Error('Unknown metadata provider');
    const season=Number(url.searchParams.get('season')),client=provider==='tvdb'?this.tvdb:this.browseMetadata;let items=await client.episodes(Number(url.searchParams.get('id')),season,locale);
    const imdbId=url.searchParams.get('imdbId');
    if(provider==='tvdb'&&imdbId&&/^tt\d+$/.test(imdbId)){
     // Verify the cross-provider identity server-side before using localized fallback fields.
     try{const identity=await this.tvdb.series(imdbId,locale);if(identity.tvdbId===Number(url.searchParams.get('id'))){const media=await this.browseMetadata.resolve({mediaId:imdbId,mediaType:'series'},locale);if(media?.tmdbId)items=enrichTVDBEpisodes(items,await this.metadata.episodes(media.tmdbId,season,locale),locale);}}catch{/* TVDB's available metadata remains usable if fallback lookup fails. */}
    }
    this.send(req,res,200,{items});return true;
   }
   if(action==='versions'){
    const id=url.searchParams.get('mediaId')||'';if(!/^tt\d+(?::\d+:\d+)?$/.test(id))throw Error('Choose a movie or episode');
    const page=await this.service.latest({scope:owner?digest('subsyncer-install:'+owner):undefined,language:'ar',mediaId:id,limit:100});
    const wyzie=owner&&this.wyzieFallback?await this.wyzieFallback.cachedAI(owner,id.includes(':')?'series':'movie',id,this.base.publicUrl):null;
    const wyzieToken=wyzie?new URL(wyzie.raw.url).pathname.match(/^\/file\/([A-Za-z0-9_-]{32})\.srt$/)?.[1]:undefined;
    this.send(req,res,200,{items:[...this.syncLibrary.forMedia(id).map(f=>({id:'sync:'+f.id,release:f.release,provider:'SubSyncer Sync',kind:'sync',quality:f.quality,source:f.sourceQuality,tags:[],downloadUrl:'/sync/download/'+f.id+'.srt'})),...await Promise.all(page.items.map(async item=>{const parsed=await parseRelease(item.metadata.release||item.metadata.title||'');return{id:item.id,release:item.metadata.release||item.metadata.title,provider:item.provider,model:item.model,providersUsed:item.providersUsed,season:item.metadata.season,episode:item.metadata.episode,quality:parsed.resolution,codec:parsed.videoCodec,source:parsed.source,tags:await releaseTags(item.metadata.release||item.metadata.title||''),downloadUrl:'/ai/download/'+item.id+'.srt'};})),...(wyzie&&wyzieToken?[{id:'wyzie:'+wyzieToken,release:'Wyzie AI · Cached',provider:'wyzie',kind:'wyzie',tags:[],downloadUrl:wyzie.raw.url}]:[])]});return true;
   }
   if(action==='preview'){
    const syncId=url.searchParams.get('id')||'';if(syncId.startsWith('sync:')){const f=this.syncLibrary.get(syncId.slice(5));if(!f){this.send(req,res,404,{err:'Subtitle not found'});return true;}const cues=parseAISubtitles(f.body);this.send(req,res,200,{text:renderAISrt(cues.slice(0,12)),cueCount:cues.length});return true;}
    if(syncId.startsWith('wyzie:')){const content=await this.wyzieFallback?.cachedOwned(owner,syncId.slice(6));if(!content){this.send(req,res,404,{err:'Subtitle not found'});return true;}const cues=parseAISubtitles(content);this.send(req,res,200,{text:renderAISrt(cues.slice(0,12)),cueCount:cues.length});return true;}
    const item=await this.service.lookup(url.searchParams.get('id')||'');if(!item||(!item.public&&item.scopeHash!==digest(digest('subsyncer-install:'+owner)))){this.send(req,res,404,{err:'Subtitle not found'});return true;}
    const cues=parseAISubtitles(stripAds(item.srt,{removeCredits:item.metadata.removeCredits!==false}).content);this.send(req,res,200,{text:renderAISrt(cues.slice(0,12)),cueCount:cues.length});return true;
   }
   if(action==='synced'){
    const id=url.searchParams.get('id')||'',file=this.files.get(id),content=config?(file?.owner===owner?file.body:this.syncActivity.download(owner,id)):undefined;if(content===undefined){this.send(req,res,404,{err:'Download unavailable; sync again'});return true;}
    res.setHeader('Content-Disposition','attachment; filename="SubSyncer.synced.srt"');this.send(req,res,200,arabicRtl(config?formatArabic(content,asWritten(config.arabic)):content),'application/x-subrip');return true;
   }
   if(!config){this.send(req,res,428,{err:'Open Setup and save your installation first'});return true;}
   if(action==='requests'){
    if(!['en','ar'].includes(url.searchParams.get('locale')||'en'))throw new SubtitleRequestError(400,'Choose a valid language');
    let body:unknown;try{body=await this.body(req);}catch{throw new SubtitleRequestError(400,'Send valid request JSON');}
    const target=requestTarget(body);let media;
    try{media=await this.metadata.resolve({mediaId:target.mediaId,mediaType:target.type},locale);}catch{throw new SubtitleRequestError(503,'Movie or series details are unavailable; try again later','metadata_unavailable');}
    if(!media)throw new SubtitleRequestError(503,'Movie or series details are unavailable; try again later','metadata_unavailable');
    if((body as any).checkExisting===true){const matches=this.requests.list('public',owner,{language:targetOf(config)}).filter(row=>row.mediaId===target.mediaId&&row.type===target.type);if(matches.length){this.send(req,res,409,{err:'A public request for this movie or episode already exists. Vote for it or submit your release preferences.',code:'request_exists',requests:matches.slice(0,5).map(row=>({...row,title:media.title,poster:media.poster}))});return true;}}
    // A request is always for the requester's own subtitle language.
    const result=this.requests.create(owner,target,media,targetOf(config));this.send(req,res,result.created?201:200,{request:result.request,created:result.created});return true;
   }
   if(action==='request-action'){
    let body:any;try{body=await this.body(req);}catch{throw new SubtitleRequestError(400,'Send valid request JSON');}
    if(!body||typeof body!=='object'||typeof body.id!=='string'||!['cancel','fulfill','vote','read'].includes(body.action))throw new SubtitleRequestError(400,'Choose a valid request action');
    if(body.action==='read'){this.requests.acknowledge(owner,body.id);this.send(req,res,200,{read:true});return true;}
    if(body.action==='vote'){if(body.value!==undefined&&typeof body.value!=='boolean')throw new SubtitleRequestError(400,'Choose a valid vote');this.send(req,res,200,{request:this.requests.vote(owner,String(body.id),body.value)});return true;}
    if(body.action==='cancel'){this.send(req,res,200,{request:this.requests.cancel(owner,body.id)});return true;}
    this.requests.get(body.id,owner);
    if(typeof body.subtitleId!=='string'||!/^[\w-]{32}$/.test(body.subtitleId))throw new SubtitleRequestError(400,'Choose an existing public subtitle translation','subtitle_unavailable');
    let artifact;try{artifact=await this.service.lookup(body.subtitleId);}catch{throw new SubtitleRequestError(503,'Subtitle translation unavailable; try again later','subtitle_unavailable');}
    this.send(req,res,200,{request:this.requests.fulfill(owner,body.id,artifact,body.allowClosest===true)});return true;
   }
   if(action==='sources'){
    const full=url.searchParams.get('mode')==='full';
    const deadline=Date.now()+(full?45000:30000);
    const id=url.searchParams.get('mediaId')||'',type=url.searchParams.get('type')==='series'?'series':'movie';
    if(!(type==='series'?/^tt\d+:\d+:\d+$/:/^tt\d+$/).test(id))throw Error('Choose a movie or episode');
    const requestId=url.searchParams.get('request'),request=requestId?this.requests.get(requestId,owner):undefined;
    if(request&&(request.mediaId!==id||request.type!==type||request.status!=='open'))throw new SubtitleRequestError(409,'Choose the requested movie or episode','subtitle_mismatch');
    const requestMedia=request?await beforeDeadline(this.metadata.resolve({mediaId:id,mediaType:type},'en').catch(()=>null),Math.min(deadline,Date.now()+5000),()=>null):null;
    const extras=request?{filename:requestedFilename({...request,title:requestMedia?.title??request.title})}:{};
    const media=await beforeDeadline(this.ai.mediaMetadata({id,type},'en').catch(()=>null),Math.min(deadline,Date.now()+5000),()=>null);
    const preferred=['en',media?.originalLanguage].filter((v):v is string=>!!v&&canonicalLanguage(v)!==targetOf(config)).filter((v,i,all)=>all.findIndex(other=>canonicalLanguage(other)===canonicalLanguage(v))===i);
    const searchOrder=[...preferred,''];
    const parts=id.split(':'),filename=(raw:RawSubtitle)=>raw.releaseName||raw.fileName||raw.title||'';
    const errors:string[]=[],providerNames=new Set<string>();let candidates:Array<{row:{id:string;url:string;lang:string;label?:string};raw:RawSubtitle}>=[];
    for(const language of searchOrder){
     if(Date.now()>=deadline){errors.push('Source search timed out; retry to check remaining sources');break;}
     const phaseDeadline=Math.min(deadline,Date.now()+(full?15000:8000));
     const searchDeadlineMs=Math.max(1,phaseDeadline-Date.now());
     const c={...config,ai:undefined,communityToken:undefined,langPref:language?expandLangs([language]):[],dropOtherLangs:!!language,relabel:false,verify:false,maxResults:request?96:24,subtitlecat:true,searchDeadlineMs};
     const path='/subtitles/'+type+'/'+encodeURIComponent(id)+(language?'/langs='+stremioLanguage(language)+'.json':'.json');
     const [merged,direct]=await this.searchSources(c,type,id,extras,path,phaseDeadline);
     for(const provider of direct.providers??[])providerNames.add(provider.name);
     errors.push(...direct.errors,...merged.failed.map(f=>new URL(f.base).hostname+' unavailable or still loading'));
     const sources=[...direct.subtitles,...merged.subtitles].filter(s=>(!language||canonicalLanguage(s.lang)===canonicalLanguage(language))&&canonicalLanguage(s.lang)!==targetOf(config)&&!isRemovedSubtitleSource(s)&&!/(?:^|[\s:_-])community(?:$|[\s:_-])/i.test([s.source,s.upstream,s.id].filter(Boolean).join(' ')));
     if(!sources.length)continue;
     const results=await runPipeline(sources,extras,c,{readLocal:this.readLocal,...(parts.length===3?{season:Number(parts[1]),episode:Number(parts[2])}:{})});
     let found=results.subtitles.map(row=>({row,raw:sources.find(s=>s.id===row.id)!}));
     if(request){const ranked=new Map(results.subtitles.map((row,index)=>[row.id,index]));found=found.filter(({raw})=>sameRequestedEpisode(request,filename(raw))).sort((a,b)=>requestReleaseMatch(request,filename(b.raw)).score-requestReleaseMatch(request,filename(a.raw)).score||(ranked.get(a.row.id)??Number.MAX_SAFE_INTEGER)-(ranked.get(b.row.id)??Number.MAX_SAFE_INTEGER)||a.row.id.localeCompare(b.row.id));}
     if(found.length){candidates=found;break;}
    }
    const items=await Promise.all(candidates.slice(0,24).map(async({row,raw},index)=>{const token=randomBytes(24).toString('base64url');this.sources.set(token,{owner,config,raw:{...raw,url:row.url},media:{id,type,title:media?.title},expires:Date.now()+3600000,...(request?{requestId:request.id}:{})});return{token,release:filename(raw)||media?.title||'Unknown version',provider:raw.source||raw.upstream||'Subtitle provider',language:displayLanguage(raw.lang,locale),tags:await releaseTags(filename(raw)),canTranslate:!!config.ai,...(request?{match:requestReleaseMatch(request,filename(raw)).match,recommended:index===0}:{})};}));
    const searchLabels=[displayLanguage('en',locale),...(preferred.slice(1).map(language=>displayLanguage(language,locale))),locale==='ar'?'بحث أوسع':'broader search'];
    this.send(req,res,200,{items,searchOrder:searchLabels,errors:[...new Set(errors)],providers:[...providerNames],...(request?{request}:{})});return true;
   }
   if(action==='source-preview'){
    const source=this.sources.get(url.searchParams.get('token')||'');if(!source||source.owner!==owner)throw Error('Search again to refresh subtitle results');
    const cues=parseAISubtitles(await this.load(source));this.send(req,res,200,{text:renderAISrt(cues.slice(0,12)),cueCount:cues.length});return true;
   }
   if(action==='translate-source'){
    if(!config.ai||config.ai.builtin)throw Error('Enable AI translation in Setup first');
    const body=await this.body(req),source=this.sources.get(body.token);if(!source||source.owner!==owner)throw Error('Search again to refresh subtitle results');
    const content=await this.load(source);parseAISubtitles(content);
    let translationConfig=config;
    if(source.requestId){const request=this.requests.get(source.requestId,owner);if(request.status!=='open'||request.mediaId!==source.media.id||request.type!==source.media.type)throw new SubtitleRequestError(409,'This request is no longer open','request_closed');if(request.language!==targetOf(config))throw new SubtitleRequestError(409,'This request is for '+displayLanguage(request.language,'en')+' subtitles; your subtitle language is '+displayLanguage(targetOf(config),'en'),'request_language');translationConfig={...config,ai:{...config.ai,sharePublic:true}};}
    if(source.raw.source==='Embedded text'){this.send(req,res,202,this.ai.enqueue(owner,translationConfig,content,{title:source.media.title,mediaId:source.media.id,mediaType:source.media.type as 'movie'|'series',source:digest(source.raw.id),...(source.media.type==='series'?{season:Number(source.media.id.split(':')[1]),episode:Number(source.media.id.split(':')[2])}:{})},canonicalLanguage(source.raw.lang)==='und'?'auto':canonicalLanguage(source.raw.lang),ip,!source.requestId));return true;}
    const row=this.ai.offer(owner,translationConfig,[source.raw],[source.raw],source.media)[0];if(!row)throw Error('Subtitle unavailable');
    if(source.requestId){this.ai.attachRequest(row.url,source.requestId,body.allowClosest===true);}else this.ai.markWebsite(row.url);
    const responseUrl=new URL(row.url);this.send(req,res,202,{status:'pending',statusUrl:responseUrl.pathname.replace('.srt','.json'),startUrl:responseUrl.pathname});return true;
   }
   if(action==='sync'){
    const body=await this.body(req),stream=String(body.streamUrl||'');if(stream.length>6000||!isPublicVideoUrl(stream)||!isTorBoxVideo(new URL(stream)))throw Error('Paste a TorBox video link');
    const {content:subtitle,trusted:subtitleTrusted,mediaId:sourceMediaId}=await this.subtitleSource(owner,config,body);
    let target:RequestTarget|undefined;try{target=requestTarget({mediaId:body.mediaId,type:body.type});}catch{}
    if(!target&&body.subtitleId){const item=await this.service.lookup(String(body.subtitleId));if(item?.metadata.mediaId)try{target=requestTarget({mediaId:item.metadata.mediaId,type:item.metadata.mediaType});}catch{}}
    // Only a provider or library subtitle may publish a shared sync (the video is always TorBox),
    // and only under the title it belongs to: the caller's mediaId alone could file it under any title.
    const shareable=subtitleTrusted&&!!target&&sourceMediaId===target.mediaId;
    const syncId=this.syncActivity.start(owner,target?.mediaId,target?.type);
    try{const result=await this.work.run(async()=>{
     let syncRemaining=this.syncBudget.status(owner).remaining,reserved=false;
     const origin=new URL(stream).origin,reader=new VideoReader(stream,[],32*1024*1024,45000);
     try{
      const head=await reader.read(0,65535),tail=await reader.read(head.size-65536,head.size-1,head.url);
      const hint={videoHash:videoHash(head.size,head.bytes,tail.bytes),videoSize:head.size,filename:decodeURIComponent(new URL(head.url).pathname.split('/').at(-1)||'video.mkv')};
      const cleaned=stripAds(subtitle,{removeCredits:config.removeCredits!==false}).content,key=timingKey(['synced-srt-v4-owner',digest('subsyncer-sync-owner:'+owner),hint.videoHash,videoFingerprint(head.size,head.bytes,tail.bytes),digest(cleaned)]),hit=this.synced.get(key);
      const download=(saved:SyncedResult,cacheHit:boolean)=>{if(!saved.corrected){this.syncActivity.complete(syncId,{corrected:false,cacheHit:false,offset:saved.offset,rate:saved.rate});return{corrected:false,agreement:saved.agreement,offset:saved.offset,rate:saved.rate,syncRemaining,syncLimit:this.syncBudget.status(owner).limit,cacheHit:false,shared:false};}const offered=shareable&&target&&/[ء-ي]/.test(saved.body)?this.syncLibrary.publish({owner,mediaId:target.mediaId,mediaType:target.type,videoHash:hint.videoHash,release:/\.(?:mkv|mp4|avi|webm)$/i.test(hint.filename)?hint.filename.slice(0,300):'Verified video',body:saved.body,agreement:saved.agreement,corrected:true,offset:saved.offset,rate:saved.rate}):undefined;
       // A row only this install made waits for a second install; until then only this install's activity links to it.
       const published=offered&&!offered.pending?offered:undefined;this.syncActivity.complete(syncId,{...(offered?{sharedId:offered.id}:{body:formatArabic(saved.body,asWritten(config.arabic))}),corrected:saved.corrected,cacheHit,offset:saved.offset,rate:saved.rate});return{downloadUrl:'/u/'+owner+'/api/subtitles/synced?id='+syncId,corrected:saved.corrected,agreement:saved.agreement,offset:saved.offset,rate:saved.rate,syncRemaining,syncLimit:this.syncBudget.status(owner).limit,cacheHit,shared:!!published,sharedDownloadUrl:published?'/sync/download/'+published.id+'.srt':undefined};};
      if(hit)return download(hit,true);
      syncRemaining=this.syncBudget.reserve(owner);reserved=true;
      const service=new VideoTimingService({cacheDir:this.timingDir,waitMs:45000,findFiles:async()=>[{url:stream,name:hint.filename,size:head.size,source:'stream-addon'}],reader:()=>reader});
      const reference=await service.reference({...config,verify:true,autoShift:true,streamAddons:[origin+'/manifest.json']},hint,'movie','direct-video');
      if(!reference)throw Error('No usable embedded subtitle timing found in this video');
      const measured=await withVideoTimingPaced('manual_sync',{ok:true,status:200},parseTimeline(cleaned),parseCueIntervals(cleaned),reference);
      const alignment={offset:measured.offset!,rate:measured.rate!,agreement:measured.agreement!,runnerUp:measured.runnerUp,differentCut:measured.differentCut,maxMovement:measured.maxMovement,groupConsistent:measured.groupConsistent};
      if(alignment.agreement<.5||isAmbiguous(alignment)||Math.abs(alignment.offset)>MAX_APPLY_OFFSET_SECONDS)throw Error('Could not confidently sync this subtitle to the video; try another version or use a manual offset');
      const corrected=isShiftSafeToApply(alignment,alignment.agreement,alignment),content=corrected?removeExpiredCues(applyShift(cleaned,alignment)):cleaned;
      const saved={body:content,corrected,agreement:alignment.agreement,offset:alignment.offset,rate:alignment.rate};if(corrected)this.synced.set(key,saved);return download(saved,false);
     }catch(error){
      // A failed attempt still counts; past the daily limit the limit is what the user needs to see.
      if(!reserved&&!(error instanceof DailySyncLimitError))this.syncBudget.reserve(owner);
      throw error;
     }finally{reader.close();}
    });this.send(req,res,200,result);return true;}catch(error){this.syncActivity.fail(syncId);throw error;}
   }
  }catch(error){if(error instanceof SubtitleRequestError){this.send(req,res,error.status,{err:error.message,code:error.code});return true;}if(error instanceof DailySyncLimitError){res.setHeader('Retry-After',String(Math.max(1,Math.ceil((error.retryAt-Date.now())/1000))));this.send(req,res,429,{err:error.message,code:'daily_sync_limit',retryAt:new Date(error.retryAt).toISOString(),syncRemaining:0,syncLimit:effectiveDailyLimit('syncDailyLimit')});return true;}this.send(req,res,400,{err:publicError(error)});return true;}
  return false;
 }
}
