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

/**
 * Jumps: a subtitle made for another cut (a scene missing or added, a longer recap partway through) is in sync before and
 * after the change, at offsets many seconds apart. The step fit follows changes of at most STEP_MAX between neighbouring
 * windows within ±NEAR; here the offset may also jump anywhere within ±FAR, at a cost, and each stretch must be held by
 * windows that clearly prefer its offset over the neighbouring stretch's (the idea of stremio-subsync's piece support, MIT).
 * Chance is the same subtitle moved further than FAR twice over, where no real alignment can be reached.
 */
const JUMP={step:.1,smallCost:3,jumpCost:5,minLevelShare:.4,minPrefer:.2,bigJump:10,minShare:.45,minMargin:.15,minGain:.12,maxLevels:5,
 overFit:.15,tryBelow:.6,sparseGap:240,chanceShifts:[-600,-420,-300,300,420,600]};
export interface SpeechJumps {plan:RetimePlan|null;share:number;chance:number;single:number;voices:number;windows:number;needsMore:boolean}
function jumpCounts(starts:number[],byWindow:number[][],rate:number):{counts:Uint16Array[];bins:number}{
 const half=Math.round(FAR/JUMP.step),bins=2*half+1;
 const counts=byWindow.map(onsets=>{
  const c=new Uint16Array(bins),seen=new Int32Array(bins).fill(-1);
  onsets.forEach((o,id)=>{
   const target=o-LEAD;
   for(let j=lowerBound(starts,(target-FAR-TOLERANCE)/rate);j<starts.length&&starts[j]!*rate<=target+FAR+TOLERANCE;j++){
    const centre=target-starts[j]!*rate,a=Math.max(0,Math.ceil((centre-TOLERANCE)/JUMP.step)+half),b=Math.min(bins-1,Math.floor((centre+TOLERANCE)/JUMP.step)+half);
    for(let k=a;k<=b;k++)if(seen[k]!==id){seen[k]=id;c[k]!++;}
   }
  });
  return c;
 });
 return {counts,bins};
}
/** Max of `src` over [k-r, k+r] for every k, and where it is (a monotone queue: linear in the bins). */
function slidingMax(src:Float64Array,r:number):{value:Float64Array;at:Int32Array}{
 const n=src.length,value=new Float64Array(n),at=new Int32Array(n),queue=new Int32Array(n);let head=0,tail=0;
 for(let i=0;i<n+r;i++){
  if(i<n){while(tail>head&&src[queue[tail-1]!]!<=src[i]!)tail--;queue[tail++]=i;}
  const k=i-r;if(k<0)continue;
  while(queue[head]!<k-r)head++;
  value[k]=src[queue[head]!]!;at[k]=queue[head]!;
 }
 return {value,at};
}
/** Best path through the windows: voices met, minus a cost for a small move (≤ STEP_MAX) and a larger one for any jump. */
function jumpPath(counts:Uint16Array[],bins:number):number[]{
 const reach=Math.round(STEP_MAX/JUMP.step),still=Math.round(.3/JUMP.step);
 let score=Float64Array.from(counts[0]!);const back:Int32Array[]=[];
 for(let w=1;w<counts.length;w++){
  let top=0;for(let k=1;k<bins;k++)if(score[k]!>score[top]!)top=k;
  const small=slidingMax(score,reach);
  const next=new Float64Array(bins),from=new Int32Array(bins);
  for(let k=0;k<bins;k++){
   // Staying (the nearest offset on a tie) wins ties, then a small move, then a jump.
   let best=-Infinity,arg=k;
   for(let j=Math.max(0,k-still);j<=Math.min(bins-1,k+still);j++){const v=score[j]!;if(v>best||v===best&&Math.abs(j-k)<Math.abs(arg-k)){best=v;arg=j;}}
   if(small.value[k]!-JUMP.smallCost>best){best=small.value[k]!-JUMP.smallCost;arg=small.at[k]!;}
   if(score[top]!-JUMP.jumpCost>best){best=score[top]!-JUMP.jumpCost;arg=top;}
   next[k]=best+counts[w]![k]!;from[k]=arg;
  }
  score=next;back.push(from);
 }
 const centre=(bins-1)/2;let k=0;
 for(let j=1;j<bins;j++)if(score[j]!>score[k]!||score[j]===score[k]&&Math.abs(j-centre)<Math.abs(k-centre))k=j;
 const path=[k];for(let w=back.length-1;w>=0;w--){k=back[w]![k]!;path.unshift(k);}
 return path;
}
function jumpShare(starts:number[],byWindow:number[][],voices:number,rate:number){
 const {counts,bins}=jumpCounts(starts,byWindow,rate),path=jumpPath(counts,bins);
 let single=0;for(let k=0;k<bins;k++){let t=0;for(const c of counts)t+=c[k]!;single=Math.max(single,t);}
 return {share:sum(path.map((k,w)=>counts[w]![k]!))/voices,single:single/voices,path,counts,bins};
}
export function fitSpeechJumps(timeline:number[],speech:SpeechTimeline&{dense?:boolean},rates:number[]=[1]):SpeechJumps|null{
 const starts=timeline.filter(Number.isFinite).sort((a,b)=>a-b);
 const windows=speech.windows.map(([a,b])=>({a,b,onsets:speech.onsets.filter(o=>o>=a&&o<=b)})).filter(w=>w.onsets.length>=2).sort((x,y)=>x.a-y.a);
 const byWindow=windows.map(w=>w.onsets),voices=sum(byWindow.map(w=>w.length));
 if(windows.length<MIN_WINDOWS*2||voices<MIN_VOICES*3||starts.length<100)return null;
 // Another frame rate is taken only when it meets clearly more of the voices (at speed 1 a path can follow a slow
 // drift in small moves, and pass).
 const plain={rate:1,...jumpShare(starts,byWindow,voices,1)},passes=(t:typeof plain)=>t.share>=JUMP.minShare&&t.share-t.single>=JUMP.minGain;
 let fit=plain;
 for(const rate of new Set(rates.filter(r=>r!==1))){const t={rate,...jumpShare(starts,byWindow,voices,rate)};if(passes(t)&&t.share>=plain.share+RATE_MARGIN&&t.share>fit.share+(fit===plain?-RATE_MARGIN:0))fit=t;}
 const quick={share:fit.share,chance:0,single:fit.single,voices,windows:windows.length,plan:null,needsMore:false};
 if(!passes(fit))return quick;
 // Chance only for a path worth it: each costs a full pass.
 const rate=fit.rate,chance=Math.max(...JUMP.chanceShifts.map(d=>jumpShare(starts.map(t=>t+d/rate),byWindow,voices,rate).share));
 const base={share:fit.share,chance,single:fit.single,voices,windows:windows.length};
 const none={...base,plan:null,needsMore:false};
 if(fit.share-chance<JUMP.minMargin)return none;
 const offset=(k:number)=>-FAR+k*JUMP.step;
 // Windows on the path that met enough of their voices, grouped into stretches at one offset.
 type Level={windows:number[];offsets:number[]};
 const levels:Level[]=[];
 fit.path.forEach((k,w)=>{
  if(fit.counts[w]![k]!<Math.max(2,byWindow[w]!.length*JUMP.minLevelShare))return;
  const last=levels.at(-1),o=offset(k);
  if(last&&Math.abs(o-median(last.offsets))<=STEP_LEVEL){last.windows.push(w);last.offsets.push(o);}else levels.push({windows:[w],offsets:[o]});
 });
 if(levels.length<2||levels.length>JUMP.maxLevels)return none;
 const at=levels.map(l=>median(l.offsets));
 // Voices a window meets at an offset, give or take a tenth (the offset is read to a tenth).
 const metAt=(w:number,o:number)=>{const k=Math.round((o+FAR)/JUMP.step);let m=0;for(let j=Math.max(0,k-1);j<=Math.min(fit.bins-1,k+1);j++)m=Math.max(m,fit.counts[w]![j]!);return m;};
 for(const [i,l] of levels.entries()){
  const others=[at[i-1],at[i+1]].filter((o):o is number=>o!==undefined);
  // A stretch is held only by windows that prefer its offset clearly over its neighbours'; a big jump needs three.
  const held=l.windows.filter(w=>{const own=metAt(w,at[i]!),other=Math.max(0,...others.map(o=>metAt(w,o)));return own-other>=Math.max(2,byWindow[w]!.length*JUMP.minPrefer);}).length;
  const jump=Math.min(...others.map(o=>Math.abs(o-at[i]!)));
  if(held<(jump>=JUMP.bigJump?3:2))return none;
 }
 // Each stretch's shift: the median distance between its voices and the lines that meet them.
 const scaled=starts.map(t=>t*rate);
 const deltas=levels.map((l,i)=>{const residuals:number[]=[];
  for(const w of l.windows)for(const o of byWindow[w]!){const s=nearest(starts,o,rate,at[i]!);if(s!==undefined)residuals.push(o-LEAD-(s*rate+at[i]!));}
  return Math.round((at[i]!+median(residuals))*1000)/1000;});
 // A change goes in the longest pause in the lines between the two stretches' windows; a long unheard gap between them
 // asks for the extra windows first, which narrow where the change can be.
 const segments=[{from:starts[0]!,delta:deltas[0]!}];
 for(let i=1;i<levels.length;i++){
  const a=windows[levels[i-1]!.windows.at(-1)!]!,b=windows[levels[i]!.windows[0]!]!;
  if(b.a-a.b>JUMP.sparseGap&&speech.dense!==true)return {...base,plan:null,needsMore:true};
  const lo=a.b-deltas[i-1]!,hi=b.a-deltas[i]!;
  let from:number|undefined,gap=-1;
  for(let j=lowerBound(scaled,lo);j+1<scaled.length&&scaled[j+1]!<=hi;j++)if(scaled[j+1]!-scaled[j]!>gap){gap=scaled[j+1]!-scaled[j]!;from=starts[j+1]!;}
  from??=starts[Math.min(starts.length-1,lowerBound(scaled,(lo+hi)/2))]!;
  if(from<=segments.at(-1)!.from)return none;
  segments.push({from,delta:deltas[i]!});
 }
 if(rate===1&&segments.every(s=>Math.abs(s.delta)<IN_PLACE))return none;
 return {...base,plan:{segments,matched:fit.share,...(rate!==1?{rate}:{})},needsMore:false};
}

