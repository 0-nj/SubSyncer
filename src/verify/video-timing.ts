import type {Verification} from '../types.js';
import type {VideoTimingReference,VideoTimingTrack} from '../video-sync/service.js';
import {withAlignment} from './fetch.js';
import type {CueInterval} from './groups.js';
import {timingReady} from '../label/timing.js';
import {TimingCache,timingCacheDir,timingKey,SUBTITLE_RESULT_CACHE_POLICY} from '../video-sync/cache.js';
import {join} from 'node:path';
import {canonicalLanguage} from '../languages.js';
import {planLineRetime,retimeTimeline,type RetimePlan} from './line-retime.js';
import {plausibleRates} from './cues.js';
import {breathe} from '../breathe.js';
import {withSpeechTiming,speechRetimePlan} from './speech-timing.js';

const metricKeys=['offset','rate','agreement','runnerUp','differentCut','maxMovement','groupConsistent','groupCoverage','withinSecond','shiftImproves','shiftVerified','lineRetime'] as const;
type TimingMetrics=Pick<Verification,typeof metricKeys[number]>;
const validMetrics=(value:unknown):value is TimingMetrics=>{
 const v=value as TimingMetrics;
 return !!v&&typeof v==='object'&&Object.keys(v).every(k=>metricKeys.includes(k as typeof metricKeys[number]))&&
  [v.offset,v.rate,v.agreement].every(Number.isFinite)&&v.rate!>0&&v.agreement!>=0&&v.agreement!<=1&&
  ['runnerUp','maxMovement','groupCoverage'].every(k=>v[k as keyof TimingMetrics]===undefined||Number.isFinite(v[k as keyof TimingMetrics]))&&
  ['differentCut','groupConsistent','withinSecond','shiftImproves','shiftVerified','lineRetime'].every(k=>v[k as keyof TimingMetrics]===undefined||typeof v[k as keyof TimingMetrics]==='boolean');
};
let measurements:TimingCache<TimingMetrics>|undefined;
/** Share of `a`'s onsets that have an onset in `b` within `tolerance` seconds; both sorted. */
function covered(a:number[],b:number[],tolerance:number):number{
 let j=0,hits=0;
 for(const t of a){while(j<b.length&&b[j]!<t-tolerance)j++;if(j<b.length&&Math.abs(b[j]!-t)<=tolerance)hits++;}
 return a.length?hits/a.length:0;
}
/** Translations from one timing master need one alignment; distinct timings stay separate for conflict checks. */
const groupsFor=new WeakMap<VideoTimingReference,VideoTimingTrack[][]>();
function timingGroups(reference:VideoTimingReference):VideoTimingTrack[][]{
 const saved=groupsFor.get(reference);if(saved)return saved;
 const groups:VideoTimingTrack[][]=[];
 for(const track of [reference,...reference.alternatives??[]]){
  const group=groups.find(([rep])=>Math.abs(rep!.timeline.length-track.timeline.length)<=Math.max(3,rep!.timeline.length*.03)&&covered(track.timeline,rep!.timeline,.05)>=.97&&covered(rep!.timeline,track.timeline,.05)>=.97);
  if(group)group.push(track);else groups.push([track]);
 }
 groupsFor.set(reference,groups);return groups;
}
export function timingRepresentatives(reference:VideoTimingReference):VideoTimingTrack[]{return timingGroups(reference).map(group=>group[0]!);}
/** Track trust order: own language, English, English SDH, original language, then others (incl. unlabelled). */
export function trackTrust(track:VideoTimingTrack,subtitleLanguage?:string,originalLanguage?:string):number{
 if(!track.language)return 5;
 const language=canonicalLanguage(track.language);
 if(subtitleLanguage&&language===canonicalLanguage(subtitleLanguage))return 1;
 if(language==='en')return track.sdh?3:2;
 if(originalLanguage&&language===canonicalLanguage(originalLanguage))return 4;
 return 5;
}
/** A less trusted track must fit this much better to be chosen over a more trusted one. */
const CLEARLY_BETTER=.1;
/**
 * "Synced within one second": indistinguishable from exact for a viewer. The share must hold in every
 * third and beat chance shifts by `margin` (or close `chanceGap` of the gap, for dense references).
 * Arabic merges/splits lines, so ~15% of starts lack a counterpart even when synced.
 */
