import type {VideoTimingReference} from '../video-sync/service.js';
import {inspectContent,type Fetched} from '../verify/fetch.js';
import {breathe} from '../breathe.js';
import type {Verification} from '../types.js';
import {withVideoTiming,withVideoTimingPaced,lineRetimePlan} from '../verify/video-timing.js';
import {retimeSubtitle} from '../verify/line-retime.js';
import {timingReady,partialTiming} from '../label/timing.js';
import {applyShift,isShiftSafeToApply,removeExpiredCues} from '../shift/rewrite.js';
import {align} from '../verify/cues.js';

/** Repair the source before translation so translated dialogue keeps the verified times. */
export function alignAISource(body:string,reference:VideoTimingReference|null):AlignedSource{
 if(!reference)return {body,status:'unconfirmed',offset:0,rate:1};
 const inspected=inspectContent(Buffer.from(body));
 return alignMeasured(body,reference,inspected,withVideoTiming(inspected.verification,inspected.timeline,inspected.cues,reference));
}
interface AlignedSource {body:string;status:string;agreement?:number;offset:number;rate:number;misplaced?:Array<{start:number;cues:number}>}
function alignMeasured(body:string,reference:VideoTimingReference,inspected:Fetched,v:Verification):AlignedSource{
 const unchanged={body,status:'unconfirmed',offset:0,rate:1};
 if(!timingReady(v,true))return {...unchanged,status:partialTiming(v)?'partial':v.differentCut?'mismatch':'unconfirmed'};
 if(v.lineRetime===true){
  // Step-wise drift: retime each stretch so translated dialogue lands on the video.
  const plan=lineRetimePlan(inspected.timeline,reference,{...(inspected.cues?{cues:inspected.cues}:{}),...(v.rate!==undefined?{rate:v.rate}:{})}),retimed=plan?retimeSubtitle(body,plan):null;
  if(retimed)return {body:retimed,status:'corrected',agreement:v.agreement,offset:0,rate:1};
 }
 const shift={offset:v.offset??0,rate:v.rate??1};
 const corrected=(v.withinSecond!==true||v.shiftImproves===true)&&isShiftSafeToApply(shift,v.agreement,{...shift,agreement:v.agreement??0,runnerUp:v.runnerUp,differentCut:v.differentCut,groupConsistent:v.groupConsistent,maxMovement:v.maxMovement})||v.shiftVerified===true;
 const fitted=corrected?inspected.timeline.map(t=>t*shift.rate+shift.offset):inspected.timeline;
 // One overall shift can fit most of a file while a block (a recap, a cold open) sits minutes away from the video.
 const misplaced=reference.speech?[]:misplacedSections(fitted,reference.timeline);
 return {body:corrected?removeExpiredCues(applyShift(body,shift)):body,status:misplaced.length?'partial':corrected?'corrected':'confirmed',agreement:v.agreement,offset:corrected?shift.offset:0,rate:corrected?shift.rate:1,...(misplaced.length?{misplaced}:{})};
}

const SECTION_SECONDS=150,SECTION_MIN_CUES=15,SECTION_TOLERANCE=.35;
/** Shifts that keep the pace of dialogue but not its pattern: what a block scores by chance. */
const CHANCE_SHIFTS=[-97,-71,-53,-37,37,53,71,97];
/**
 * Blocks (about 2.5 minutes each) that do not line up with the video, in a file whose other blocks clearly do.
 * A block is judged against itself shifted by unrelated amounts, so dense reference timing cannot pass it by chance.
 * Measured on Dexter S03E01 (FraMeSToR): the English source and a human file put the recap 1m45s late; both flagged,
 * the correctly timed file was not.
 */
export function misplacedSections(timeline:number[],reference:number[]):Array<{start:number;cues:number}>{
 const ref=reference.filter(Number.isFinite).sort((a,b)=>a-b),times=timeline.filter(Number.isFinite).sort((a,b)=>a-b);
 if(ref.length<50||times.length<50)return [];
 const near=(x:number)=>{let lo=0,hi=ref.length;while(lo<hi){const mid=(lo+hi)>>1;if(ref[mid]!<x-SECTION_TOLERANCE)lo=mid+1;else hi=mid;}return lo<ref.length&&ref[lo]!<=x+SECTION_TOLERANCE;};
 const countIn=(from:number,to:number)=>{let n=0;for(const r of ref){if(r>to)break;if(r>=from)n++;}return n;};
 const share=(block:number[],shift:number)=>block.reduce((n,t)=>n+(near(t+shift)?1:0),0)/block.length;
 const blocks:number[][]=[];for(const t of times){const last=blocks.at(-1);if(!last||t-last[0]!>=SECTION_SECONDS)blocks.push([t]);else last.push(t);}
 const rows=blocks.filter(b=>b.length>=SECTION_MIN_CUES&&countIn(b[0]!-5,b.at(-1)!+5)>=SECTION_MIN_CUES)
  .map(b=>({block:b,fit:share(b,0),chance:CHANCE_SHIFTS.reduce((n,d)=>n+share(b,d),0)/CHANCE_SHIFTS.length}));
 const good=rows.filter(r=>r.fit>=Math.max(.4,2.5*r.chance)).length;
 if(rows.length<4||good<Math.max(3,.6*rows.length))return [];
 return rows.filter(r=>r.block.length>=25&&r.fit<Math.max(.2,1.3*r.chance)).map(r=>({start:Math.round(r.block[0]!),cues:r.block.length}));
}

