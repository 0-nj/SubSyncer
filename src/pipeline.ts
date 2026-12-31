import {looksMachineTranslated} from './verify/machine-translation.js';
import { isAssContent } from './shift/timestamps.js';
import {preferSyncedSubtitles} from './result-order.js';
import {partialTiming,timingReady,timingTier,videoBackedTiming} from './label/timing.js';
import {withVideoTimingPaced} from './verify/video-timing.js';
import {beforeDeadline} from './search-readiness.js';
import {PLAYBACK_VERIFY_MS,PLAYBACK_FILE_MS,PLAYBACK_LATE_TIMING_WAIT_MS,PLAYBACK_LATE_TIMING_MARGIN_MS} from './playback-budget.js';
import {withExternalTiming,type ExternalTimingReference} from './external-timing.js';
import {runtimeLimit} from './runtime-settings.js';
import {createHash} from 'node:crypto';
import type { VideoTimingReference } from './video-sync/service.js';
import { canonicalLanguage, stremioLanguage } from './languages.js';
/** The request pipeline: fetch upstream, parse, verify, score, rank, relabel. */
import type { Config } from './config.js';
import { buildRowLabel, formatterHidesResult } from './label/label.js';
import {filenameMatchPercent} from './label/filename-match.js';
import {knownWrongLanguage} from './verify/script-check.js';
import {compactSubtitleFilename} from './subtitle-filename.js';
import { parseRelease } from './parse/release.js';
import { detectForced, isForced } from './parse/forced.js';
import { applyTimingScore, rank, scoreAll, hasHashMatch, hashBonus, releaseAffinity, langMatches } from './score/score.js';
import { isTrustedSubtitleOrigin } from './source-priority.js';
/** Only our own human rows may be published for other installs (addon rows can carry any text). */
const shareableRow=(raw:RawSubtitle)=>isTrustedSubtitleOrigin(raw)&&raw.machineTranslated!==true&&raw.sharedAi!==true&&raw.providerAi!==true;
import type { Candidate, ParsedRelease, RawSubtitle, RequestExtras, SubtitleOrigin } from './types.js';
import { DEFAULT_FETCH_OPTIONS, fetchAndInspect, inspectContent, withAlignment, type Fetched } from './verify/fetch.js';
import { align, isTrustworthy, type Alignment, type Timeline } from './verify/cues.js';
import {breathe,mapPaced} from './breathe.js';
import { isShiftSafeToApply } from './shift/rewrite.js';
import { buildShiftPath, isFetchableUrl,rewriteSubtitle, sharedSyncBody } from './shift/route.js';
import { WorkLimiter, WorkDeadlineError, workLimit } from './work-limit.js';
import { stripAds } from './shift/ads.js';
import { cleanupCues } from './shift/cleanup.js';
import { applyPriors, type NoDetailsPriors } from './no-details-priors.js';
import { fixOverlaps } from './shift/overlap.js';
import { parseTimeline } from './verify/cues.js';
import { parseCueIntervals } from './verify/groups.js';
import type {SelectionAlternative} from './selection-recheck.js';
import {chargedSource,fileAtFault,spendsQuota} from './download-budget.js';

const verificationWork = new WorkLimiter(workLimit(process.env.VERIFY_CONCURRENCY, 24), 192);

/** Best human-readable release string available for a candidate. */
export function releaseTextOf(raw: RawSubtitle): string {
  const candidates = [raw.releaseName, raw.fileName, raw.title, raw.label, raw.id];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0) return c.trim();
  }
  return '';
}

export async function buildCandidates(subs: RawSubtitle[]): Promise<Candidate[]> {
  return mapPaced('list_names', subs, async (raw) => {
      const releaseText = releaseTextOf(raw);
      return {
        raw:{...raw,selectionRecheck:false},
        releaseText,
        parsed: await parseRelease(releaseText),
        score: 0,
        reasons: [],
      };
    });
}

/** Consensus = the medoid timeline (best total agreement), not the top score, which can be arbitrary. */
export interface Consensus {
  reference: Timeline;
  /** Fraction of other timelines agreeing with the reference; low support means offsets are meaningless. */
  support: number;
}

/** Agreement above which two timelines are considered to be the same cut. */
const SAME_CUT_AGREEMENT = 0.5;

/** Ranking bonus for agreeing with the other subtitles when nothing comes from the video; below WEIGHTS.source (18). */
export const CONSENSUS_BONUS = 12;
/** Agreeing means the same lines at the same moments, not the same cut shifted by seconds. */
const CONSENSUS_MAX_OFFSET = 0.5;

/** A timeline needs at least this many cues to be worth aligning against. */
const MIN_USABLE_CUES = 5;

/** Reference from episode-title matches (authoritative), or null when none is a usable full timeline. */
export function identityReference(identityTimelines: Timeline[]): Timeline | null {
  if (identityTimelines.length === 0) return null;
  const reference = consensusTimeline(identityTimelines).reference;
  return reference.length >= MIN_USABLE_CUES ? reference : null;
}

/** Two subtitles compared at the same speed; the votes below ask for each pair several times. */
const compared=new WeakMap<Timeline,WeakMap<Timeline,Alignment>>();
function sameRate(a:Timeline,b:Timeline):Alignment{
  let row=compared.get(a);if(!row)compared.set(a,row=new WeakMap());
  let fit=row.get(b);if(!fit)row.set(b,fit=align(a,b,{rates:[1],maxOffset:30}));
  return fit;
}

/** A verified candidate reduced to the two things cut-selection needs. */
export interface Cut {
  parsed: ParsedRelease;
  timeline: Timeline;
}

/**
 * Reference chosen by release match rather than popularity: cluster timelines into cuts and anchor on
 * the cut whose encode best matches the target (e.g. Eternals, where most subs fit a ~69s longer cut).
 * Null when the release cannot tell the cuts apart, so the caller falls back to the medoid.
 */
export function releaseMatchedReference(cuts: Cut[], target: ParsedRelease): Consensus | null {
  const usable = cuts.filter((c) => c.timeline.length >= MIN_USABLE_CUES);
  if (usable.length < 2) return null;

  // Greedy single-link clustering: a timeline joins the first cluster whose
  // representative it agrees with at rate 1, else it starts its own.
  const clusters: Cut[][] = [];
  for (const c of usable) {
    let placed = false;
    for (const cl of clusters) {
      const a = sameRate(c.timeline, cl[0]!.timeline);
      if (a.agreement >= SAME_CUT_AGREEMENT) {
        cl.push(c);
        placed = true;
        break;
      }
    }
    if (!placed) clusters.push([c]);
  }
  if (clusters.length < 2) return null; // one cut only — nothing to choose between

  const scored = clusters
    .map((cl) => ({
      cl,
      affinity: Math.max(...cl.map((c) => releaseAffinity(c.parsed, target))),
    }))
    .sort((a, b) => b.affinity - a.affinity || b.cl.length - a.cl.length);

  const best = scored[0]!;
  const second = scored[1]!;
  // Only override the medoid when the release points clearly at one cut, and
  // that cut is a real cluster (≥2 agreeing files) rather than a lone outlier.
  if (best.affinity <= 0 || best.affinity <= second.affinity) return null;
  if (best.cl.length < 2) return null;

  return consensusTimeline(best.cl.map((c) => c.timeline));
}

export function consensusTimeline(timelines: Timeline[]): Consensus {
  const usable = timelines.filter((t) => t.length >= 5);
  if (usable.length === 0) return { reference: timelines[0] ?? [], support: 0 };
  if (usable.length === 1) return { reference: usable[0]!, support: 0 };

  let best = usable[0]!;
  let bestSupport = -1;

  for (const candidate of usable) {
    let agreeing = 0;
    for (const other of usable) {
      if (other === candidate) continue;
      // Rate 1 and a tight offset on purpose: a stretched alignment would let a bad timeline "agree" with all.
      const a = sameRate(other, candidate);
      if (a.agreement >= SAME_CUT_AGREEMENT) agreeing += 1;
    }
    const support = agreeing / (usable.length - 1);
    if (support > bestSupport) {
      bestSupport = support;
      best = candidate;
    }
  }

  return { reference: best, support: Math.max(bestSupport, 0) };
}

const verificationSource=(c:Candidate):string=>chargedSource(c.raw);
const quotaLimited=(c:Candidate):boolean=>spendsQuota(c.raw);
/** Limited rows whose file this server already holds: checking them again spends nothing, so no limit applies to them.
 *  (2026-12-17, Silent Night S01E01: opening a few copies of one episode used up the checks, and every later copy listed
 *  the same two stored files as unconfirmed for 10 minutes.) */