const WITHIN_SECOND={tolerance:1,share:.82,third:.8,margin:.2,chanceGap:.5,chanceShifts:[-13,-8,-5,-3,3,5,8,13]};
function shareWithin(timeline:number[],track:number[],shift:number,tolerance=WITHIN_SECOND.tolerance,rate=1):number{
 let j=0,hits=0;
 for(const start of timeline){const t=start*rate+shift;while(j<track.length&&track[j]!<t-tolerance)j++;if(j<track.length&&Math.abs(track[j]!-t)<=tolerance)hits++;}
 return timeline.length?hits/timeline.length:0;
}
/** For a subtitle already within a second, a correction must make it clearly tighter to be worth applying. */
function correctionImproves(timeline:number[],track:number[],offset:number,rate:number):boolean{
 const sorted=[...timeline].sort((a,b)=>a-b);
 return shareWithin(sorted,track,offset,.3,rate)-shareWithin(sorted,track,0,.3)>=.15;
}
/** Fine offset steps; alignment itself works in coarser steps (it put a 0.12 s lag at 0.25 s). */
const FINE={step:.01,reach:.4,tolerance:.12,minOffset:.1,minGain:.1};
/**
 * A 0.1–0.4 s lead or lag hides inside the 0.3 s window that judges corrections (Grey's Anatomy S15E01 DSNP,
 * 2026-12-12: 0.12 s late, kept as "in sync"). Search it in 0.01 s steps at a window it cannot hide in, and take the
 * middle of the best plateau; null unless the move is at least 0.1 s and lines clearly gain.
 */
export function fineOffset(timeline:number[],track:number[]):{offset:number;gain:number}|null{
 // Counted from the video's side: a sampled reference covers a few windows, the subtitle the whole video.
 const sorted=[...timeline].sort((a,b)=>a-b),lines=[...track].sort((a,b)=>a-b),steps=Math.round(FINE.reach/FINE.step);
 if(sorted.length<50||lines.length<30)return null;
 const shares=Array.from({length:steps*2+1},(_,i)=>{const offset=+((i-steps)*FINE.step).toFixed(2);return {offset,share:shareWithin(lines,sorted,-offset,FINE.tolerance)};});
 const best=Math.max(...shares.map(s=>s.share)),top=shares.filter(s=>s.share>=best-.01);
 // Two separate peaks: no single small correction to trust.
 if(top.some((s,i)=>i>0&&s.offset-top[i-1]!.offset>.05+1e-9))return null;
 const offset=+(top.reduce((n,s)=>n+s.offset,0)/top.length).toFixed(2),gain=best-shares[steps]!.share;
 return Math.abs(offset)>=FINE.minOffset&&gain>=FINE.minGain?{offset,gain}:null;
}
export function withinOneSecond(timeline:number[],track:number[]):boolean{
 if(timeline.length<50||track.length<50)return false;
 const sorted=[...timeline].sort((a,b)=>a-b),third=Math.floor(sorted.length/3);
 const share=shareWithin(sorted,track,0);
 if(share<WITHIN_SECOND.share)return false;
 if([0,1,2].some(i=>shareWithin(sorted.slice(i*third,(i+1)*third),track,0)<WITHIN_SECOND.third))return false;
 const chance=Math.max(...WITHIN_SECOND.chanceShifts.map(shift=>shareWithin(sorted,track,shift)));
 return share-chance>=WITHIN_SECOND.margin||(share-chance)/(1-chance)>=WITHIN_SECOND.chanceGap;
}
/** Tracks at the most trusted level present (all tracks for unlabelled references). */
function topTrustTracks(reference:VideoTimingReference,language?:string,originalLanguage?:string):VideoTimingTrack[]{
 const ranked=timingGroups(reference).map(group=>({track:group[0]!,trust:Math.min(...group.map(member=>trackTrust(member,language,originalLanguage)))}));
 const considered=ranked.some(r=>r.trust<=4)?ranked.filter(r=>r.trust<=4):ranked;
 const top=Math.min(...considered.map(r=>r.trust));
 return considered.filter(r=>r.trust===top).map(r=>r.track);
}
/** A frame-rate plan replaces a plan at the video's own speed only when it places this many more of the lines. */
const RETIME_RATE_MARGIN=.05;
/**
 * Step-wise retiming against the most trusted track, accepted only if within a second of every top track.
 * `rate` is the frame-rate ratio the whole-file alignment found: a subtitle for another frame rate with ad-break steps
 * is planned at that rate too (only that one: each try costs a planning pass).
 */
