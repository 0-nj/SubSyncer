import {expect,it} from 'vitest';
import {planLineRetime,retimeTimeline,retimeSubtitle} from '../src/verify/line-retime.js';
import {lineRetimePlan,withinOneSecond} from '../src/verify/video-timing.js';
import type {VideoTimingReference} from '../src/video-sync/service.js';
import {parseRelease} from '../src/parse/release.js';
import {releaseAffinity} from '../src/score/score.js';

let at=20;const base=Array.from({length:600},(_,i)=>at+=2+((i*7919)%89)/12);
let seed=11;const random=()=>(seed=(seed*16807)%2147483647)/2147483647;
const ref=(timeline:number[],fps?:number):VideoTimingReference=>({timeline,source:'embedded',method:'mkv-index',bytesRead:0,...(fps?{fps}:{})});
/** The video has a scene the subtitle's cut lacks: `seconds` of extra dialogue after line `from`. */
function withScene(timeline:number[],from:number,seconds:number):number[]{
 const gapStart=timeline[from-1]!+1,extra=Array.from({length:Math.floor(seconds/3)},(_,k)=>gapStart+1+k*3);
 return [...timeline.slice(0,from),...extra,...timeline.slice(from).map(t=>t+seconds)].sort((a,b)=>a-b);
}

it('finds a step far beyond 30 s when the video has a scene the subtitle lacks (recap, longer cut)',()=>{
 const video=withScene(base,250,75);
 const plan=planLineRetime(base,video)!;
 expect(plan).not.toBeNull();
 expect(plan.segments.map(s=>Math.round(s.delta))).toEqual([0,75]);
 expect(withinOneSecond(base,video)).toBe(false);
 expect(withinOneSecond(retimeTimeline(base,plan),video)).toBe(true);
});
it('finds a far backward step when the subtitle has a scene the video lacks',()=>{
 const subtitle=withScene(base,300,90);
 const plan=lineRetimePlan(subtitle,ref(base))!;
 expect(plan).not.toBeNull();
 expect(plan.segments.map(s=>Math.round(s.delta))).toEqual([0,-90]);
});
it('finds a far step in a translation that merges and splits lines',()=>{
 const video=withScene(base,200,120);
 const translation=base.flatMap((t,i)=>i%7===3?[]:[random()<.65?t+(random()-.5)*.2:t+(random()<.5?-1:1)*(.3+random()*.6)]);
 const plan=lineRetimePlan(translation,ref(video))!;
 expect(plan).not.toBeNull();
 expect(plan.segments.map(s=>Math.round(s.delta))).toEqual([0,120]);
});
it('retimes a 25 fps subtitle with ad-break steps onto a 23.976 fps video',()=>{
 const pal=base.map((t,i)=>(t+1.4*Math.floor(i/150))*23.976/25);
 expect(planLineRetime(pal,base)).toBeNull();
 expect(lineRetimePlan(pal,ref(base,23.976))).toBeNull(); // no frame-rate hint from the whole-file alignment
 const plan=lineRetimePlan(pal,ref(base,23.976),{rate:25/23.976})!;
 expect(plan).not.toBeNull();
 expect(plan.rate).toBeCloseTo(25/23.976,6);
 expect(plan.segments.map(s=>+(-s.delta).toFixed(1)||0)).toEqual([0,1.4,2.8,4.2]);
 expect(withinOneSecond(retimeTimeline(pal,plan),base)).toBe(true);
 const srt=pal.slice(0,3).map((t,i)=>`${i+1}\n${clock(t)} --> ${clock(t+2)}\nline\n`).join('\n');
 const out=retimeSubtitle(srt,plan)!;
 const [start,end]=out.split('\n')[1]!.split(' --> ').map(c=>{const [h,m,x]=c.split(':');return +h!*3600+ +m!*60+ +x!.replace(',','.');});
 expect(start).toBeCloseTo(base[0]!,2);expect(end!-start!).toBeCloseTo(2*25/23.976,2);
});
it('drops lines a far step moves before the video starts',()=>{
 const out=retimeSubtitle('1\n00:00:05,000 --> 00:00:07,000\nA\n\n2\n00:01:40,000 --> 00:01:42,000\nB\n',{segments:[{from:0,delta:-60}],matched:1})!;
 expect(out).not.toContain('A');expect(out).toContain('1\n00:00:40,000 --> 00:00:42,000\nB');
});
it('still refuses unrelated files, quickly, at every frame rate',()=>{
 let at2=33;const unrelated=Array.from({length:3000},(_,i)=>at2+=2.1+((i*104729)%67)/9);
 let at3=31;const video=Array.from({length:3000},(_,i)=>at3+=2+((i*7919)%89)/12);
 const started=performance.now();
 expect(lineRetimePlan(unrelated,ref(video),{rate:25/23.976})).toBeNull();
 const ms=performance.now()-started;console.log('unrelated 3000 lines, two rates:',Math.round(ms),'ms');
 expect(ms).toBeLessThan(2000);
});
it('ranks UK and US broadcast cuts apart, without reading a film named "Us" as a tag',async()=>{
 const itv=await parseRelease('Downton.Abbey.S01E01.ITV.720p.HDTV.x264-FOV');
 const pbs=await parseRelease('Downton.Abbey.S01E01.PBS.Masterpiece.720p.HDTV.x264-GRP');
 const video=await parseRelease('Downton.Abbey.S01E01.UK.1080p.BluRay.x264-OTHER');
 expect([itv.broadcastRegion,pbs.broadcastRegion,video.broadcastRegion]).toEqual(['uk','us','uk']);
 expect(releaseAffinity(itv,video)).toBeGreaterThan(releaseAffinity(pbs,video));
 expect((await parseRelease('Us.2019.1080p.BluRay.x264-GRP')).broadcastRegion).toBeUndefined();
 expect((await parseRelease('Show.S01E01.BBC.vs.PBS.720p')).broadcastRegion).toBeUndefined();
});
function clock(t:number):string{const ms=Math.round(t*1000),p=(n:number,w=2)=>String(n).padStart(w,'0');return `${p(Math.floor(ms/3600000))}:${p(Math.floor(ms/60000)%60)}:${p(Math.floor(ms/1000)%60)},${p(ms%1000,3)}`;}

it('marks a 25 fps subtitle with ad-break steps for retiming through the whole-file alignment',async()=>{
 const {withVideoTiming}=await import('../src/verify/video-timing.js');
 const pal=base.map((t,i)=>(t+1.4*Math.floor(i/150))*23.976/25);
 const v=withVideoTiming({ok:true,status:200},pal,undefined,ref(base,23.976));
 expect(v.rate).toBeCloseTo(25/23.976,2);
 expect(v.lineRetime).toBe(true);
});