async function storedRows(candidates:Candidate[],isStored:RequestIdentity['isStored']):Promise<ReadonlySet<string>>{
  const stored=new Set<string>();if(!isStored)return stored;
  await Promise.all(candidates.filter(quotaLimited).map(async c=>{try{if(await isStored(c.raw.url))stored.add(c.raw.url);}catch{/* treated as not stored */}}));
  return stored;
}
/** Per-request verification attempts for one provider. */
export const WYZIE_VERIFICATIONS_PER_REQUEST=2;
export const LIMITED_VERIFICATIONS_PER_PLAYBACK=3;
// Limited downloads are counted per install and title for 10 minutes, not per request: a player or Collections+
// asking twice for one film gets one budget. Selections (a user picking a row) are not counted.
const LIMITED_WINDOW_MS=10*60_000;
const limitedSpent=new Map<string,{until:number;count:number}>();
function spent(scope:string|undefined,source:string):number{
  if(!scope)return 0;const hit=limitedSpent.get(scope+'|'+source);return hit&&hit.until>Date.now()?hit.count:0;
}
function spend(scope:string|undefined,c:Candidate,playback:boolean){
  if(!scope||!playback||!quotaLimited(c))return;
  const key=scope+'|'+verificationSource(c),hit=limitedSpent.get(key),live=hit&&hit.until>Date.now()?hit:undefined;
  limitedSpent.set(key,{until:live?.until??Date.now()+LIMITED_WINDOW_MS,count:(live?.count??0)+1});
  while(limitedSpent.size>5000)limitedSpent.delete(limitedSpent.keys().next().value!);
}
/** The site itself failed (timeout, quota, refused key): this title asks it for nothing more until the window ends. A pick still does. */
function spendAll(scope:string|undefined,source:string){
  if(!scope)return;const key=scope+'|'+source,hit=limitedSpent.get(key),live=hit&&hit.until>Date.now()?hit:undefined;
  limitedSpent.set(key,{until:live?.until??Date.now()+LIMITED_WINDOW_MS,count:Math.max(live?.count??0,LIMITED_VERIFICATIONS_PER_PLAYBACK,WYZIE_VERIFICATIONS_PER_REQUEST)});
}
/** A playback request with no file name, hash or video reference cannot confirm timing, so checking a download
 *  only proves it opens: rows from download-limited sources are listed unchecked and checked when picked. */
function withoutDetails(config:Config,extras:RequestExtras,videoReference?:unknown,externalReference?:unknown):boolean{
  return !!config.playbackDeadlineAt&&!extras.videoHash&&!extras.filename&&!videoReference&&!externalReference;
}
function attemptCap(source:string,c:Candidate,playback:boolean,scope?:string,noDetails=false):number{
  if(playback&&noDetails&&quotaLimited(c))return 0;
  if(source==='wyzie')return Math.max(0,WYZIE_VERIFICATIONS_PER_REQUEST-spent(scope,source));
  return playback&&quotaLimited(c)?Math.max(0,LIMITED_VERIFICATIONS_PER_PLAYBACK-spent(scope,source)):Infinity;
}

/** Cleanup flags for a proxied file; `v` limits them to what inspection found. */
/** Arabic is served as written (people's files and AI output alike): punctuation is never moved. */
type TranslationFlags={lang:string};
function cleanupFlags(config:Config,raw:TranslationFlags,v?:NonNullable<Candidate['verification']>):string{
  const lang=raw.lang;
  let flags=config.removeCredits===false?'k':'';
  if(config.removeHearingImpaired&&(!v||(v.hiCues??0)>0))flags+='h';
  if(config.fixUppercase&&(!v||v.allCaps===true))flags+='u';
  if(config.fixOcr&&(!v||(v.ocrCues??0)>0))flags+='o';
  if(config.fixOverlaps&&(!v||(v.overlapCues??0)>0))flags+='v';
  if(config.convertAss)flags+='s';
  if(canonicalLanguage(lang)==='ar'){if(config.arabic?.diacritics)flags+='d';if(config.arabic?.numerals)flags+='n';else if(config.arabic?.latinDigits)flags+='l';}
  return flags;
}

/** A step-wise retime rewrites SRT timestamps only; ASS/SSA Dialogue lines are left as they are. */
function isAssBody(body:string|undefined):boolean{return body!==undefined&&isAssContent(body);}

/** Verification order: providers interleaved, quota-free downloads first in playback, exact-file match first of all. */
function verificationQueue(candidates:Candidate[],config:Config,extras:RequestExtras,scope?:string,noDetails=false,stored:ReadonlySet<string>=new Set()):Candidate[]{
  const costs=(c:Candidate)=>quotaLimited(c)&&!stored.has(c.raw.url);
  // Give independent providers a chance before one failed provider consumes
  // the entire inspection budget. Prefer free downloads when scores tie.
  const buckets = new Map<string, Candidate[]>();
  for (const c of [...candidates].sort((a,b)=>b.score-a.score || Number(!!a.raw.downloadLimited)-Number(!!b.raw.downloadLimited))) {
    const source=verificationSource(c);
    const bucket=buckets.get(source)??[];bucket.push(c);buckets.set(source,bucket);
  }
  // Playback spends quota-free providers first in every round; downloads that
  // cost a provider quota or the owner's credits come after them.
  const rounds=[...buckets.entries()].sort(([,a],[,b])=>config.playbackDeadlineAt?Number(costs(a[0]!))-Number(costs(b[0]!)):0);
  // Each provider gets a bounded number of attempts per request, so one
  // provider's failures cannot drain its quota or the response budget.
  const attempts=new Map<string,number>();
  const queue:Candidate[]=[];
  for(let added=true;added;){
    added=false;
    for(const [source,bucket] of rounds){
      const c=bucket.shift();if(!c)continue;added=true;
      // A stored file is free to check; only the no-details rule still applies to it.
      if(stored.has(c.raw.url)){if(!(config.playbackDeadlineAt&&noDetails))queue.push(c);continue;}
      const used=attempts.get(source)??0;
      if(used>=attemptCap(source,c,!!config.playbackDeadlineAt,scope,noDetails))continue;
      attempts.set(source,used+1);queue.push(c);
    }
  }
  // An exact-file match is checked first; otherwise the interleave stands.
  if(config.playbackDeadlineAt)queue.sort((a,b)=>Number(hasHashMatch(b.raw,extras))-Number(hasHashMatch(a.raw,extras)));
  return queue;
}

function verificationDeadline(config:Config):number{
  return config.playbackDeadlineAt?Math.min(config.playbackDeadlineAt-1500,Date.now()+PLAYBACK_VERIFY_MS):Infinity;
}

/** Download and inspect one candidate; any fault leaves it unverified instead of failing the response. */
function downloadForVerification(c:Candidate,config:Config,deadline:number,localSubtitles?:ReadonlyMap<string,string>,readLocal?:RequestIdentity['readLocal']):Promise<Fetched>{
  return verificationWork.run(async()=>{
    const content=localSubtitles?.get(c.raw.url);
    const options={...DEFAULT_FETCH_OPTIONS,readLocal,timeoutMs:config.playbackDeadlineAt?Math.max(1,Math.min(PLAYBACK_FILE_MS,deadline-Date.now(),runtimeLimit('verifyTimeoutMs',config.verifyTimeoutMs))):runtimeLimit('verifyTimeoutMs',config.verifyTimeoutMs),languageHint:c.raw.lang};
    return content === undefined ? fetchAndInspect(c.raw.url,options) : inspectContent(Buffer.from(content),options);
  },{deadline}).catch(error=>{
    // A deadline, a full work queue or an inspection fault leaves this one
    // candidate unverified; it must never fail the whole response.
    const name=error instanceof WorkDeadlineError?'TimeoutError':error instanceof Error&&error.name==='WorkQueueFullError'?'WorkQueueFull':'VerificationError';
    return {verification:{ok:false,status:null,error:name},timeline:[],blocked:true} as Fetched;
  });
}