export type SpeechDecision={kind:'fit';fit:SpeechFit;needsMore?:boolean}|{kind:'plan';plan:RetimePlan;share:number;chance:number}|{kind:'none';needsMore:boolean};
/** One decision per subtitle and timing: a listed row is checked, then planned again when opened. */
const decisions=new WeakMap<object,Map<string,SpeechDecision>>();
/** One shift (or frame rate) when it fits well; else ad-break steps; else jumps between cuts. A fair one-shift fit is
 *  still compared with jumps: a scene missing halfway leaves only half the lines on the voices at one shift. */
export function speechDecision(timeline:number[],speech:SpeechTimeline&{dense?:boolean}):SpeechDecision{
 const memo=decisions.get(speech)??new Map<string,SpeechDecision>(),key=timeline.join(',');
 const saved=memo.get(key);if(saved)return saved;
 const decide=():SpeechDecision=>{
  const fit=fitToSpeech(timeline,speech);
  if(fit&&fit.share>=JUMP.tryBelow)return {kind:'fit',fit};
  const steps=fit?null:fitSpeechSteps(timeline,speech);
  if(steps?.plan)return {kind:'plan',plan:steps.plan,share:steps.share,chance:steps.chance};
  // With no one-shift fit at all, a subtitle for another frame rate drifts too far for any rate-1 path: every rate is tried.
  const jumps=fitSpeechJumps(timeline,speech,fit?(fit.rate!==1?[fit.rate]:[]):RATES);
  if(jumps?.plan&&(!fit||jumps.share>=fit.share+JUMP.overFit))return {kind:'plan',plan:jumps.plan,share:jumps.share,chance:jumps.chance};
  // A fair fit whose voices hint at a jump they are too few to place: kept for now, and the extra windows are asked for.
  if(fit)return {kind:'fit',fit,...(jumps?.needsMore?{needsMore:true}:{})};
  return {kind:'none',needsMore:steps?.needsMore===true||jumps?.needsMore===true};
 };
 const decision=decide();
 memo.set(key,decision);while(memo.size>64)memo.delete(memo.keys().next().value!);
 decisions.set(speech,memo);
 return decision;
}