export function lineRetimePlan(timeline:number[],reference:VideoTimingReference,options:{language?:string;originalLanguage?:string;cues?:CueInterval[];rate?:number}={}):RetimePlan|null{
 // Voices: only a step fit that clearly beats chance (verify/speech-timing.ts) places the stretches.
 if(reference.speech)return speechRetimePlan(timeline,reference.speech);
 const top=topTrustTracks(reference,options.language,options.originalLanguage);if(!top.length)return null;
 const track=top[0]!;
 const accepted=(rate:number):RetimePlan|null=>{
  const plan=planLineRetime(timeline,track.timeline,{rate,...(options.cues?{cues:options.cues}:{}),...(track.cues?{referenceCues:track.cues}:{})});
  if(!plan)return null;
  const retimed=retimeTimeline(timeline,plan);
  return top.every(t=>withinOneSecond(retimed,t.timeline))?plan:null;
 };
 const atSpeed=accepted(1);
 const hint=options.rate,near=(a:number,b:number)=>Math.abs(a/b-1)<.002;
 const rate=hint!==undefined&&Number.isFinite(hint)&&!near(hint,1)?plausibleRates(reference.fps).find(r=>r!==1&&near(r,hint)):undefined;
 // Drift at the video's own speed needs more stretches than a plan allows, so a few stretches at speed 1 stand.
 if(rate===undefined||(atSpeed&&atSpeed.segments.length<=3))return atSpeed;
 const scaled=accepted(rate);
 return scaled&&(!atSpeed||scaled.matched>=atSpeed.matched+RETIME_RATE_MARGIN)?scaled:atSpeed;
}
/** Recent cost of aligning one track; alignment is synchronous and blocks the event loop. */
let trackMs=250;


/** Compare against the exact video's eligible tracks, rather than assuming English is best. */
interface VideoTimingOptions {deadlineAt?:number;language?:string;originalLanguage?:string}
export function withVideoTiming(verification:Verification,timeline:number[],cues:CueInterval[]|undefined,reference:VideoTimingReference,options:VideoTimingOptions={}):Verification {
 const steps=videoTimingSteps(verification,timeline,cues,reference,options);let step=steps.next();while(!step.done)step=steps.next();return step.value;
}
/** The same check, giving other requests a turn before every track: a video can carry ten or more, each worth 0.1-1 s
 *  (an AI source check on Black Clover S2E7 held the server for 13 s, prod 2026-12-28). Used wherever the caller can wait. */