let warming=0;
const warmed=new Map<string,number>();
/** Background downloads of unchecked rows (their bodies land in the provider's disk cache); failures are ignored. */
function warmUnchecked(list:Candidate[],readLocal:NonNullable<RequestIdentity['readLocal']>):void{
  for(const c of list){
    const url=c.raw.url;
    if(warming>=12||(warmed.get(url)??0)>Date.now())continue;
    warmed.set(url,Date.now()+30*60_000);while(warmed.size>5000)warmed.delete(warmed.keys().next().value!);
    warming++;
    void Promise.resolve().then(()=>readLocal(url,30_000)).catch(()=>undefined).finally(()=>{warming--;});
  }
}
async function verifyTop(
  candidates: Candidate[],
  config: Config,
  extras: RequestExtras,
  target: ParsedRelease,
  videoReference?:VideoTimingReference,
  localSubtitles?: ReadonlyMap<string, string>,
  inspectedContent?:Map<string,string>,
  externalReference?:ExternalTimingReference,
  deferTiming=false,
  readLocal?:RequestIdentity['readLocal'],
  refreshTimingReference?:RequestIdentity['refreshTimingReference'],
  waitForTimingReference?:RequestIdentity['waitForTimingReference'],
  originalLanguage?:string,
  prefetched?:ReadonlyMap<string,Promise<Fetched>>,
  budgetScope?:string,
  isStored?:RequestIdentity['isStored'],
): Promise<Candidate[]> {
  const stored=await storedRows(candidates,isStored);
  // Files on disk or already on their way for this request cost nothing more.
  const paid=new Set([...stored,...prefetched?.keys()??[]]);
  const queue=verificationQueue(candidates,config,extras,budgetScope,withoutDetails(config,extras,videoReference,externalReference),paid);
  const scanLimit=Math.min(queue.length,config.verifyScanLimit??48);
  const deadline=verificationDeadline(config);
  const hasAnchor=!!videoReference || !!extras.videoHash || !!target.group;
  const wanted=Math.max(1,Math.min(config.verifyLimit,config.playbackDeadlineAt?Math.max(inspectedContent?4:1,config.maxResults):hasAnchor?Math.max(24,config.maxResults):config.maxResults>0?Math.max(inspectedContent?4:1,config.maxResults):config.verifyLimit));
  const fetched:Array<{c:Candidate;result:Fetched}>=[];
  const readyLanguages=new Set<string>();
  // Rows checked against the video during playback: 3 conclusive checks, and at most 6 in all. A row the video's voices
  // could not judge yet (audio timing that needs more windows) does not use up a check: the next row may fit plainly
  // (2026-12-14, Rainmaker S01E08 audio-only: 3 rows needing more audio stopped the scan before the row that was in sync).
  let playbackTimingChecks=0,playbackTimingTries=0,waitedForTiming=false;
  const assessedTimings=new Map<string,Candidate>();
  // Rows a download was started for, and whether the deadline (not the scan ceiling or enough ready rows) ended the scan.
  const attempted=new Set<RawSubtitle>();let deadlineHit=false;
  // Quota saver (2026-12-23: plays without any timing downloaded 2 to 11 limited files, and none could be judged). During
  // playback, limited files are taken one at a time per language. A further one is taken only when it can tell more than
  // the first: the first could not be used, or the video's timing is known and the first did not fit it. A site that
  // failed as a whole is not asked again.
  const saving=!!config.playbackDeadlineAt,costs=(c:Candidate)=>saving&&quotaLimited(c)&&!paid.has(c.raw.url);
  const failedSites=new Set<string>(),openedLimited=new Set(saving?queue.filter(c=>stored.has(c.raw.url)).map(c=>canonicalLanguage(c.raw.lang)):[]);
  let waiting=queue.slice(0,scanLimit);
  const take=(size:number):Candidate[]=>{
    const batch:Candidate[]=[],left:Candidate[]=[],timed=deferTiming&&!!(videoReference||(externalReference&&externalReference.source!=='release')); // a release-name match times nothing
    const coming=new Set(waiting.filter(c=>saving&&quotaLimited(c)&&!!prefetched?.has(c.raw.url)).map(c=>canonicalLanguage(c.raw.lang)));
    for(const c of waiting){
      const lang=canonicalLanguage(c.raw.lang);
      if(deferTiming&&readyLanguages.has(lang))continue;
      if(batch.length>=size){left.push(c);continue;}
      if(costs(c)){
        if(failedSites.has(verificationSource(c)))continue;
        if(coming.has(lang)||(!timed&&openedLimited.has(lang))){left.push(c);continue;}
        coming.add(lang);
      }
      batch.push(c);
    }
    waiting=left;return batch;
  };
  while(waiting.length){
    if(Date.now()>=deadline){deadlineHit=true;break;}
    // Deferred playback stops at the first ready file. Without a reference yet, the top two are taken so a late reference
    // can still confirm a runner-up. With one, the runner-up is taken too when its download is free (not a limited
    // source), so a reopened video lists the same confirmed rows as its first open (2026-12-14, Loki S01E01: the first
    // open confirmed rows 1 and 2; the second, with the timing cached, checked row 1 only and row 2 fell away).
    const runnerUp=waiting[1];
    const batchSize=!deferTiming?4:videoReference||externalReference?(runnerUp&&(!quotaLimited(runnerUp)||paid.has(runnerUp.raw.url))?2:1):2;
    const nextBatch=take(batchSize);
    if(!nextBatch.length)break;
    for(const c of nextBatch)attempted.add(c.raw);
    const completed:Array<{c:Candidate;result:Fetched}>=[];
    const work=Promise.all(nextBatch.map(async c=>{
      const early=prefetched?.get(c.raw.url);
      if(!early&&!localSubtitles?.has(c.raw.url)&&!stored.has(c.raw.url))spend(budgetScope,c,!!config.playbackDeadlineAt);
      // A prefetched download belongs to this request; copy it before cleanup mutates it.
      const result=early?{...await early}:await downloadForVerification(c,config,deadline,localSubtitles,readLocal);
      return {c,result};
    }).map(task=>task.then(value=>{completed.push(value);return value;})));
    const batch=config.playbackDeadlineAt?await beforeDeadline(work,deadline,()=>[...completed]):await work;
    for(const f of batch){
      await breathe('list_cleaning');
      if(f.result.verification.ok && f.result.timeline.length<MIN_USABLE_CUES)f.result.verification={...f.result.verification,ok:false,error:'placeholder or incomplete subtitle'};
      if(f.result.verification.ok && f.result.content){
        let cleaned=cleanupCues(stripAds(f.result.content,{removeCredits:config.removeCredits !== false,...(extras.adLearnId&&!localSubtitles?.has(f.c.raw.url)?{learn:extras.adLearnId}:{})}).content,{removeHearingImpaired:config.removeHearingImpaired,fixUppercase:config.fixUppercase,fixOcr:config.fixOcr}).content;
        if(config.fixOverlaps)cleaned=fixOverlaps(cleaned).content;
        f.result.timeline = parseTimeline(cleaned);
        if(f.result.timeline.length===0)f.result.verification={...f.result.verification,ok:false,error:'no dialogue after cleanup'};
        const starts = new Set(f.result.timeline.map(t => Math.round(t * 1000)));
        f.result.cues = parseCueIntervals(cleaned).filter(c => starts.has(Math.round(c.start * 1000)));
      }
      if(f.result.verification.ok&&f.result.content)inspectedContent?.set(f.c.raw.url,f.result.content);
      fetched.push(f);
      if(saving&&quotaLimited(f.c)){
        if(f.result.verification.ok)openedLimited.add(canonicalLanguage(f.c.raw.lang));
        else if(!localSubtitles?.has(f.c.raw.url)&&!fileAtFault(f.result.verification)){const site=verificationSource(f.c);failedSites.add(site);spendAll(budgetScope,site);}
      }
    }
    // Discovery may have finished meanwhile; a late reference for this video can still confirm the first row.
    videoReference=refreshTimingReference?.()??videoReference;
    if(deferTiming&&!videoReference&&!externalReference&&!waitedForTiming&&waitForTimingReference&&batch.some(f=>f.result.verification.ok)){
      waitedForTiming=true;
      // One bounded grace period within the response budget, reusing inspected bytes; no new downloads.
      const graceDeadline=Math.min(config.playbackDeadlineAt?config.playbackDeadlineAt-PLAYBACK_LATE_TIMING_MARGIN_MS:deadline,Date.now()+PLAYBACK_LATE_TIMING_WAIT_MS);
      if(graceDeadline>Date.now())videoReference=await beforeDeadline(waitForTimingReference(graceDeadline),graceDeadline,()=>undefined);
      videoReference=refreshTimingReference?.()??videoReference;
    }
    if(deferTiming&&(videoReference||externalReference)&&playbackTimingChecks<3&&playbackTimingTries<6){
      const timingBatch=fetched.slice(-batch.length);
      playbackTimingTries+=timingBatch.length;
      for(const c of await assessTimings(timingBatch,extras,target,videoReference,externalReference,false,config.playbackDeadlineAt?config.playbackDeadlineAt-300:undefined,originalLanguage)){
        assessedTimings.set(c.raw.url,c);
        if(c.verification?.speechNeedsMore!==true)playbackTimingChecks++;
        if(timingReady(c.verification,config.autoShift)&&!isForced(detectForced(c.releaseText,c.verification)))readyLanguages.add(canonicalLanguage(c.raw.lang));
      }
    }
    const ready=fetched.filter(f=>f.result.verification.ok && (!config.demoteForced || !isForced(detectForced(f.c.releaseText,f.result.verification))));
    if(deferTiming&&config.playbackDeadlineAt&&ready.length>0&&!videoReference&&!externalReference)break;
    if(deferTiming&&(playbackTimingChecks>=3||playbackTimingTries>=6))break;
    if(deferTiming&&readyLanguages.size>0&&queue.every(c=>readyLanguages.has(canonicalLanguage(c.raw.lang))))break;
    if(new Set(ready.map(f=>canonicalLanguage(f.c.raw.lang)+'|'+f.result.verification.contentHash)).size>=wanted)break;
  }
  const inspected=new Set(fetched.map(f=>f.c));
  // 2026-11-30: the answer ran out of time with rows never started (31% of answers had no row checked against the video):
  // start the next few downloads now, so the next open finds their files on disk and checks them at once. Only a real
  // playback (a file name or hash) warms, never download-limited sources, at most 3 rows and 12 at a time server-wide.
  if(deadlineHit&&readLocal&&config.playbackDeadlineAt&&(extras.filename||extras.videoHash))warmUnchecked(queue.slice(0,scanLimit+3).filter(c=>!attempted.has(c.raw)&&!quotaLimited(c)).slice(0,3),readLocal);
  // Rows from download-limited sources left unchecked (no file details, or the title's budget spent) stay listed:
  // they are downloaded and checked when picked, like deferred rows.
  const rest=candidates.filter(c=>!inspected.has(c)).map(c=>deferTiming||(config.playbackDeadlineAt&&quotaLimited(c))?c:({...c,dropped:'not verified'}));

  // Batches downloaded before a reference arrived were never assessed: assess
  // them now, which also drops failed downloads instead of listing them.
  const late=deferTiming&&(videoReference||externalReference)?fetched.filter(f=>!assessedTimings.has(f.c.raw.url)):[];
  if(late.length)for(const c of await assessTimings(late,extras,target,videoReference,externalReference,false,config.playbackDeadlineAt?config.playbackDeadlineAt-300:undefined,originalLanguage))assessedTimings.set(c.raw.url,c);
  const checked=deferTiming&&(videoReference||externalReference)
    ?fetched.map(({c,result})=>assessedTimings.get(c.raw.url)??{...c,verification:result.verification,...(!result.verification.ok?{dropped:result.blocked?'download not verified':'unusable download'}:{})})
    :await assessTimings(fetched,extras,target,videoReference,externalReference,!!config.playbackDeadlineAt&&!videoReference&&!externalReference,config.playbackDeadlineAt?config.playbackDeadlineAt-300:undefined,originalLanguage);
  return [...checked,...(deadlineHit?keepUnchecked(checked,rest.filter(c=>!attempted.has(c.raw)),config.maxResults):[]),...(deadlineHit?rest.filter(c=>attempted.has(c.raw)):rest)];
}