/** The source subtitle (or the video file's year) belongs to a different film or cut: never translate it. */
export class SourceMismatchError extends Error {
 constructor(readonly fileYear?:number){super(fileYear?`The video file looks like a different film (${fileYear})`:'No subtitle matches this video (different film or cut)');}
}
/** No subtitle in another language exists yet (often a new episode): nothing to translate from. */
export const NO_SOURCE_MESSAGE='No external subtitle found to translate yet. Try again in a few hours, or upload a subtitle.';
/** Nothing found while a source did not answer, or the video's own text could not be read for a passing reason: worth another try soon. */
export const markSourceBusy=(error:unknown)=>error instanceof Error?Object.assign(error,{sourceBusy:true}):error;
export const isSourceBusy=(error:unknown)=>(error as {sourceBusy?:unknown}|undefined)?.sourceBusy===true;
/** Also matches the older wording saved on unfinished jobs. */
export const isNoSourceMessage=(message:string|undefined)=>/^No (usable source|external subtitle found)/.test(message??'');
/** The no-source answer as one full-length cue, so the player shows why instead of an empty track. */
export function noSourceSubtitle(locale:string|undefined):string {
 const text=locale==='ar'?'لا توجد ترجمة خارجية لترجمتها بعد.\nحاول مرة أخرى بعد بضع ساعات.':'No external subtitle found to translate yet.\nTry again in a few hours.';
 return '1\n00:00:00,000 --> 04:00:00,000\n'+text+'\n';
}
/** One full-length cue explaining why there is no translation, in the install's result language. */
export function mismatchSubtitle(locale:string|undefined,fileYear?:number):string {
 const text=locale==='ar'
  ?(fileYear?`يبدو أن ملف الفيديو لفيلم آخر (${fileYear}).\nجرّب مصدر تشغيل آخر.`:'لا توجد ترجمة تطابق هذا الفيديو.\nقد يكون فيلمًا آخر أو نسخة مختلفة. جرّب مصدر تشغيل آخر.')
  :(fileYear?`This video file looks like a different film (${fileYear}).\nTry another stream.`:'No subtitle matches this video.\nIt may be a different film or cut. Try another stream.');
 return '1\n00:00:00,000 --> 04:00:00,000\n'+text+'\n';
}

const CHUNK_SECONDS=600,CHUNK_MIN_CUES=25,CHANCE_RUNS=3;
/**
 * Whether a subtitle's timing lines up with the video anywhere better than chance. Each 10-minute chunk gets its own
 * shift (so another release, an inserted ad or a different cut still lines up) and is compared with the video's own
 * timing after its gaps are shuffled, which keeps the pace of dialogue but not its pattern. Measured on real titles:
 * the right film scores >= 0.67 of chunks above 1.6x chance (median >= 1.9x); unrelated films <= 0.33 (median <= 1.5x).
 * undefined: fewer than 3 usable chunks, too little to decide.
 */
export async function unrelatedToVideo(candidate:number[],reference:number[]):Promise<boolean|undefined>{
 const ref=reference.filter(Number.isFinite).sort((a,b)=>a-b);if(ref.length<50)return;
 const chunks:number[][]=[];for(const t of candidate.filter(Number.isFinite).sort((a,b)=>a-b)){const last=chunks.at(-1);if(!last||t-last[0]!>=CHUNK_SECONDS)chunks.push([t]);else last.push(t);}
 const usable=chunks.filter(c=>c.length>=CHUNK_MIN_CUES);if(usable.length<3)return;
 let seed=ref.length*7919+candidate.length;const random=()=>(seed=(seed*16807)%2147483647)/2147483647;
 const gaps=ref.slice(1).map((t,i)=>t-ref[i]!);
 const shuffled=Array.from({length:CHANCE_RUNS},()=>{const g=[...gaps];for(let i=g.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[g[i],g[j]]=[g[j]!,g[i]!];}const out=[ref[0]!];for(const gap of g)out.push(out.at(-1)!+gap);return out;});
 const ratios:number[]=[];
 for(const chunk of usable){
  // About 70 ms of work per alignment: give other requests a turn between them.
  const best=align(chunk,ref,{maxOffset:CHUNK_SECONDS}).agreement;await new Promise(resolve=>setImmediate(resolve));
  let chance=0;for(const other of shuffled){chance+=align(chunk,other,{maxOffset:CHUNK_SECONDS}).agreement;await new Promise(resolve=>setImmediate(resolve));}
  ratios.push(best/Math.max(chance/CHANCE_RUNS,0.01));
 }
 ratios.sort((a,b)=>a-b);
 const median=ratios[Math.floor(ratios.length/2)]!,above=ratios.filter(r=>r>=1.6).length/ratios.length;
 return above<0.4&&median<1.6;
}
/** alignAISource, plus: an unconfirmed source that lines up with the video nowhere better than chance is another film. */
export async function checkAISource(body:string,reference:VideoTimingReference|null):Promise<ReturnType<typeof alignAISource>>{
 if(!reference)return alignAISource(body,null);
 await breathe('ai_source');
 const inspected=inspectContent(Buffer.from(body));
 const aligned=alignMeasured(body,reference,inspected,await withVideoTimingPaced('ai_source',inspected.verification,inspected.timeline,inspected.cues,reference));
 if(aligned.status!=='unconfirmed'||reference.speech)return aligned;
 return await unrelatedToVideo(inspected.timeline,reference.timeline)?{...aligned,status:'mismatch'}:aligned;
}
