import {afterEach,expect,it,vi} from 'vitest';
import {budgetSlot,pacedSlot,pacingKey} from '../src/video-sync/pacer.js';
afterEach(()=>vi.useRealTimers());
it('groups CDN nodes of one provider and spaces request starts across independent jobs',async()=>{
 expect(pacingKey('https://store-031.weur.tb-cdn.st/dl/x')).toBe(pacingKey('https://store-002.eus.tb-cdn.st/dl/y'));
 expect(pacingKey('https://a.torbox.app/x')).not.toBe(pacingKey('https://b.example.com/x'));
 vi.useFakeTimers();const starts:number[]=[];
 const job=async(n:number)=>{for(let i=0;i<n;i++){await pacedSlot('jobs.example',100);starts.push(Date.now());}};
 const both=Promise.all([job(5),job(5)]);
 await vi.advanceTimersByTimeAsync(1100);await both;
 starts.sort((a,b)=>a-b);
 // Ten starts from two jobs still respect one shared 100 ms schedule.
 for(let i=1;i<starts.length;i++)expect(starts[i]!-starts[i-1]!).toBeGreaterThanOrEqual(100);
});
it('bursts within a per-minute budget, then refills as the previous minute ages out',async()=>{
 vi.useFakeTimers();vi.setSystemTime(Date.UTC(2026,9,21,4,0,0));
 const starts:number[]=[];
 const job=async(n:number)=>{for(let i=0;i<n;i++){await budgetSlot('budget.example',100,50);starts.push(Date.now());}};
 const run=Promise.all([job(75),job(75)]);
 await vi.advanceTimersByTimeAsync(180000);await run;
 const t0=Date.UTC(2026,9,21,4,0,0);
 // The first 100 go out at the burst spacing: 20 per second.
 expect(starts[99]!-t0).toBeLessThan(5100);
 // The rest wait for the weighted count to fall under the budget, never above it.
 const minuteOf=(t:number)=>Math.floor(t/60000);
 for(const t of starts){
  const cur=starts.filter(x=>minuteOf(x)===minuteOf(t)&&x<=t).length,prev=starts.filter(x=>minuteOf(x)===minuteOf(t)-1).length;
  expect(prev*(1-(t%60000)/60000)+cur).toBeLessThanOrEqual(100.0001);
 }
 expect(starts.length).toBe(150);
});