/** Ranks rows left uninspected below every inspected one. */
export const UNCHECKED_PENALTY = 5_000;

/** The deadline can stop inspection before enough rows survive; rather than an empty or short list, the best rows
 *  never downloaded fill the gap in each language, ranked below the inspected ones. (The scan ceiling stays a ceiling.) */
function keepUnchecked(checked:Candidate[],rest:Candidate[],maxResults:number):Candidate[]{
  const survivors=new Map<string,number>();
  for(const c of checked)if(!c.dropped){const lang=canonicalLanguage(c.raw.lang);survivors.set(lang,(survivors.get(lang)??0)+1);}
  const want=maxResults>0?maxResults:Infinity;
  return rest.map(c=>{
    if(c.dropped!=='not verified')return c;
    const lang=canonicalLanguage(c.raw.lang),have=survivors.get(lang)??0;
    if(have>=want)return c;
    survivors.set(lang,have+1);
    const {dropped:_dropped,...kept}=c;
    return {...kept,score:c.score-UNCHECKED_PENALTY,reasons:[...c.reasons,'not checked']};
  });
}

/** Rows of one language with the same release name from different sites are one file listed twice: the first stays.
 *  Two rows from the same site keep both (separate uploads). Names too short to tell files apart are left alone. */
/**
 * One row per file and language. A row checked here is known by its text; an unchecked row picked before
 * (selection-recheck.ts) is known by what that pick read: its text (one upload listed by several sites under other
 * release names is one row) and whether it fit this video (when its own check failed another file was served in its
 * place, so listing it again would repeat another row).
 */
export function withoutRepeatedFiles(rows:Candidate[],picked?:ReadonlyMap<string,{hash:string;misfit:boolean}>):Candidate[]{
  const key=(c:Candidate,hash?:string)=>canonicalLanguage(c.raw.lang)+'|'+(hash??c.raw.url);
  // Checked rows: one per identical file. A picked row is known by its words, so the same translation re-timed for
  // another release (each served synced to this video, so the same file in the end) is one row too. A copy known
  // only from a pick never pushes out the checked copy, whatever their order (ready rows are sorted up later):
  // Grey's Anatomy S15E01 AMZN, 2026-12-12, lost its "in sync" row to a higher-ranked mirror.
  const checkedWords=new Set(rows.filter(c=>c.verification?.textHash).map(c=>key(c,c.verification!.textHash)));
  const seen=new Set<string>(),seenWords=new Set<string>();
  return rows.filter(c=>{
    const hash=c.verification?.contentHash,known=hash?undefined:picked?.get(c.raw.url);
    if(known?.misfit)return false;
    if(known){
      const words=key(c,known.hash);
      if(checkedWords.has(words)||seenWords.has(words))return false;
      seenWords.add(words);return true;
    }
    const k=key(c,hash);
    if(seen.has(k))return false;
    seen.add(k);if(c.verification?.textHash)seenWords.add(key(c,c.verification.textHash));return true;
  });
}

export function withoutMirrors(rows:Candidate[]):Candidate[]{
  const seen=new Map<string,Set<string>>();
  return rows.filter(c=>{
    const name=c.releaseText.toLowerCase().replace(/\.(?:srt|ass|ssa|vtt|sub|zip)$/,'').replace(/[^\p{L}\p{N}]+/gu,'');
    if(name.length<12||c.raw.machineTranslated===true)return true;
    const key=canonicalLanguage(c.raw.lang)+'|'+name,source=verificationSource(c),sites=seen.get(key);
    if(!sites){seen.set(key,new Set([source]));return true;}
    if(sites.has(source))return true;
    sites.add(source);return false;
  });
}

/** A full subtitle whose last line comes before 60% of the video's last known line belongs to a shorter episode. */
export function endsTooEarly(timeline:number[],reference:VideoTimingReference):boolean{
  const videoEnd=Math.max(0,...[reference,...reference.alternatives??[]].map(t=>t.timeline.at(-1)??0));
  const last=timeline.at(-1);
  return timeline.length>=50&&last!==undefined&&videoEnd>=20*60&&last<videoEnd*.6;
}

