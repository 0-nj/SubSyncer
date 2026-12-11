import {formatClock,isAssContent,parseTimingHeader,type TimingLine} from '../shift/timestamps.js';
/**
 * Step-wise retiming for subtitles that drift in steps (e.g. ad-break gaps). A Viterbi pass over
 * nearby line pairings keeps only long, consistent levels, which chance matches cannot form.
 */
export interface RetimeSegment {from:number;delta:number}
export interface RetimePlan {segments:RetimeSegment[];matched:number}

/** Bound the Viterbi pass; real subtitles have a few thousand lines. */
export const MAX_RETIME_CUES=5000;
/** minMatched: a translation merges and splits lines, so even a synced Arabic file has only ~45–60% of its starts
 *  within 0.3 s of an English line (a wrong episode or show: ~10%). The plan is only a proposal: lineRetimePlan
 *  accepts it only when the retimed file is within a second of every trusted track, in every third, beating chance. */
const LIMITS={maxDelta:30,tolerance:.3,jumpCost:6,unmatchedCost:1,minSegmentLines:15,minMatched:.35,maxSegments:12,maxRawSegments:60,candidates:12,
 levelMargin:.1,minSegmentFit:.3,chanceShifts:[-8,-5,-3,3,5,8]};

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
  // Unmatched keeps each previous level (cheapest carrier per level). One carrier for the whole row let only the
  // cheapest level through a line with no counterpart, so a new level, having just paid for its jump, died at
  // the first merged or split line of a translation and steps were found late or not at all.
  const carried=new Map<number,State>();
  for(const [p,s] of prev.entries()){
   const cost=s.cost+LIMITS.unmatchedCost,have=carried.get(s.delta);
   if(!have||cost<have.cost)carried.set(s.delta,{cost,delta:s.delta,matched:false,prev:p,jumps:s.jumps});
  }
  row.push(...carried.values());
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
  if(segments.length>LIMITS.maxRawSegments)return null;
 }
 // A few lines at a level of their own between two long stretches are mostly merged or split translation lines
 // (a level a few tenths off), not a real edit: fold each short stretch into the neighbour whose level is
 // closest, then join neighbours that now share a level. A real ad-break step lasts far longer than 15 lines.
 const merge=(a:number,b:number)=>{
  const x=segments[a]!,y=segments[b]!,deltas=[...x.deltas,...y.deltas].sort((p,q)=>p-q);
  segments.splice(Math.min(a,b),2,{start:Math.min(x.start,y.start),end:Math.max(x.end,y.end),deltas});
 };
 const size=(s:{start:number;end:number})=>s.end-s.start+1;
 for(;;){
  let shortest=-1;
  for(const [k,s] of segments.entries())if((size(s)<LIMITS.minSegmentLines||!s.deltas.length)&&(shortest<0||size(s)<size(segments[shortest]!)))shortest=k;
  if(shortest<0||segments.length<2)break;
  const own=level(segments[shortest]!.deltas);
  // No level on either side (no matched line): the longer neighbour takes it.
  const distance=(k:number)=>{
   if(k<0||k>=segments.length)return Infinity;
   const other=level(segments[k]!.deltas);
   return own===undefined||other===undefined?1e9-size(segments[k]!):Math.abs(other-own);
  };
  merge(shortest,distance(shortest-1)<=distance(shortest+1)?shortest-1:shortest+1);
 }
 const join=()=>{for(let k=1;k<segments.length;)if(Math.abs(level(segments[k]!.deltas)!-level(segments[k-1]!.deltas)!)<=LIMITS.tolerance)merge(k-1,k);else k++;};
 join();
 if(segments.some(s=>!s.deltas.length))return null;
 // Share of a stretch's lines with a reference start within tolerance once moved by `delta`.
 const fit=(s:{start:number;end:number},delta:number)=>{
  let hits=0;
  for(let i=s.start;i<=s.end;i++){
   const t=sub[i]!+delta;let lo=0,hi=ref.length;
   while(lo<hi){const mid=(lo+hi)>>1;if(ref[mid]!<t-LIMITS.tolerance)lo=mid+1;else hi=mid;}
   if(lo<ref.length&&ref[lo]!<=t+LIMITS.tolerance)hits++;
  }
  return hits/size(s);
 };
 // A level of its own must be earned: a stretch whose lines fit a neighbour's level about as well joins that
 // neighbour (with few lines on a line, chance can line up a run at a level seconds off), and every stretch must
 // fit its level well beyond chance shifts of it, or there is no plan.
 for(let changed=true;changed&&segments.length>1;){
  changed=false;
  for(let k=0;k<segments.length;k++){
   const s=segments[k]!,own=fit(s,level(s.deltas)!);
   const options=[k-1,k+1].filter(n=>n>=0&&n<segments.length).map(n=>({n,fit:fit(s,level(segments[n]!.deltas)!)})).sort((a,b)=>b.fit-a.fit);
   if(options[0]&&options[0].fit>=own-LIMITS.levelMargin){merge(k,options[0].n);join();changed=true;break;}
  }
 }
 for(const s of segments){
  const at=level(s.deltas)!,own=fit(s,at),chance=Math.max(...LIMITS.chanceShifts.map(shift=>fit(s,at+shift)));
  if(own<LIMITS.minSegmentFit||own<chance*2)return null;
 }
 if(segments.length>LIMITS.maxSegments)return null;
 if(segments.some(s=>size(s)<LIMITS.minSegmentLines||!s.deltas.length))return null;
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
