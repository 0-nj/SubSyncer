import {it,expect} from 'vitest';
import {planGroupedReads} from '../src/video-sync/grouped-reads.js';
it('combines nearby packets but skips distant video regions',()=>{
 expect(planGroupedReads([{from:100,to:111},{from:4000,to:4511},{from:4000000,to:4000511}])).toEqual([{from:100,to:4511},{from:4000000,to:4000511}]);
});
it('shrinks grouping gaps to stay inside its download budget',()=>{
 const plan=planGroupedReads([{from:0,to:99},{from:60000,to:60099}],1000)!;
 expect(plan).toHaveLength(2);expect(plan.reduce((n,r)=>n+r.to-r.from+1,0)).toBeLessThanOrEqual(1000);
});
it('refuses a plan when even the required bytes exceed the budget',()=>{
 expect(planGroupedReads([{from:0,to:1024}],1024)).toBeNull();
});
it('bounds individual chunks while retaining every requested range',()=>{
 const input=Array.from({length:100},(_,i)=>({from:i*10000,to:i*10000+511})),plan=planGroupedReads(input)!;
 expect(plan.every(r=>r.to-r.from+1<=128*1024)).toBe(true);
 expect(input.every(r=>plan.some(p=>p.from<=r.from&&p.to>=r.to))).toBe(true);
});
