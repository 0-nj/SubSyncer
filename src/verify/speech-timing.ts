import type {Verification} from '../types.js';
import type {RetimePlan} from './line-retime.js';

/**
 * Timing a subtitle by where voices start in the video's audio, for videos with no subtitle track of their own.
 * Line starts are matched with voice starts in every audio window at once; a shift is used only when it is clear.
 */
export interface SpeechTimeline {windows:Array<[number,number]>;onsets:number[]}
export interface SpeechFit {offset:number;rate:number;share:number;runnerUp:number;windows:number;voices:number;inPlace:boolean}

/** A line is shown a little before its voice is heard, and the speech model marks a voice a frame or two after it
 *  starts (Tears of Steel, 12 languages of one timing: lines 0.36 s before the detected voices). */
const LEAD=.2;
/** A voice counts as met by a line starting within this many seconds of where it should. */
const TOLERANCE=.3;
const STEP=.05,NEAR=20,FAR=120,FAR_STEP=.1;
/** A near fit this close to ±NEAR is checked against the wide scan. */
const EDGE=.5;
/** Frame-rate conversions a subtitle may have been made for (25 ↔ 23.976 ↔ 24). */
const RATES=[1,25/23.976,23.976/25,24/23.976,23.976/24,25/24,24/25];
/** A rate other than 1 must meet this much more of the voices. */
const RATE_MARGIN=.1;
/** Tests a fit must pass: voices heard, share of them met, windows that agree, and margin over any shift a second away. */
const MIN_VOICES=12,MIN_SHARE=.35,MIN_WINDOWS=3,FAR_WINDOWS=4,MIN_MARGIN=.12,CHANCE_MARGIN=1.2;
/** A fit this close to where the subtitle already is leaves it as it is: below what a viewer notices, and within the
 *  scatter of where voices are heard. */
const IN_PLACE=.25;

function lowerBound(sorted:number[],value:number):number{let lo=0,hi=sorted.length;while(lo<hi){const mid=(lo+hi)>>1;if(sorted[mid]!<value)lo=mid+1;else hi=mid;}return lo;}
/** The subtitle line start nearest to where it would have to be to meet voice `o`, or undefined if none is within tolerance. */
function nearest(starts:number[],o:number,rate:number,offset:number):number|undefined{
 const target=(o-LEAD-offset)/rate,i=lowerBound(starts,target-TOLERANCE/rate);
 let best:number|undefined;
 for(let j=i;j<starts.length&&starts[j]!<=target+TOLERANCE/rate;j++)if(best===undefined||Math.abs(starts[j]!-target)<Math.abs(best-target))best=starts[j];
 return best;
}
const sum=(values:number[])=>values.reduce((n,v)=>n+v,0);

