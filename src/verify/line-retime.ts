import {formatClock,isAssContent,parseTimingHeader,type TimingLine} from '../shift/timestamps.js';
/**
 * Step-wise retiming for subtitles that drift in steps (e.g. ad-break gaps). A Viterbi pass over
 * nearby line pairings keeps only long, consistent levels, which chance matches cannot form.
 */
export interface RetimeSegment {from:number;delta:number}
export interface RetimePlan {segments:RetimeSegment[];matched:number}

/** Bound the Viterbi pass; real subtitles have a few thousand lines. */
export const MAX_RETIME_CUES=5000;
const LIMITS={maxDelta:30,tolerance:.3,jumpCost:6,unmatchedCost:1,minSegmentLines:15,minMatched:.85,maxSegments:12,candidates:12};

/** Gaps only push later lines later; backwards-running lines mean a different cut, not drift. */
export function planLineRetime(subtitle:number[],reference:number[]):RetimePlan|null{
 if(subtitle.length<50||reference.length<50||subtitle.length>MAX_RETIME_CUES||reference.length>MAX_RETIME_CUES)return null;
 for(let i=1;i<subtitle.length;i++)if(subtitle[i]!<subtitle[i-1]!-.5)return null;
 const sub=[...subtitle].sort((a,b)=>a-b),ref=[...reference].sort((a,b)=>a-b);
 // Candidate deltas: reference starts within the maximum delta, nearest first.
 const cands:number[][]=[];let lo=0;
 for(const t of sub){
  while(lo<ref.length&&ref[lo]!<t-LIMITS.maxDelta)lo++;
  const near:number[]=[];for(let k=lo;k<ref.length&&ref[k]!<=t+LIMITS.maxDelta;k++)near.push(ref[k]!-t);
  near.sort((a,b)=>Math.abs(a)-Math.abs(b));cands.push(near.slice(0,LIMITS.candidates*4));
 }
 // States per line: one per candidate delta, plus "unmatched" carrying the previous level.
 type State={cost:number;delta:number;matched:boolean;prev:number;jumps:number};
 let rows:State[][]=[];
 rows.push([...cands[0]!.map(d=>({cost:0,delta:d,matched:true,prev:-1,jumps:0})),{cost:LIMITS.unmatchedCost,delta:0,matched:false,prev:-1,jumps:0}]);
 for(let i=1;i<sub.length;i++){
  const prev=rows[i-1]!,row:State[]=[];
  const best=(delta:number,matched:boolean)=>{
   let pick:State|undefined;
   for(const [p,s] of prev.entries()){
    const same=Math.abs(s.delta-delta)<=LIMITS.tolerance;
    const cost=s.cost+(matched?0:LIMITS.unmatchedCost)+(same?Math.abs(s.delta-delta)*.5:LIMITS.jumpCost);
    if(!pick||cost<pick.cost)pick={cost,delta:matched?delta:s.delta,matched,prev:p,jumps:s.jumps+(same?0:1)};
   }
   return pick!;
  };
  for(const d of cands[i]!)row.push(best(d,true));
  // Unmatched keeps each previous level: take the cheapest carrier.
  let carry:State|undefined;for(const [p,s] of prev.entries()){const cost=s.cost+LIMITS.unmatchedCost;if(!carry||cost<carry.cost)carry={cost,delta:s.delta,matched:false,prev:p,jumps:s.jumps};}
  row.push(carry!);
  // Keep the cheapest states; the path cannot need more than this many alternatives.
  rows.push(row.sort((a,b)=>a.cost-b.cost).slice(0,LIMITS.candidates*4));
 }
 // Backtrack.
 let at=rows.at(-1)!.reduce((m,s,k,all)=>s.cost<all[m]!.cost?k:m,0);
 const path:Array<{delta:number;matched:boolean}>=new Array(sub.length);
 for(let i=sub.length-1;i>=0;i--){const s=rows[i]![at]!;path[i]={delta:s.delta,matched:s.matched};at=s.prev;}
 const matched=path.filter(p=>p.matched).length/sub.length;
 if(matched<LIMITS.minMatched)return null;
 // Split into stretches at level changes; each stretch's level is its median matched delta.
 // Deltas stay sorted as they arrive, so the running median costs no re-sort per line.
 const segments:Array<{start:number;end:number;deltas:number[]}>=[];
 const insert=(sorted:number[],value:number)=>{let lo=0,hi=sorted.length;while(lo<hi){const mid=(lo+hi)>>1;if(sorted[mid]!<=value)lo=mid+1;else hi=mid;}sorted.splice(lo,0,value);};
 const level=(sorted:number[])=>sorted.length?sorted[sorted.length>>1]!:undefined;
 for(let i=0;i<sub.length;i++){
  const last=segments.at(-1);
  const current=last?level(last.deltas):undefined;
  if(last&&(!path[i]!.matched||current===undefined||Math.abs(path[i]!.delta-current)<=LIMITS.tolerance)){last.end=i;if(path[i]!.matched)insert(last.deltas,path[i]!.delta);}
  else segments.push({start:i,end:i,deltas:path[i]!.matched?[path[i]!.delta]:[]});
  if(segments.length>LIMITS.maxSegments)return null;
 }
 if(segments.some(s=>s.end-s.start+1<LIMITS.minSegmentLines||!s.deltas.length))return null;
 const plan=segments.map(s=>({from:sub[s.start]!,delta:level(s.deltas)!}));
 if(plan.every(s=>Math.abs(s.delta)<.3))return null; // already in sync; nothing to retime
 if(plan.some(s=>Math.abs(s.delta)>LIMITS.maxDelta))return null;
 return {segments:plan,matched};
}

export function retimeAt(plan:RetimePlan,time:number):number{
 let delta=plan.segments[0]!.delta;for(const s of plan.segments){if(time>=s.from-1e-6)delta=s.delta;else break;}
 return time+delta;
}
export function retimeTimeline(timeline:number[],plan:RetimePlan):number[]{return timeline.map(t=>retimeAt(plan,t));}

/** Retime SRT/WebVTT by plan without creating new overlaps (existing ones are kept); ASS returns null. */
export function retimeSubtitle(body:string,plan:RetimePlan):string|null{
 if(isAssContent(body))return null;
 const lines=body.split('\n'),timings:Array<{index:number;start:number;end:number;delta:number;timing:TimingLine}>=[];
 for(const [index,line] of lines.entries()){
  if(!line.includes('-->'))continue;
  const timing=parseTimingHeader(line);if(!timing)continue;
  const start=retimeAt(plan,timing.start);
  timings.push({index,start,end:start+(timing.end-timing.start),delta:start-timing.start,timing});
 }
 for(let k=0;k+1<timings.length;k++){
  const a=timings[k]!,b=timings[k+1]!;
  if(Math.abs(a.delta-b.delta)>1e-6&&a.end>b.start-.04)a.end=Math.max(a.start+.2,b.start-.04);
 }
 for(const t of timings){
  const {timing}=t;
  lines[t.index]=timing.before+formatClock(t.start,timing.startClock.sep)+' --> '+formatClock(t.end,timing.endClock.sep)+timing.after;
 }
 return lines.join('\n');
}
