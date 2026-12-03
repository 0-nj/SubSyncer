import type {Verification} from '../types.js';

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

/** A subtitle checked against the video's voices: a clear fit confirms it (in place) or authorizes one correction. */
export function withSpeechTiming(verification:Verification,timeline:number[],speech:SpeechTimeline):Verification{
 if(!verification.ok)return verification;
 const fit=fitToSpeech(timeline,speech);if(!fit)return verification;
 const first=Math.min(...timeline),last=Math.max(...timeline);
 const maxMovement=Math.max(Math.abs(first*(fit.rate-1)+fit.offset),Math.abs(last*(fit.rate-1)+fit.offset));
 return {...verification,offset:fit.inPlace?0:fit.offset,rate:fit.inPlace?1:fit.rate,agreement:fit.share,runnerUp:fit.runnerUp,differentCut:false,groupConsistent:true,
  maxMovement:fit.inPlace?0:maxMovement,timingAnchored:true,timingSource:'embedded',speechTiming:true,...(fit.inPlace?{withinSecond:true}:{shiftVerified:true})};
}