export function fitToSpeech(timeline:number[],speech:SpeechTimeline):SpeechFit|null{
 const starts=timeline.filter(Number.isFinite).sort((a,b)=>a-b);
 const byWindow=speech.windows.map(([a,b])=>speech.onsets.filter(o=>o>=a&&o<=b)).filter(w=>w.length>0);
 const voices=sum(byWindow.map(w=>w.length));
 if(voices<MIN_VOICES||byWindow.length<MIN_WINDOWS||starts.length<20)return null;
 type Scan={rate:number;offsets:number[];totals:number[];windows:number[][]};
 // Each voice marks the offsets at which some line meets it (once per offset), per window: no offset is tried line by line.
 const scan=(rate:number,from:number,to:number,step:number):Scan=>{
  const lo=Math.round(from/step),hi=Math.round(to/step),bins=hi-lo+1;
  const offsets=Array.from({length:bins},(_,k)=>(lo+k)*step),counts=byWindow.map(()=>new Uint16Array(bins)),seen=new Int32Array(bins).fill(-1);
  let voice=0;
  byWindow.forEach((onsets,w)=>{for(const o of onsets){
   const id=voice++,target=o-LEAD,first=lowerBound(starts,(target-to-TOLERANCE)/rate);
   for(let j=first;j<starts.length&&starts[j]!*rate+from-TOLERANCE<=target;j++){
    const centre=target-starts[j]!*rate,a=Math.max(0,Math.ceil((centre-TOLERANCE)/step)-lo),b=Math.min(bins-1,Math.floor((centre+TOLERANCE)/step)-lo);
    for(let k=a;k<=b;k++)if(seen[k]!==id){seen[k]=id;counts[w]![k]!++;}
   }
  }});
  const windows=offsets.map((_,k)=>counts.map(c=>c[k]!)),totals=windows.map(sum);
  return {rate,offsets,totals,windows};
 };
 const best=(s:Scan)=>{let i=0;for(let j=1;j<s.totals.length;j++)if(s.totals[j]!>s.totals[i]!||s.totals[j]===s.totals[i]&&Math.abs(s.offsets[j]!)<Math.abs(s.offsets[i]!))i=j;return i;};
 const judge=(s:Scan,minWindows:number):SpeechFit|null=>{
  const i=best(s),offset=s.offsets[i]!,share=s.totals[i]!/voices;
  let runner=0;for(let j=0;j<s.offsets.length;j++)if(Math.abs(s.offsets[j]!-offset)>=1)runner=Math.max(runner,s.totals[j]!);
  const runnerUp=runner/voices;
  // A window agrees when this shift meets at least two of its voices and nearly as many as its own best shift does.
  const agreeing=byWindow.filter((_,w)=>{const here=s.windows[i]![w]!;let own=0;for(const row of s.windows)own=Math.max(own,row[w]!);return here>=2&&here>=own*.8;}).length;
  if(share<MIN_SHARE||agreeing<minWindows||share-runnerUp<Math.max(MIN_MARGIN,CHANCE_MARGIN/Math.sqrt(voices)))return null;
  // Refine to the median distance between the matched lines and their voices.
  const residuals:number[]=[];
  for(const o of byWindow.flat()){const s0=nearest(starts,o,s.rate,offset);if(s0!==undefined)residuals.push(o-LEAD-(s0*s.rate+offset));}
  residuals.sort((a,b)=>a-b);
  const refined=Math.round((offset+(residuals[residuals.length>>1]??0))*1000)/1000;
  return {offset:refined,rate:s.rate,share,runnerUp,windows:agreeing,voices,inPlace:s.rate===1&&Math.abs(refined)<=IN_PLACE};
 };
 const scans=RATES.map(rate=>scan(rate,-NEAR,NEAR,STEP));
 const plain=scans[0]!,plainShare=plain.totals[best(plain)]!/voices;
 // Another frame rate is taken only when it meets clearly more of the voices than none.
 const ranked=[...scans].sort((a,b)=>b.totals[best(b)]!-a.totals[best(a)]!);
 const top=ranked[0]!.rate!==1&&ranked[0]!.totals[best(ranked[0]!)]!/voices>=plainShare+RATE_MARGIN?ranked[0]!:plain;
 const near=judge(top,MIN_WINDOWS);
 if(near&&Math.abs(near.offset)<NEAR-EDGE)return near;
 // A release with a longer or shorter opening (a logo, a recap) moves every line further: one shift, stricter tests.
 const wide=scan(1,-FAR,FAR,FAR_STEP);
 // A near fit at the edge of its range may be the flank of a peak beyond it: kept only when the wide scan peaks there too.
 if(near){const check=near.rate===1?wide:scan(near.rate,-FAR,FAR,FAR_STEP);if(Math.abs(check.offsets[best(check)]!-near.offset)<=EDGE)return near;}
 const far=judge(wide,FAR_WINDOWS);
 return far&&Math.abs(far.offset)>NEAR?far:null;
}

/**
 * Step-wise drift: a subtitle made for another edit of the episode (another platform's ad-break cuts) is late or early by an
 * amount that changes a second or so at each break (The Rainmaker S01E10: +1.2 s, +2.3, +3.3, +4.5, +5.4, +6.6). One shift
 * fits none of it. The best shift is followed window by window (a change costs, and moves at most MAX_STEP between
 * neighbouring windows), and is trusted only when it meets far more voices than the same subtitle moved minutes away, where
 * any match is chance: with 85 voices a wrong subtitle reached 0.49 that way, so few voices only ask for more windows.
 */
const STEP_MAX=2,STEP_PENALTY=3,STEP_LEVEL=.35;
/** Evidence a step fit needs: voices, windows, share, lead over chance (subtitle moved away), lead over one shift. */
export const STEP_MIN_VOICES=120,STEP_MIN_WINDOWS=15,STEP_MIN_SHARE=.55,STEP_MIN_MARGIN=.12,STEP_MIN_GAIN=.15;
/** A promising fit on fewer voices: share over chance and over one shift worth reading more windows for. */
const STEP_HINT_MARGIN=.03;
const NULL_SHIFTS=[-240,-150,-90,-60,60,90,150,240];
export interface SpeechSteps {plan:RetimePlan|null;share:number;chance:number;single:number;voices:number;windows:number;needsMore:boolean}