/** Assess only the downloaded candidates; reused by the first-ready scan. */
async function assessTimings(
  fetched:Array<{c:Candidate;result:Fetched}>,extras:RequestExtras,target:ParsedRelease,
  videoReference?:VideoTimingReference,externalReference?:ExternalTimingReference,
  skipUnanchoredTiming=false,
  /** Playback lists stop exact-video alignment before this time; selection checks finish it. */
  timingDeadlineAt?:number,
  originalLanguage?:string,
):Promise<Candidate[]>{
  // Consensus alignment is synchronous and can starve the HTTP deadline timer.
  // A playback request without a verified reference cannot confirm video timing.
  if(skipUnanchoredTiming&&!videoReference&&!externalReference)return fetched.map(({c,result})=>({
    ...c,verification:result.verification,
    ...(!result.verification.ok?{dropped:result.blocked?'download not verified':'unusable download'}:{}),
  }));
  const alive = fetched.filter((f) => f.result.verification.ok);

  // Anchor on episode-title matches when any survived: a mislabelled arc can outnumber the right one,
  // so the plain medoid would penalise every correct file.
  const full=alive.filter(f=>!isForced(detectForced(f.c.releaseText,f.result.verification)));
  const usable=full.length?full:alive;
  const hashAnchor=usable.find(f=>hasHashMatch(f.c.raw,extras));
  // Every pair is compared here, file by file, so 48 files never hold the server; the votes below then only look up.
  if(!videoReference&&!hashAnchor)for(const f of usable){
    await breathe('subtitle_vote');
    for(const o of usable)if(o!==f&&o.result.timeline.length>=5&&f.result.timeline.length>=5)sameRate(f.result.timeline,o.result.timeline);
  }
  const identityAnchor=!videoReference&&!hashAnchor?identityReference(usable.filter(f=>f.c.identity).map(f=>f.result.timeline)):null;
  const releaseCut=!videoReference&&!hashAnchor&&!identityAnchor?releaseMatchedReference(usable.map(f=>({parsed:f.c.parsed,timeline:f.result.timeline})),target):null;
  const releaseAnchor=usable.find(f=>
    target.group && target.source && f.c.parsed.group===target.group && f.c.parsed.source===target.source &&
    (!target.resolution || f.c.parsed.resolution===target.resolution) &&
    (!target.videoCodec || !f.c.parsed.videoCodec || target.videoCodec===f.c.parsed.videoCodec) &&
    (!target.edition || !f.c.parsed.edition || target.edition===f.c.parsed.edition));
  // Exact video evidence always outranks metadata and subtitle consensus.
  const { reference, support } = videoReference
    ? {reference:videoReference.timeline,support:1}
    : hashAnchor ? {reference:hashAnchor.result.timeline,support:1}
    : identityAnchor ? {reference:identityAnchor,support:1}
    : releaseCut ?? (releaseAnchor ? {reference:releaseAnchor.result.timeline,support:1}
    : consensusTimeline(usable.map(f=>f.result.timeline)));
  const timingSource=videoReference?'embedded' as const:hashAnchor?'hash' as const:identityAnchor?'identity' as const:(releaseCut||releaseAnchor)?'release' as const:undefined;

  // With no majority behind the anchor there is nothing to measure against, so
  // report timings as unknown rather than inventing corrections from noise.
  const anchored = support >= 0.5;

  // Share of the other usable subtitles whose lines start at the same moments (rate 1, within CONSENSUS_MAX_OFFSET).
  const inSync=!videoReference&&!hashAnchor&&usable.length>=3?new Map(usable.map(f=>{
    const others=usable.filter(o=>o.result.timeline!==f.result.timeline);
    const same=others.filter(o=>{const a=sameRate(f.result.timeline,o.result.timeline);return a.agreement>=SAME_CUT_AGREEMENT&&Math.abs(a.offset)<=CONSENSUS_MAX_OFFSET;}).length;
    return [f.result.timeline,others.length?same/others.length:0] as const;
  })):undefined;
  const verified: Candidate[] = [];
  for (const { c, result } of fetched) {
    await breathe('list_timing');
    if (result.verification.ok) {
      // A reference cannot confirm its own timing. Compare it to another
      // independently downloaded timeline that agrees with it instead.
      const comparison = result.timeline === reference
        ? alive.find(f => f.result.timeline !== reference && sameRate(f.result.timeline, reference).agreement >= SAME_CUT_AGREEMENT)?.result.timeline
        : reference;
      let verification = videoReference ? await withVideoTimingPaced('list_timing',result.verification,result.timeline,result.cues,videoReference,{deadlineAt:timingDeadlineAt,language:c.raw.lang,originalLanguage}) : anchored && comparison
        ? withAlignment(result.verification, result.timeline, comparison,undefined,false,result.cues,
          alive.find(f => f.result.timeline === comparison)?.result.cues)
        : result.verification;
      verification={...verification,timingAnchored:timingSource==='embedded'||timingSource==='hash',timingSource};
      // The chosen reference sets the timing; never move it toward a follower.
      if (comparison && result.timeline === reference && verification.agreement !== undefined) {
        verification = { ...verification, offset: 0, rate: 1, maxMovement: 0, differentCut: false, groupConsistent: undefined };
      }
      verification=withExternalTiming(verification,result.timeline,result.cues,videoReference,externalReference);
      // A previous video's saved correction cannot validate a new video through filename/consensus alone.
      if(c.raw.syncFallback===true&&isTrustedSubtitleOrigin(c.raw)&&!videoReference&&!externalReference&&verification.timingSource!=='hash')verification={...verification,timingAnchored:false,timingSource:undefined,agreement:undefined,offset:undefined,rate:undefined,differentCut:undefined,groupConsistent:undefined};
      // Ends long before the video does (lines stop at 46 min of a 94-min episode): another, shorter episode.
      if(videoReference&&!videoReference.speech&&endsTooEarly(result.timeline,videoReference)&&!isForced(detectForced(c.releaseText,result.verification))){
        verified.push({...c,verification,dropped:'wrong episode',reasons:[...c.reasons,'ends before the video']});
        continue;
      }
      const next: Candidate = { ...c, verification, ...(verification.timingSource==='embedded'&&verification.agreement!==undefined?{reasons:[...c.reasons,'video timing reference']}:{}) };
      // The video itself outranks any hash claim: a measured mismatch even after
      // correction takes the hash bonus back, so the claim cannot outrank others.
      const hash=hashBonus(c.raw,extras);
      if(hash>0&&verification.timingSource==='embedded'&&Number.isFinite(verification.agreement)&&!timingReady(verification,true)&&!partialTiming(verification)){
        next.score-=hash;
        next.reasons=[...next.reasons.filter(r=>r!=='exact file match'),'hash contradicted by video'];
      }

      if (
        verification.timingAnchored && verification.agreement !== undefined &&
        reference.length > 0 &&
        result.timeline !== reference &&
        !isTrustworthy({
          offset: verification.offset ?? 0,
          rate: verification.rate ?? 1,
          agreement: verification.agreement,
          differentCut: verification.differentCut,
          groupConsistent: verification.groupConsistent,
        })
      ) {
        next.score -= 60;
        next.reasons = [...next.reasons, 'timing mismatch'];
      }
      // No video or fingerprint evidence: a subtitle timed like most of the others ranks a little higher.
      // Ranking only (nothing is shifted, the label stays unconfirmed), and below any release-name weight,
      // so a subtitle for your release (e.g. the one BluRay among WEB copies) is not outvoted.
      // Counted per subtitle, not against the vote's reference: one shifted by seconds still "agrees" in the vote.
      if(!videoReference&&!hashAnchor&&inSync){
        const share=inSync.get(result.timeline)??0;
        if(share>=0.5){next.score+=Math.round(CONSENSUS_BONUS*share);next.consensus=true;}
      }
      verified.push(next);
      continue;
    }

    verified.push({ ...c, verification: result.verification, dropped: result.blocked?'download not verified':'unusable download' });
  }

  return verified;
}

export interface PipelineResult {
  /** Internal final URLs with verified timing, used to merge provider groups safely. */
  readyUrls?:string[];
  timingTiers?:Record<string,number>;
  /** Final URLs of AI translations, which are always listed after human subtitles. */
  machineUrls?:string[];
  /** Provenance of each returned row by final URL; never sent to clients. */
  origins?:Record<string,SubtitleOrigin|undefined>;
  /** Support: provider and timing check of each returned row by final URL; never sent to clients. */
  rowSources?:Record<string,{source:string;timing?:string;offset?:number;agreement?:number;error?:string}>;
  subtitles: Array<{ id: string; url: string; lang: string; label?: string }>;
  stats: {
    received: number;
    dropped: number;
    returned: number;
    verified: number;
    timingReady?: number;
    inspected?: number;
    /** Downloads made to check rows, per source (opensubtitles-api, subdl, …), for support questions about quotas. */
    inspectedBySource?: Record<string, number>;
    verificationFailures?: Array<{source:string;status:number|null;providerStatus?:number;code?:string;error?:string}>;
    target: ParsedRelease;
  };
}

/**
 * Cap per language, not globally: a global cap after mixed ranking can drop every wanted language
 * (Interstellar on OpenSubtitles v3 returned six other languages). Relative order is preserved.
 */
export function capPerLanguage<T extends { raw: { lang: string } }>(
  ordered: T[],
  max: number,
): T[] {
  const seen = new Map<string, number>();
  const kept: T[] = [];
  for (const c of ordered) {
    const key = canonicalLanguage(c.raw.lang);
    const n = seen.get(key) ?? 0;
    if (n >= max) continue;
    seen.set(key, n + 1);
    kept.push(c);
  }
  return kept;
}