/** A subtitle checked against the video's voices: a clear fit confirms it (in place) or authorizes one correction; a clear
 *  step or jump fit authorizes a retime per stretch (applied when the file is opened, like an embedded-track step retime). */
export function withSpeechTiming(verification:Verification,timeline:number[],speech:SpeechTimeline&{dense?:boolean}):Verification{
 if(!verification.ok)return verification;
 const decision=speechDecision(timeline,speech);
 if(decision.kind==='none')return decision.needsMore?{...verification,speechNeedsMore:true}:verification;
 if(decision.kind==='plan'){
  const {plan}=decision,rate=plan.rate??1,first=Math.min(...timeline),last=Math.max(...timeline);
  const maxMovement=Math.max(...plan.segments.map(s=>Math.max(Math.abs(s.delta+first*(rate-1)),Math.abs(s.delta+last*(rate-1)))));
  return {...verification,offset:0,rate:1,agreement:decision.share,runnerUp:decision.chance,differentCut:false,groupConsistent:true,maxMovement,
   timingAnchored:true,timingSource:'embedded',speechTiming:true,lineRetime:true};
 }
 const fit=decision.fit,more=decision.needsMore?{speechNeedsMore:true}:{};
 const first=Math.min(...timeline),last=Math.max(...timeline);
 const maxMovement=Math.max(Math.abs(first*(fit.rate-1)+fit.offset),Math.abs(last*(fit.rate-1)+fit.offset));
 return {...verification,offset:fit.inPlace?0:fit.offset,rate:fit.inPlace?1:fit.rate,agreement:fit.share,runnerUp:fit.runnerUp,differentCut:false,groupConsistent:true,
  maxMovement:fit.inPlace?0:maxMovement,timingAnchored:true,timingSource:'embedded',speechTiming:true,...(fit.inPlace?{withinSecond:true}:{shiftVerified:true}),...more};
}
/** The per-stretch retime of a step or jump fit, for the file served when the row is opened. */
export function speechRetimePlan(timeline:number[],speech:SpeechTimeline&{dense?:boolean}):RetimePlan|null{
 const decision=speechDecision(timeline,speech);
 return decision.kind==='plan'?decision.plan:null;
}