export async function withVideoTimingPaced(label:string,...args:Parameters<typeof withVideoTiming>):Promise<Verification> {
 const steps=videoTimingSteps(args[0],args[1],args[2],args[3],args[4]??{});let step=steps.next();while(!step.done){await breathe(label);step=steps.next();}return step.value;
}
function* videoTimingSteps(verification:Verification,timeline:number[],cues:CueInterval[]|undefined,reference:VideoTimingReference,options:VideoTimingOptions):Generator<void,Verification> {
 if(!verification.ok)return verification;
 if(reference.speech)return withSpeechTiming(verification,timeline,reference.speech);
 const tracks:VideoTimingTrack[]=[reference,...reference.alternatives??[]];
 // Cache complete evidence; candidate-local details stay out, and any changed interval invalidates the key.
 const dir=timingCacheDir();
 const cache=measurements??=new TimingCache<TimingMetrics>(dir?join(dir,'verified-alignments'):undefined,validMetrics,SUBTITLE_RESULT_CACHE_POLICY);
 const key=timingKey(['embedded-timing-v13-fine-offset',timeline,cues??null,tracks.map(t=>[t.timeline,t.cues??null,t.language??null,t.sdh??false]),reference.fps??null,options.language?canonicalLanguage(options.language):null,options.originalLanguage?canonicalLanguage(options.originalLanguage):null,(verification.backwardCues??0)>0]);
 const saved=cache.get(key);
 if(saved)return {...verification,...saved,timingAnchored:true,timingSource:'embedded'};
 const remember=(result:Verification):Verification=>{
  const metrics=Object.fromEntries(metricKeys.filter(k=>result[k]!==undefined).map(k=>[k,result[k]]));
  if(validMetrics(metrics))cache.set(key,metrics);
  return result;
 };
 // When a trusted track exists, only trusted tracks may confirm, correct or veto; otherwise all count.
 const ranked=timingGroups(reference).map(group=>({track:group[0]!,trust:Math.min(...group.map(member=>trackTrust(member,options.language,options.originalLanguage)))}));
 const considered=ranked.some(r=>r.trust<=4)?ranked.filter(r=>r.trust<=4):ranked;
 const results:Array<{verification:Verification;trust:number;track:VideoTimingTrack}>=[];
 for(const {track,trust} of considered){
  yield;
  // A playback list must answer on time: leave the rest to the selection check
  // (which has its own budget) instead of blocking past the response deadline.
  if(options.deadlineAt!==undefined&&Date.now()+trackMs>options.deadlineAt)return verification;
  const started=performance.now();
  results.push({verification:{...withAlignment(verification,timeline,track.timeline,{matchTolerance:.5,...(reference.fps?{videoFps:reference.fps}:{})},true,cues,track.cues),timingAnchored:true,timingSource:'embedded' as const},trust,track});
  trackMs=trackMs*.7+(performance.now()-started)*.3;
 }
 yield;
 const eligible=results;
 // Closeness must hold against every track at the top trust level present.
 const topTrust=Math.min(...eligible.map(r=>r.trust)),top=eligible.filter(r=>r.trust===topTrust);
 const close=top.length>0&&top.every(r=>r.verification.differentCut!==true&&withinOneSecond(timeline,r.track.timeline));
 const mark=(v:Verification):Verification=>{
  if(!close){
   // Clearly off but with one unambiguous correction: apply it only when the
   // corrected subtitle is then within a second of every top-trust track.
   const verified=v.differentCut===false&&Number.isFinite(v.offset)&&Number.isFinite(v.rate)&&(v.agreement??0)>=.7&&(v.agreement??0)-(v.runnerUp??0)>=.2&&
    Math.abs(v.offset!)<=30&&Math.abs(v.rate!-1)<=.05&&top.length>0&&top.every(r=>withinOneSecond(timeline.map(t=>t*v.rate!+v.offset!),r.track.timeline));
   if(verified)return {...v,shiftVerified:true};
   // No single correction fits but the subtitle may follow the video line for
   // line with step-wise drift (ad-break gaps): retime it per stretch.
   if(v.differentCut!==undefined&&(verification.backwardCues??0)===0&&lineRetimePlan(timeline,reference,{...options,...(cues?{cues}:{}),...(v.rate!==undefined?{rate:v.rate}:{})}))return {...v,lineRetime:true};
   return v;
  }
  if(v.differentCut===true)return v;
  const improves=Number.isFinite(v.offset)&&Number.isFinite(v.rate)&&correctionImproves(timeline,top[0]!.track.timeline,v.offset!,v.rate!);
  // Under a second late or early, with one clear winner and a measured gain: the nudge is applied even when line groups
  // disagree (that veto guards whole-video moves between two cuts; this one moves no line by more than a second).
  const nudge=improves&&v.differentCut===false&&(v.agreement??0)>=.7&&(v.agreement??0)-(v.runnerUp??0)>=.2&&Math.abs(v.offset!)<=1&&Math.abs(v.rate!-1)<=.001&&
   top.every(r=>withinOneSecond(timeline.map(t=>t*v.rate!+v.offset!),r.track.timeline));
  // Alignment's own offset is coarse: a small move (or a nudge under a second) takes the fine offset when there is one.
  if(v.differentCut===false&&(v.agreement??0)>=.7&&(v.agreement??0)-(v.runnerUp??0)>=.2&&Math.abs((v.rate??1)-1)<=.001){
   const fine=fineOffset(timeline,top[0]!.track.timeline);
   if(fine&&(!nudge||Math.abs(fine.offset-v.offset!)<=.3)&&top.every(r=>withinOneSecond(timeline.map(t=>t+fine.offset),r.track.timeline)))
    return {...v,offset:fine.offset,rate:1,maxMovement:Math.abs(fine.offset),withinSecond:true,shiftImproves:true,shiftVerified:true};
  }
  return {...v,withinSecond:true,...(improves?{shiftImproves:true}:{}),...(nudge?{shiftVerified:true}:{})};
 };
 const rank=(a:Verification,b:Verification)=>Number(b.groupConsistent===true)-Number(a.groupConsistent===true)||(b.agreement??0)-(a.agreement??0)||(b.groupCoverage??0)-(a.groupCoverage??0);
 const accepted=eligible.filter(r=>timingReady(r.verification,true)).sort((a,b)=>a.trust-b.trust||rank(a.verification,b.verification));
 if(accepted.length){
  // Data check: a less trusted track wins only when it fits clearly better.
  let best=accepted[0]!;
  for(const r of accepted)if(r.trust>best.trust&&(r.verification.agreement??0)>=(best.verification.agreement??0)+CLEARLY_BETTER)best=r;
  const chosen=best.verification;
  // Equally or more trusted tracks must not authorize contradictory whole-video corrections.
  const conflict=accepted.some(r=>r!==best&&r.trust<=best.trust&&[timeline[0]??0,timeline.at(-1)??0].some(t=>Math.abs(t*(r.verification.rate!-chosen.rate!)+r.verification.offset!-chosen.offset!)>.75));
  return remember(mark(conflict?{...chosen,groupConsistent:false,runnerUp:chosen.agreement}:chosen));
 }
 const fallback=eligible.map(r=>r.verification).sort((a,b)=>Number(a.differentCut===true)-Number(b.differentCut===true)||(b.agreement??0)-(a.agreement??0))[0];
 return remember(fallback?mark(fallback):verification);

}