/** Requested episode identity from the Stremio id (and Cinemeta); overrides what the filename parses to. */
export interface RequestIdentity {
  /** The requested media id (tt1:2:3): provider downloads teach the ad memory which lines repeat across titles. */
  mediaId?:string;
  /** The app sent no file name or fingerprint: weak ranking hints (no-details-priors.ts). Ignored once either is known. */
  noDetails?:NoDetailsPriors;
  readLocal?:(url:string,timeoutMs:number)=>Promise<string|undefined>;
  /** True when this server already holds the row's file, so a check spends no provider download. */
  isStored?:(url:string)=>Promise<boolean>;
  /** Title's original language (TMDB); ranks embedded timing tracks. */
  originalLanguage?:string;
  mediaTitle?: string;
  /** Trusted local artifacts, keyed by their download URL; never read from upstream metadata. */
  localSubtitles?: ReadonlyMap<string, string>;
  timingReference?:VideoTimingReference;
  /** Downloads started by prefetchVerification while the request waited for its video reference. */
  prefetched?:ReadonlyMap<string,Promise<Fetched>>;
  /** Read the exact-video cache again after asynchronous provider work. */
  refreshTimingReference?:()=>VideoTimingReference|undefined;
  /** Share pending exact-video preparation, bounded by the caller's deadline. */
  waitForTimingReference?:(deadline:number)=>Promise<VideoTimingReference|undefined>;
  /** Server-only confirmations keyed by inspected local bytes and the exact video hash. */
  verifiedTimings?:ReadonlyMap<string,NonNullable<Candidate['verification']>>;
  externalTimingReference?:ExternalTimingReference;
  timingStatus?:'ready'|'timeout'|'unavailable';
  onAutomaticSync?:(repair:{url:string;agreement:number;bodyHash:string;body:string;offset:number;rate:number})=>void;
  /** A checked file's voices hint at step-wise drift but are too few to prove it: read the extra audio windows (once). */
  onDenserAudio?:()=>void;
  /** A listed subtitle was moved a second or more by the file's own tracks: check those tracks against the voices. */
  onTrackCheck?:()=>void;
  /** Provider files picked for this video before (selection-recheck.ts), keyed by provider URL: their text hash, and
   *  whether their own check failed so another file was served in their place. */
  pickedRows?:ReadonlyMap<string,{hash:string;misfit:boolean}>;
  /** Stop eager inspection after a ready result in each language; others sync on selection. */
  deferTiming?:boolean;
  /** Install + title: download-limited checks share one budget across this title's requests for 10 minutes. */
  budgetScope?:string;
  onSelection?:(file:{machineTranslated?:boolean;/** Our own (first-party/builtin) human row: may be published to the shared sync library. */shareable?:boolean;originalLanguage?:string;url:string;original:string;sourceUrl?:string;filename:string;language:string;verification:NonNullable<Candidate['verification']>;alternatives:SelectionAlternative[];
    /** Unchecked same-language rows to try when this one cannot be downloaded. */backupUrls?:string[];
    /** The site charged for each of these links (this row and its backups) that spends a quota. */limitedSites?:Record<string,string>;
    /** The backups that are our own human rows (see shareableRow); only their bodies may be shared. */shareableBackups?:string[];
    /** A row from a download-limited source listed without a check (no file details or budget spent). */unchecked?:boolean})=>string|undefined;
  onPreparedSubtitle?:(file:{url:string;body:string;filename:string})=>void;
  season?: number;
  episode?: number;
  /** The requested episode counted from the series start, for absolutely numbered anime releases. */
  absoluteEpisode?: number;
  /** Season and number the subtitle sites file this episode under (site-seasons.ts). */
  alternate?: {season:number;episode:number};
  episodeTitle?: string;
  /** Keywords naming the requested arc (anime filed across season numbers). */
  arcKeywords?: string[];
  /** Keywords naming a different arc of the same anime. */
  foreignArcKeywords?: string[];
  /** Titles of the series' other episodes (Cinemeta). */
  otherEpisodeTitles?: string[];
  /** The title is anime, whose releases may be filed under a different season. */
  anime?: boolean;
}

async function rankSubtitles(subs:RawSubtitle[],extras:RequestExtras,config:Config,identity:RequestIdentity):Promise<{target:ParsedRelease;ranked:Candidate[]}>{
  const parsed = await parseRelease(extras.filename ?? '');
  const target: ParsedRelease = {
    ...parsed,
    season: identity.season ?? parsed.season,
    episode: identity.episode ?? parsed.episode,
  };
  // "Filter hearing-impaired": SDH files go (by release name or the provider's own flag); otherwise they rank as any other.
  // Files already found in another alphabet than their label (24 h) are dropped before any download.
  const candidates = (await buildCandidates(subs)).filter(c => (!config.removeHearingImpaired || !(c.parsed.sdh || c.raw.hearingImpaired === true)) && !knownWrongLanguage(c.raw.url, c.raw.lang));

  const scored = scoreAll(candidates, target, extras, {
    preferSubbed: true,
    demoteSdh: false,
    dropMismatches: config.dropMismatches,
    dropOtherLangs: config.dropOtherLangs,
    ...(config.langPref.length ? { langPref: config.langPref } : {}),
    ...(identity.episodeTitle !== undefined ? { episodeTitle: identity.episodeTitle } : {}),
    ...(identity.absoluteEpisode !== undefined ? { absoluteEpisode: identity.absoluteEpisode } : {}),
    ...(identity.alternate ? { alternate: identity.alternate } : {}),
    ...(identity.arcKeywords ? { arcKeywords: identity.arcKeywords } : {}),
    ...(identity.foreignArcKeywords ? { foreignArcKeywords: identity.foreignArcKeywords } : {}),
    ...(identity.otherEpisodeTitles?.length ? { otherEpisodeTitles: identity.otherEpisodeTitles } : {}),
    ...(identity.anime ? { anime: true } : {}),
  });
  return {target,ranked:rank(extras.filename||extras.videoHash?scored:applyPriors(scored,identity.noDetails))};
}

/** Start the first queued downloads while the video reference is still loading. */
export async function prefetchVerification(subs:RawSubtitle[],extras:RequestExtras,config:Config,identity:RequestIdentity={},count=2):Promise<Map<string,Promise<Fetched>>>{
  const started=new Map<string,Promise<Fetched>>();
  if(!config.verify||count<1)return started;
  const {ranked}=await rankSubtitles(subs,extras,config,identity);
  const stored=await storedRows(ranked,identity.isStored);
  const deadline=verificationDeadline(config);
  // One limited file per language: whether a second is worth its download is known only after the first was read.
  const limited=new Set(ranked.filter(c=>stored.has(c.raw.url)).map(c=>canonicalLanguage(c.raw.lang)));
  for(const c of verificationQueue(ranked,config,extras,identity.budgetScope,withoutDetails(config,extras,identity.timingReference,identity.externalTimingReference),stored)){
    if(started.size>=count)break;
    if(config.playbackDeadlineAt&&quotaLimited(c)&&!stored.has(c.raw.url)){const lang=canonicalLanguage(c.raw.lang);if(limited.has(lang))continue;limited.add(lang);}
    if(!identity.localSubtitles?.has(c.raw.url)&&!stored.has(c.raw.url))spend(identity.budgetScope,c,!!config.playbackDeadlineAt);
    started.set(c.raw.url,downloadForVerification(c,config,deadline,identity.localSubtitles,identity.readLocal));
  }
  return started;
}

/** Name-ranked rows without inspection, for when the full pipeline fails: a ranked list beats an empty one. */
export async function fallbackPipeline(subs:RawSubtitle[],extras:RequestExtras,config:Config,identity:RequestIdentity={}):Promise<PipelineResult>{
  let target:ParsedRelease={sdh:false,dub:false,parser:'none',confidence:0},ordered:Candidate[]=[];
  try{({target,ranked:ordered}=await rankSubtitles(subs,extras,config,identity));}
  catch{ordered=subs.filter(s=>langMatches(s.lang,config.langPref.length?config.langPref:undefined)).map(raw=>({raw,parsed:target,releaseText:releaseTextOf(raw),score:0,reasons:[]}));}
  if(config.maxResults>0)ordered=capPerLanguage(ordered,config.maxResults);
  const subtitles=ordered.map((c,i)=>({id:c.raw.id+(ordered.findIndex(o=>o.raw.id===c.raw.id)<i?' · '+String(i+1):''),url:c.raw.url,lang:stremioLanguage(c.raw.lang)}));
  return {subtitles,stats:{received:subs.length,dropped:subs.length-subtitles.length,returned:subtitles.length,verified:0,target}};
}