/** Voices met per window at each offset of the grid ±NEAR (rate 1). */
function windowCounts(starts:number[],byWindow:number[][]):{counts:Uint16Array[];bins:number}{
 const bins=Math.round(2*NEAR/STEP)+1;
 const counts=byWindow.map(onsets=>{
  const c=new Uint16Array(bins),seen=new Int32Array(bins).fill(-1);
  onsets.forEach((o,id)=>{
   const target=o-LEAD;
   for(let j=lowerBound(starts,target-NEAR-TOLERANCE);j<starts.length&&starts[j]!<=target+NEAR+TOLERANCE;j++){
    const centre=target-starts[j]!,a=Math.max(0,Math.ceil((centre-TOLERANCE+NEAR)/STEP)),b=Math.min(bins-1,Math.floor((centre+TOLERANCE+NEAR)/STEP));
    for(let k=a;k<=b;k++)if(seen[k]!==id){seen[k]=id;c[k]!++;}
   }
  });
  return c;
 });
 return {counts,bins};
}
/** Best path of offsets through the windows: voices met minus a cost for each change. */
function stepPath(counts:Uint16Array[],bins:number):number[]{
 const jump=Math.round(STEP_MAX/STEP),still=Math.round(.3/STEP);
 let score=Float64Array.from(counts[0]!);const back:Int32Array[]=[];
 for(let w=1;w<counts.length;w++){
  const next=new Float64Array(bins),from=new Int32Array(bins);
  for(let k=0;k<bins;k++){
   let best=-Infinity,arg=k;
   for(let j=Math.max(0,k-jump);j<=Math.min(bins-1,k+jump);j++){const v=score[j]!-(Math.abs(j-k)>still?STEP_PENALTY:0);if(v>best||v===best&&Math.abs(j-k)<Math.abs(arg-k)){best=v;arg=j;}}
   next[k]=best+counts[w]![k]!;from[k]=arg;
  }
  score=next;back.push(from);
 }
 const centre=(bins-1)/2;let k=0;
 for(let j=1;j<bins;j++)if(score[j]!>score[k]!||score[j]===score[k]&&Math.abs(j-centre)<Math.abs(k-centre))k=j;
 const path=[k];for(let w=back.length-1;w>=0;w--){k=back[w]![k]!;path.unshift(k);}
 return path;
}
function pathShare(starts:number[],byWindow:number[][],voices:number):{share:number;single:number;path:number[];counts:Uint16Array[]}{
 const {counts,bins}=windowCounts(starts,byWindow),path=stepPath(counts,bins);
 let single=0;for(let k=0;k<bins;k++){let t=0;for(const c of counts)t+=c[k]!;single=Math.max(single,t);}
 return {share:sum(path.map((k,w)=>counts[w]![k]!))/voices,single:single/voices,path,counts};
}
const median=(values:number[])=>{const v=[...values].sort((a,b)=>a-b);return v.length?v[v.length>>1]!:0;};

