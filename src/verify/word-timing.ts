import {dualCues} from '../dual.js';
import type {RetimePlan} from './line-retime.js';

/**
 * Timing a subtitle by the words it shares with one already synced in the same language (the idea of BttrSubs' word
 * timing): another release of the same text, made for another cut or frame rate, that the video's own timing could not
 * place. Runs of four words found once in each file are anchors; anchors that run in order and agree on a shift form
 * stretches, and each stretch is moved by its shift. Accepted only when the moved file then starts its lines where the
 * synced one does, far beyond chance.
 */
const WORDS={run:4,maxCues:5000,tolerance:.5,minLevelAnchors:5,minAnchors:20,minCover:.25,maxLevels:8,rateMargin:.1,
 near:1,minShare:.6,minMargin:.2,chanceShifts:[-8,-5,-3,3,5,8]};
const RATES=[1,25/23.976,23.976/25,24/23.976,23.976/24,25/24,24/25];
interface Anchor {sub:number;ref:number}
const words=(text:string)=>text.normalize('NFKC').toLowerCase().replace(/<[^>]*>/g,' ').match(/[\p{L}\p{N}]+/gu)??[];
/** Starts of each cue, and the runs of four words found exactly once in the file, with the cue each starts in. */
function runs(body:string):{starts:number[];unique:Map<string,number>}{
 const cues=dualCues(body).slice(0,WORDS.maxCues),flat:Array<{word:string;cue:number}>=[];
 cues.forEach((c,i)=>{for(const word of words(c.text))flat.push({word,cue:i});});
 const seen=new Map<string,number>(),twice=new Set<string>();
 for(let i=0;i+WORDS.run<=flat.length;i++){
  const key=flat.slice(i,i+WORDS.run).map(w=>w.word).join(' ');
  if(seen.has(key))twice.add(key);else seen.set(key,flat[i]!.cue);
 }
 for(const key of twice)seen.delete(key);
 return {starts:cues.map(c=>c.start),unique:seen};
}
/** Anchors in the order of both files: the longest run whose synced times rise with the subtitle's. */
function inOrder(anchors:Anchor[]):Anchor[]{
 const tails:number[]=[],tailAt:number[]=[],prev=new Int32Array(anchors.length).fill(-1);
 anchors.forEach((a,i)=>{
  let lo=0,hi=tails.length;while(lo<hi){const mid=(lo+hi)>>1;if(tails[mid]!<a.ref)lo=mid+1;else hi=mid;}
  if(lo>0)prev[i]=tailAt[lo-1]!;
  tails[lo]=a.ref;tailAt[lo]=i;
 });
 const out:Anchor[]=[];for(let i=tailAt[tails.length-1]??-1;i>=0;i=prev[i]!)out.unshift(anchors[i]!);
 return out;
}
const median=(v:number[])=>{const s=[...v].sort((a,b)=>a-b);return s[s.length>>1]!;};
interface Level {anchors:Anchor[];deltas:number[]}
function levelsAt(anchors:Anchor[],rate:number):Level[]{
 const levels:Level[]=[];
 for(const a of anchors){
  const d=a.ref-a.sub*rate,last=levels.at(-1);
  if(last&&Math.abs(d-median(last.deltas))<=WORDS.tolerance){last.anchors.push(a);last.deltas.push(d);}
  else levels.push({anchors:[a],deltas:[d]});
 }
 // A few anchors at a shift of their own are chance (a phrase said twice in other words): dropped, neighbours rejoined.
 const kept=levels.filter(l=>l.anchors.length>=WORDS.minLevelAnchors),joined:Level[]=[];
 for(const l of kept){const last=joined.at(-1);if(last&&Math.abs(median(l.deltas)-median(last.deltas))<=WORDS.tolerance){last.anchors.push(...l.anchors);last.deltas.push(...l.deltas);}else joined.push({anchors:[...l.anchors],deltas:[...l.deltas]});}
 return joined;
}
function shareNear(starts:number[],ref:number[],shift:number):number{
 let j=0,hits=0;
 for(const t0 of starts){const t=t0+shift;while(j<ref.length&&ref[j]!<t-WORDS.near)j++;if(j<ref.length&&Math.abs(ref[j]!-t)<=WORDS.near)hits++;}
 return starts.length?hits/starts.length:0;
}
/** The retime that puts `body` on `synced` (same language, already on the video), or null when the words do not show one. */
export function planByWords(body:string,synced:string):RetimePlan|null{
 const sub=runs(body),ref=runs(synced);
 if(sub.starts.length<50||ref.starts.length<50)return null;
 const anchors:Anchor[]=[];const pairs=new Set<string>();
 for(const [key,cue] of sub.unique){const other=ref.unique.get(key);if(other===undefined||pairs.has(cue+':'+other))continue;pairs.add(cue+':'+other);anchors.push({sub:sub.starts[cue]!,ref:ref.starts[other]!});}
 anchors.sort((a,b)=>a.sub-b.sub||a.ref-b.ref);
 const ordered=inOrder(anchors);
 if(ordered.length<WORDS.minAnchors)return null;
 const count=(levels:Level[])=>levels.reduce((n,l)=>n+l.anchors.length,0);
 // Another rate must anchor clearly more than none; between rates that anchor about as much, the one needing the fewest
 // stretches is the true one (24/25 and 23.976/25 differ by a second an hour, which a near rate makes up in steps).
 const plain={rate:1,levels:levelsAt(ordered,1)};
 const others=RATES.slice(1).map(rate=>({rate,levels:levelsAt(ordered,rate)})).filter(o=>count(o.levels)>=count(plain.levels)*(1+WORDS.rateMargin));
 const most=Math.max(0,...others.map(o=>count(o.levels)));
 const best=others.filter(o=>count(o.levels)>=most*.95).sort((a,b)=>a.levels.length-b.levels.length||count(b.levels)-count(a.levels))[0]??plain;
 const {rate,levels}=best,anchored=count(levels);
 if(!levels.length||levels.length>WORDS.maxLevels||anchored<WORDS.minAnchors||anchored<sub.starts.length*WORDS.minCover)return null;
 const starts=[...sub.starts].sort((a,b)=>a-b);
 // A change goes in the longest pause between the last anchor of one stretch and the first of the next.
 const segments=[{from:starts[0]!,delta:Math.round(median(levels[0]!.deltas)*1000)/1000}];
 for(let i=1;i<levels.length;i++){
  const lo=levels[i-1]!.anchors.at(-1)!.sub,hi=levels[i]!.anchors[0]!.sub;
  let from=hi,gap=-1;
  for(let j=0;j+1<starts.length;j++){if(starts[j]!<lo)continue;if(starts[j+1]!>hi)break;if(starts[j+1]!-starts[j]!>gap){gap=starts[j+1]!-starts[j]!;from=starts[j+1]!;}}
  if(from<=segments.at(-1)!.from)return null;
  segments.push({from,delta:Math.round(median(levels[i]!.deltas)*1000)/1000});
 }
 const plan:RetimePlan={segments,matched:anchored/sub.starts.length,...(rate!==1?{rate}:{})};
 // The moved file must start its lines where the synced one does, far beyond the same file moved seconds away.
 const at=(t:number)=>{let d=segments[0]!.delta;for(const s of segments)if(t>=s.from-1e-6)d=s.delta;return t*rate+d;};
 const moved=starts.map(at).sort((a,b)=>a-b),target=[...ref.starts].sort((a,b)=>a-b);
 const share=shareNear(moved,target,0),chance=Math.max(...WORDS.chanceShifts.map(d=>shareNear(moved,target,d)));
 return share>=WORDS.minShare&&share-chance>=WORDS.minMargin?plan:null;
}
