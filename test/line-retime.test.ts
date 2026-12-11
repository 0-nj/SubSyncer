import {expect,it} from 'vitest';
import {planLineRetime,retimeTimeline,retimeSubtitle} from '../src/verify/line-retime.js';
import {withinOneSecond} from '../src/verify/video-timing.js';
let at=20;const video=Array.from({length:600},(_,i)=>at+=2+((i*7919)%89)/12);
// Release with ad gaps: every 100 lines the subtitle runs 1.3 s later; 3% of lines have no counterpart.
const gapped=video.map((t,i)=>t+1.3*Math.floor(i/100)).filter((_,i)=>i%33!==5);

it('finds ad-gap steps and retimes the subtitle onto the video',()=>{
 const plan=planLineRetime(gapped,video)!;
 expect(plan).not.toBeNull();expect(plan.segments.length).toBe(6);
 expect(plan.segments.map(s=>+s.delta.toFixed(1))).toEqual([0,-1.3,-2.6,-3.9,-5.2,-6.5]);
 expect(withinOneSecond(gapped,video)).toBe(false);
 expect(withinOneSecond(retimeTimeline(gapped,plan),video)).toBe(true);
});
it('rejects unrelated subtitles and subtitles that are already in sync',()=>{
 let at2=33;const unrelated=Array.from({length:600},(_,i)=>at2+=2.1+((i*104729)%67)/9);
 expect(planLineRetime(unrelated,video)).toBeNull();
 expect(planLineRetime(video.map(t=>t+0.1),video)).toBeNull();
});
it('rewrites SRT timestamps per stretch without overlapping cues at a step',()=>{
 const plan={segments:[{from:0,delta:0},{from:100,delta:-1.5}],matched:1};
 const out=retimeSubtitle('1\n00:01:39,000 --> 00:01:40,900\nA\n\n2\n00:01:41,000 --> 00:01:43,000\nB\n',plan)!;
 expect(out).toContain('00:01:39,000 --> 00:01:39,460');expect(out).toContain('00:01:39,500 --> 00:01:41,500');
});
it('does not retime a file whose own lines run backwards (an incompatible cut)',()=>{
 const backwards=video.map((t,i)=>t+(i<300?3:-7));
 expect(planLineRetime(backwards,video)).toBeNull();
});

// 2026-12-11 Breaking Bad S05E14: an Arabic HDTV subtitle on the Netflix file drifts in steps (0 → +0.4 → −0.7 →
// −1.6 → −2.3 s). A translation merges and splits lines, so only about half of its starts sit on an English line, and
// short stretches at a level of their own appear between the steps; the plan used to be refused for both.
it('retimes a translation whose lines only partly follow the video, folding short stretches',()=>{
 let seed=7;const random=()=>(seed=(seed*16807)%2147483647)/2147483647;
 const steps=[[0,0],[150,1.2],[300,2.6],[450,3.9]] as const;
 const shift=(i:number)=>[...steps].reverse().find(([from])=>i>=from)![1];
 const translation=video.flatMap((t,i)=>{
  if(i%7===3)return [];                                    // merged into the line before
  // As measured on the real file: ~2/3 of starts within 0.3 s of a video line, the rest 0.3–0.9 s off either way.
  const own=random()<.65?t+(random()-.5)*.2:t+(random()<.5?-1:1)*(.3+random()*.6);
  // A short stretch whose matched lines sit half a second off (a few re-cut lines, not an edit).
  return [own+shift(i)+(i>=200&&i<210?.5:0)];
 });
 const plan=planLineRetime(translation,video)!;
 expect(plan).not.toBeNull();
 expect(plan.matched).toBeLessThan(.85);
 expect(plan.segments.map(s=>Math.round(-s.delta*10)/10||0)).toEqual([0,1.2,2.6,3.9]);
 expect(withinOneSecond(translation,video)).toBe(false);
 expect(withinOneSecond(retimeTimeline(translation,plan),video)).toBe(true);
});
it('still refuses another episode at the lower matched share',()=>{
 let at3=25;const other=Array.from({length:520},(_,i)=>at3+=2.2+((i*48611)%71)/10);
 expect(planLineRetime(other,video)).toBeNull();
});