export async function runPipeline(
  subs: RawSubtitle[],
  extras: RequestExtras,
  config: Config,
  identity: RequestIdentity = {},
): Promise<PipelineResult> {
  const {target,ranked}=await rankSubtitles(subs,extras,config,identity);
  let ordered = ranked;
  let inspections:Candidate[]=[];
  const inspectedContent=identity.onAutomaticSync||identity.onPreparedSubtitle||identity.onSelection?new Map<string,string>():undefined;

  if (config.verify && ordered.length > 0) {
    let checked = await verifyTop(ordered, config, identity.mediaId?{...extras,adLearnId:identity.mediaId}:extras, target,identity.timingReference,identity.localSubtitles,inspectedContent,identity.externalTimingReference,identity.deferTiming===true&&!!identity.onSelection,identity.readLocal,identity.refreshTimingReference,identity.waitForTimingReference,identity.originalLanguage,identity.prefetched,identity.budgetScope,identity.isStored);
    if(!identity.timingReference&&!identity.externalTimingReference&&identity.verifiedTimings)checked=checked.map(c=>{const remembered=identity.verifiedTimings?.get(c.raw.url);return c.verification?.ok&&identity.localSubtitles?.has(c.raw.url)&&remembered?{...c,verification:{...c.verification,...remembered}}:c;});
    inspections=checked;
    if(checked.some(c=>c.verification?.speechNeedsMore===true))identity.onDenserAudio?.();
    if(identity.timingReference&&!identity.timingReference.speech&&!identity.timingReference.voiceChecked&&checked.some(c=>{const v=c.verification;return v?.timingSource==='embedded'&&v.speechTiming!==true&&(v.shiftVerified===true||v.lineRetime===true)&&(v.maxMovement??Math.abs(v.offset??0))>=1;}))identity.onTrackCheck?.();

    if (config.demoteForced) {
      // Forced tracks (signs only) are demoted; detected after verification since cue count works whatever the name.
      checked = checked.map((c) => {
        const signals = detectForced(c.releaseText, c.verification);
        if (!isForced(signals)) return c;
        return {
          ...c,
          score: c.score - 400,
          reasons: [...c.reasons, 'forced'],
        };
      });
    }

    ordered = checked;
  }

  // A step-wise retime exists only when the file is reopened through selection
  // and is SRT; otherwise it must not be claimed as synced or ranked as ready.
  ordered=ordered.map(c=>c.verification?.lineRetime!==true||(config.autoShift&&config.publicUrl&&identity.onSelection&&inspectedContent?.has(c.raw.url)&&!isAssBody(inspectedContent.get(c.raw.url)))?c:{...c,verification:{...c.verification,lineRetime:undefined}});

  // Only local published bytes tied to this exact fingerprint carry stored timing evidence.
  ordered=ordered.map(c=>{if(c.raw.sharedSync!==true||!identity.localSubtitles?.has(c.raw.url)||!extras.videoHash||c.raw.moviehash!==extras.videoHash.toLowerCase())return c;const content=identity.localSubtitles.get(c.raw.url)!,checked=inspectContent(Buffer.from(content));return {...c,verification:{...checked.verification,timingAnchored:true,timingSource:'embedded' as const,offset:0,rate:1,agreement:Number(c.raw.syncAgreement),runnerUp:0,differentCut:false,maxMovement:0,groupConsistent:true}};});
  ordered=rank(applyTimingScore(ordered,config.autoShift));
  // Timed from a file guessed from the TorBox account or AIOStreams' log (the app named none): shown as a guess, not a confirmed sync.
  if(extras.videoGuess)ordered=ordered.map(c=>videoBackedTiming(c.verification)?{...c,raw:{...c.raw,videoGuess:extras.videoGuess==='log'?'log':true}}:c);
  // Hide AI subtitles: a checked file whose own text reads as machine translation goes too, though its source never said so.
  if(config.hideProviderAi)ordered=ordered.filter(c=>{const body=c.raw.machineTranslated===true?undefined:inspectedContent?.get(c.raw.url);return body===undefined||!looksMachineTranslated(body);});
  if(config.verify)ordered=withoutRepeatedFiles(ordered,identity.pickedRows);

  // Keep the ready file above unchecked metadata matches in deferred mode.
  ordered.sort((a,b)=>timingTier(b.verification,config.autoShift)-timingTier(a.verification,config.autoShift));

  // Keep hidden, inspected candidates available for selection-time recovery,
  // including when the viewer chooses a single result per language.
  const selectionPool=ordered;
  // The same file listed by two sites (SubDL and Subsource share uploads; OpenSubtitles mirrors) took two of the few
  // rows: keep the first of each language + release name + other site. They stay in selectionPool as backups.
  ordered=withoutMirrors(ordered);
  if(config.preferSynced)ordered=preferSyncedSubtitles(ordered,c=>timingReady(c.verification,config.autoShift),c=>c.raw.lang);
  if (config.maxResults > 0) ordered = capPerLanguage(ordered, config.maxResults);

  // Serve corrected files for candidates we downloaded; if our fetch was refused, the client gets the original URL.
  if (config.publicUrl) {
    ordered = ordered.map((c) => {
      const v = c.verification;
      if (!v?.ok) {
        // unchecked rows (deferred, or from a download-limited source left unchecked) are checked and cleaned when picked
        if(!v&&(identity.deferTiming||(config.playbackDeadlineAt&&quotaLimited(c)))&&identity.onSelection&&isFetchableUrl(c.raw.url)){
          const flags=cleanupFlags(config,c.raw)+(canonicalLanguage(c.raw.lang)==='ar'?'a':'');
          const url=`${config.publicUrl}${buildShiftPath({offset:0,rate:1,url:c.raw.url,flags})}`;
          const alternatives:SelectionAlternative[]=selectionPool.filter(next=>next.verification?.ok&&canonicalLanguage(next.raw.lang)===canonicalLanguage(c.raw.lang)&&inspectedContent?.has(next.raw.url)&&!isForced(detectForced(next.releaseText,next.verification))).slice(0,3).map(next=>({original:inspectedContent!.get(next.raw.url)!,language:next.raw.lang,...(shareableRow(next.raw)?{shareable:true}:{}),filename:compactSubtitleFilename(next.releaseText,{targetFilename:extras.filename,title:identity.mediaTitle,season:identity.season,episode:identity.episode})}));
          // the next unchecked rows in this language, in list order, in case this provider cannot deliver the file
          // (other sites first: one that refuses this file, such as OpenSubtitles with a 401, refuses its other files too)
          const candidates=selectionPool.filter(next=>next!==c&&!next.verification&&canonicalLanguage(next.raw.lang)===canonicalLanguage(c.raw.lang)&&!next.raw.machineTranslated&&isFetchableUrl(next.raw.url));
          const sites=new Set([c.raw.upstream]),otherSites=candidates.filter(next=>!sites.has(next.raw.upstream)&&!!sites.add(next.raw.upstream));
          const backups=[...otherSites,...candidates.filter(next=>!otherSites.includes(next))].slice(0,3);
          const limitedSites=Object.fromEntries([c,...backups].filter(quotaLimited).map(next=>[next.raw.url,verificationSource(next)]));
          const backupUrls=backups.map(next=>next.raw.url),shareableBackups=backups.filter(next=>shareableRow(next.raw)).map(next=>next.raw.url);
          const unchecked=!identity.deferTiming&&!!config.playbackDeadlineAt&&quotaLimited(c);
          const selectionUrl=identity.onSelection({...(c.raw.machineTranslated?{machineTranslated:true}:{}),...(shareableRow(c.raw)?{shareable:true}:{}),...(identity.originalLanguage?{originalLanguage:identity.originalLanguage}:{}),url,original:'',sourceUrl:c.raw.url,language:c.raw.lang,verification:{ok:true,status:200},alternatives,...(backupUrls.length?{backupUrls}:{}),...(Object.keys(limitedSites).length?{limitedSites}:{}),...(shareableBackups.length?{shareableBackups}:{}),...(unchecked?{unchecked:true}:{}),filename:compactSubtitleFilename(c.releaseText,{targetFilename:extras.filename,title:identity.mediaTitle,season:identity.season,episode:identity.episode})});
          return {...c,raw:{...c.raw,url:selectionUrl??(unchecked?url:c.raw.url),...(selectionUrl?{selectionRecheck:true}:{})}};
        }
        // A provider file served as it came (/file/…) carries no install settings: when the install converts styled
        // subtitles, it goes through a shift link at offset 0 so the conversion (the `s` flag) still happens.
        const plainFile=!!config.convertAss&&!!config.publicUrl&&c.raw.url.startsWith(config.publicUrl+'/file/');
        if(!identity.localSubtitles?.has(c.raw.url) && isFetchableUrl(c.raw.url) && (plainFile || !config.verify && canonicalLanguage(c.raw.lang)==='ar'))return {...c,raw:{...c.raw,url:`${config.publicUrl}${buildShiftPath({offset:0,rate:1,url:c.raw.url,flags:cleanupFlags(config,c.raw)+'a'})}`}};
        return c;
      }
      const shift = { offset: v.offset ?? 0, rate: v.rate ?? 1 };
      // Within one second already counts as synced; shift it only when that clearly tightens it.
      const needsShift = config.autoShift && (v.withinSecond!==true||v.shiftImproves===true) && timingReady(v,true) && v.timingAnchored===true && v.offset !== undefined && v.rate !== undefined && isShiftSafeToApply(shift, v.agreement, {
        ...shift,
        agreement: v.agreement ?? 0,
        ...(v.runnerUp !== undefined ? { runnerUp: v.runnerUp } : {}),
        differentCut: v.differentCut,
        groupConsistent: v.groupConsistent,
        maxMovement: v.maxMovement,
      }) || (config.autoShift && timingReady(v,true) && v.shiftVerified===true && v.offset !== undefined && v.rate !== undefined);
      const hasAds = (v.adCues ?? 0) > 0;
      const badEncoding = v.encodingRepaired === true;

      let flags = cleanupFlags(config,c.raw,v);
      const needsCleanup = flags.replace(/k/g,'').length > 0;
      const hasPrepared=!!(identity.onPreparedSubtitle||identity.onAutomaticSync)&&inspectedContent?.has(c.raw.url);
      const lineRetime = config.autoShift && v.lineRetime===true && timingReady(v,true);
      if ((!needsShift && !lineRetime && !hasAds && !badEncoding && !needsCleanup && !hasPrepared) || !isFetchableUrl(c.raw.url)) {
        return c;
      }

      // Cleanup can proxy a file even without an independent timing reference.
      const applied = needsShift ? shift : { offset: 0, rate: 1 };
      // Preserve the Arabic decoding hint when the original is fetched again for playback.
      if (canonicalLanguage(c.raw.lang) === 'ar') flags += 'a';
      const reasons = [...c.reasons];
      if (needsShift || lineRetime) reasons.push('timing corrected');
      if (hasAds) reasons.push('ads removed');
      if (badEncoding) reasons.push('encoding fixed');
      if (flags.includes('h')) reasons.push('HI tags removed');
      if (flags.includes('u')) reasons.push('caps fixed');
      if (flags.includes('o')) reasons.push('OCR fixed');
      if (flags.includes('v')) reasons.push('overlaps merged');
      const repairedUrl=`${config.publicUrl}${buildShiftPath({ ...applied, url: c.raw.url, flags })}`;
      const original=inspectedContent?.get(c.raw.url);
      if(original!==undefined){
        const body=rewriteSubtitle(original,{...applied,url:c.raw.url,flags});
        if(needsShift||(identity.deferTiming&&timingReady(v,config.autoShift)))identity.onPreparedSubtitle?.({url:repairedUrl,body,filename:compactSubtitleFilename(c.releaseText,{targetFilename:extras.filename,title:identity.mediaTitle,season:identity.season,episode:identity.episode})});
        // Only our own rows or local bytes may publish an automatic sync for others.
        // Machine translations (incl. the owner's private uploads) never enter the shared library: they need admin review.
        const trusted=(isTrustedSubtitleOrigin(c.raw)||!!identity.localSubtitles?.has(c.raw.url))&&c.raw.machineTranslated!==true&&c.raw.sharedAi!==true&&c.raw.providerAi!==true;
        if(trusted&&(needsShift||(c.raw.syncFallback===true&&timingReady(v,config.autoShift)))&&(v.timingSource==='embedded'||(c.raw.syncFallback===true&&['hash','release'].includes(String(v.timingSource))))&&extras.videoHash&&/^[a-f0-9]{16}$/i.test(extras.videoHash)&&canonicalLanguage(c.raw.lang)==='ar'&&(c.raw.sharedSync!==true||c.raw.syncFallback===true)){const shared=sharedSyncBody(original,{...applied,url:c.raw.url,flags},body);identity.onAutomaticSync?.({url:repairedUrl,agreement:v.agreement!,body:shared,offset:applied.offset,rate:applied.rate,bodyHash:createHash('sha256').update(shared).digest('hex')});}
      }
      const alternatives:SelectionAlternative[]=[];
      if(identity.onSelection&&original!==undefined){
        const seen=new Set([original]);
        for(const next of selectionPool){
          if(alternatives.length===3)break;
          if(next===c||canonicalLanguage(next.raw.lang)!==canonicalLanguage(c.raw.lang)||!next.verification?.ok||next.raw.machineTranslated===true||isForced(detectForced(next.releaseText,next.verification)))continue;
          const content=inspectedContent?.get(next.raw.url);if(content===undefined||seen.has(content))continue;
          seen.add(content);alternatives.push({original:content,language:next.raw.lang,...(shareableRow(next.raw)?{shareable:true}:{}),filename:compactSubtitleFilename(next.releaseText,{targetFilename:extras.filename,title:identity.mediaTitle,season:identity.season,episode:identity.episode})});
        }
      }
      const selectionUrl=original===undefined?undefined:identity.onSelection?.({...(c.raw.machineTranslated?{machineTranslated:true}:{}),...(shareableRow(c.raw)?{shareable:true}:{}),...(identity.originalLanguage?{originalLanguage:identity.originalLanguage}:{}),url:repairedUrl,original,language:c.raw.lang,verification:v,alternatives,filename:compactSubtitleFilename(c.releaseText,{targetFilename:extras.filename,title:identity.mediaTitle,season:identity.season,episode:identity.episode})});
      // A step-wise retime is built when the subtitle is opened; without that path it cannot be claimed.
      if (lineRetime && !selectionUrl) return { ...c, verification: { ...v, lineRetime: undefined }, raw: { ...c.raw, url: repairedUrl }, reasons: reasons.filter(r => r !== 'timing corrected') };
      return {
        ...c,
        raw: { ...c.raw, url: selectionUrl??repairedUrl,...(selectionUrl?{selectionRecheck:true}:{}) },
        reasons,
      };
    });
  }

  const usedIds=new Set<string>();
  // Label inputs first: a custom formatter may leave rows out ({tools.hideResult}), and the rest are ranked without gaps.
  const prepared = ordered.map(c => {
    const labelled={...c,raw:{...c.raw,timingContext:!extras.videoHash&&!extras.filename&&!extras.clickedFile?'missing-video-details':identity.timingStatus==='timeout'?'reference-timeout':'reference-unavailable',...(identity.mediaTitle?{title:identity.mediaTitle}:{}),displayFilename:compactSubtitleFilename(c.releaseText,{targetFilename:extras.filename,title:identity.mediaTitle,season:identity.season,episode:identity.episode})}};
    // An opaque provider ID is not a subtitle filename.
    labelled.filenameMatch=c.releaseText===c.raw.id&&!c.raw.releaseName&&!c.raw.fileName&&!c.raw.title&&!c.raw.label?undefined:filenameMatchPercent(c.releaseText,extras.filename);
    return {c,labelled};
  }).filter(({labelled},i)=>!(config.relabel&&formatterHidesResult(labelled,i+(config.resultRankStart??0),config.resultRankTotal??ordered.length,config.resultLocale??'en',config.resultFormat)));
  const subtitles = prepared.map(({c,labelled}, i) => {
    const label = config.relabel ? buildRowLabel(labelled, i+(config.resultRankStart??0), config.resultRankTotal??prepared.length, config.resultLocale, config.resultFormat) : undefined;
    let id=label??c.raw.id;
    if(usedIds.has(id))id+=' · '+String(i+1);
    usedIds.add(id);
    return {
      // Older pickers display the ID and ignore label. The rank keeps these
      // descriptive IDs unique without changing the standard language code.
      id,
      url: c.raw.url,
      // Clients use the language code to filter and select subtitle tracks.
      lang: stremioLanguage(c.raw.lang),
      // Consumers such as Collection+ can format by filename without parsing
      // our display label (whose percentage may describe timing instead).
      ...(c.raw.releaseName||c.raw.fileName||c.raw.title||c.raw.label?{releaseName:c.releaseText}:{}),
      ...(label ? { label } : {}),
    };
  });

  return {
    subtitles,
    timingTiers:Object.fromEntries(ordered.map(c=>[c.raw.url,timingTier(c.verification,config.autoShift)])),
    origins:Object.fromEntries(ordered.map(c=>[c.raw.url,c.raw.origin])),
    rowSources:Object.fromEntries(ordered.map(c=>{const v=c.verification;return [c.raw.url,{source:verificationSource(c),...(v?.timingSource?{timing:String(v.timingSource)}:{}),...(Number.isFinite(v?.offset)?{offset:Math.round(v!.offset!*100)/100}:{}),...(Number.isFinite(v?.agreement)?{agreement:Math.round(v!.agreement!*100)/100}:{}),...(v&&!v.ok&&v.error?{error:String(v.error).slice(0,160)}:{})}];})),
    readyUrls:ordered.filter(c=>timingReady(c.verification,config.autoShift)).map(c=>c.raw.url),
    machineUrls:ordered.filter(c=>c.raw.machineTranslated===true||c.raw.sharedAi===true||c.raw.wyzieAiCached===true).map(c=>c.raw.url),
    stats: {
      received: subs.length,
      dropped: subs.length - ordered.length,
      returned: ordered.length,
      verified: ordered.filter((c) => c.verification?.ok).length,
      timingReady: ordered.filter(c=>timingReady(c.verification,config.autoShift)).length,
      inspected:inspections.filter(c=>c.verification).length,
      inspectedBySource:inspections.filter(c=>c.verification).reduce<Record<string,number>>((n,c)=>{const k=verificationSource(c);n[k]=(n[k]??0)+1;return n;},{}),
      verificationFailures:inspections.filter(c=>c.verification && !c.verification.ok).map(c=>({source:String(c.raw.upstream??c.raw.source??'unknown'),status:c.verification!.status,providerStatus:c.verification!.providerStatus,code:c.verification!.failureCode,error:c.verification!.error})),
      target,
    },
  };
}
