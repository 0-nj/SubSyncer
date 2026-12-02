export interface ByteRange {from:number;to:number}
/** Bound both unwanted video bytes between packets and the total retained buffers. */
export function planGroupedReads(input:ByteRange[],budget=24*1024*1024):ByteRange[]|null {
 const sorted=input.map(r=>({...r})).sort((a,b)=>a.from-b.from);
 for(let gap=65536;gap>=0;gap=gap>0?Math.floor(gap/2): -1){
  const ranges:ByteRange[]=[];
  for(const range of sorted){
   const last=ranges.at(-1);
   if(last&&range.from<=last.to+gap+1&&Math.max(last.to,range.to)-last.from+1<=128*1024)last.to=Math.max(last.to,range.to);
   else ranges.push({...range});
  }
  if(ranges.reduce((sum,r)=>sum+r.to-r.from+1,0)<=budget)return ranges;
 }
 return null;
}