export function fitSpeechSteps(timeline:number[],speech:SpeechTimeline&{dense?:boolean}):SpeechSteps|null{
 const starts=timeline.filter(Number.isFinite).sort((a,b)=>a-b);
 const windows=speech.windows.map(([a,b])=>({a,b,onsets:speech.onsets.filter(o=>o>=a&&o<=b)})).filter(w=>w.onsets.length>=2).sort((x,y)=>x.a-y.a);
 const byWindow=windows.map(w=>w.onsets),voices=sum(byWindow.map(w=>w.length));
 if(windows.length<MIN_WINDOWS*2||voices<MIN_VOICES*3||starts.length<100)return null;
 const fit=pathShare(starts,byWindow,voices);
 // Chance: the same subtitle, moved minutes away, followed through the windows the same way.
 const chance=Math.max(...NULL_SHIFTS.map(d=>pathShare(starts.map(t=>t+d),byWindow,voices).share));
 const base={share:fit.share,chance,single:fit.single,voices,windows:windows.length};
 const enough=voices>=STEP_MIN_VOICES&&windows.length>=STEP_MIN_WINDOWS;
 const promising=fit.share-fit.single>=STEP_MIN_GAIN&&fit.share-chance>=STEP_HINT_MARGIN;
 if(!enough||fit.share<STEP_MIN_SHARE||fit.share-chance<STEP_MIN_MARGIN||fit.share-fit.single<STEP_MIN_GAIN)
  return {...base,plan:null,needsMore:!enough&&promising&&speech.dense!==true};
 // Levels: runs of windows (that met at least 40% of their voices) whose offsets stay within STEP_LEVEL of each other.
 const offset=(k:number)=>-NEAR+k*STEP;
 type Level={windows:number[];offsets:number[]};
 const build=(skip:Set<number>)=>{const levels:Level[]=[];
  fit.path.forEach((k,w)=>{
   if(skip.has(w)||fit.counts[w]![k]!<Math.max(2,byWindow[w]!.length*.4))return;
   const last=levels.at(-1),o=offset(k);
   if(last&&Math.abs(o-median(last.offsets))<=STEP_LEVEL){last.windows.push(w);last.offsets.push(o);}else levels.push({windows:[w],offsets:[o]});
  });return levels;};
 let levels=build(new Set());
 // A level resting on one window is noise: drop that window and group again.
 const lone=new Set(levels.filter(l=>l.windows.length<2).flatMap(l=>l.windows));
 if(lone.size)levels=build(lone);
 if(levels.length<2||levels.length>8||levels.some(l=>l.windows.length<2))return {...base,plan:null,needsMore:false};
 // Each level's shift: the median distance between its voices and the lines that meet them.
 const deltas=levels.map(l=>{const at=median(l.offsets),residuals:number[]=[];
  for(const w of l.windows)for(const o of byWindow[w]!){const s=nearest(starts,o,1,at);if(s!==undefined)residuals.push(o-LEAD-(s+at));}
  return Math.round((at+median(residuals))*1000)/1000;});
 // A change goes in the longest pause in the lines between the two levels' windows (an ad break has no dialogue).
 const segments=[{from:starts[0]!,delta:deltas[0]!}];
 for(let i=1;i<levels.length;i++){
  const lo=windows[levels[i-1]!.windows.at(-1)!]!.b-deltas[i-1]!,hi=windows[levels[i]!.windows[0]!]!.a-deltas[i]!;
  let from:number|undefined,gap=-1;
  for(let j=lowerBound(starts,lo);j+1<starts.length&&starts[j+1]!<=hi;j++)if(starts[j+1]!-starts[j]!>gap){gap=starts[j+1]!-starts[j]!;from=starts[j+1]!;}
  from??=starts[Math.min(starts.length-1,lowerBound(starts,(lo+hi)/2))]!;
  if(from<=segments.at(-1)!.from)return {...base,plan:null,needsMore:false};
  segments.push({from,delta:deltas[i]!});
 }
 if(segments.every(s=>Math.abs(s.delta)<IN_PLACE))return {...base,plan:null,needsMore:false};
 return {...base,plan:{segments,matched:fit.share},needsMore:false};
}

/** A subtitle checked against the video's voices: a clear fit confirms it (in place) or authorizes one correction; a clear
 *  step fit authorizes a retime per stretch (applied when the file is opened, like an embedded-track step retime). */
export function withSpeechTiming(verification:Verification,timeline:number[],speech:SpeechTimeline&{dense?:boolean}):Verification{
 if(!verification.ok)return verification;
 const fit=fitToSpeech(timeline,speech);
 if(!fit){
  const steps=fitSpeechSteps(timeline,speech);
  if(steps?.plan){
   const maxMovement=Math.max(...steps.plan.segments.map(s=>Math.abs(s.delta)));
   return {...verification,offset:0,rate:1,agreement:steps.share,runnerUp:steps.chance,differentCut:false,groupConsistent:true,maxMovement,
    timingAnchored:true,timingSource:'embedded',speechTiming:true,lineRetime:true};
  }
  return steps?.needsMore?{...verification,speechNeedsMore:true}:verification;
 }
 const first=Math.min(...timeline),last=Math.max(...timeline);
 const maxMovement=Math.max(Math.abs(first*(fit.rate-1)+fit.offset),Math.abs(last*(fit.rate-1)+fit.offset));
 return {...verification,offset:fit.inPlace?0:fit.offset,rate:fit.inPlace?1:fit.rate,agreement:fit.share,runnerUp:fit.runnerUp,differentCut:false,groupConsistent:true,
  maxMovement:fit.inPlace?0:maxMovement,timingAnchored:true,timingSource:'embedded',speechTiming:true,...(fit.inPlace?{withinSecond:true}:{shiftVerified:true})};
}
/** The per-stretch retime of a step fit, for the file served when the row is opened. */
export function speechRetimePlan(timeline:number[],speech:SpeechTimeline&{dense?:boolean}):RetimePlan|null{
 return fitToSpeech(timeline,speech)?null:fitSpeechSteps(timeline,speech)?.plan??null;
}
