import {describe,expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import {fitSpeechJumps,fitSpeechSteps,fitToSpeech,speechDecision,speechRetimePlan,withSpeechTiming} from '../src/verify/speech-timing.js';
import {retimeTimeline} from '../src/verify/line-retime.js';
import {timingReady} from '../src/label/timing.js';

// The Rainmaker S01E10 voices (first pass + extra windows) and subtitles of that episode and others.
const data=JSON.parse(readFileSync(new URL('./fixtures/speech-steps-rainmaker.json',import.meta.url),'utf8'));
const first={windows:data.first.windows,onsets:data.first.onsets};
const all={windows:[...data.first.windows,...data.extra.windows].sort((a:number[],b:number[])=>a[0]!-b[0]!),onsets:[...data.first.onsets,...data.extra.onsets].sort((a:number,b:number)=>a-b),dense:true};
const tl=(k:string):number[]=>data.timelines[k];
// The right subtitle put on the voices by its ad-break steps: in sync with this video.
const synced=retimeTimeline(tl('e10_right'),fitSpeechSteps(tl('e10_right'),all)!.plan!);
/** A subtitle made for another cut: from `at` on, every line comes `by` seconds later (a scene this video lacks). */
const cut=(timeline:number[],at:number,by:number)=>timeline.map(t=>t>=at?t+by:t);
const at=(plan:{segments:Array<{from:number;delta:number}>},t:number)=>{let d=plan.segments[0]!.delta;for(const s of plan.segments)if(t>=s.from)d=s.delta;return d;};

describe('jumps between cuts timed by voices',()=>{
 it('a subtitle already in sync stays one fit, with no jumps',()=>{
  const decision=speechDecision(synced,all);
  expect(decision.kind).toBe('fit');
  expect(speechRetimePlan(synced,all)).toBeNull();
 });
 for(const by of [35,-25,90]){
  it(`a scene of ${by} s from minute 20 on is found and each side put back on the voices`,()=>{
   const jumped=cut(synced,1200,by);
   expect(fitToSpeech(jumped,all)?.share??0).toBeLessThan(.6);
   const fit=fitSpeechJumps(jumped,all)!;
   expect(fit.plan,`share ${fit.share} chance ${fit.chance} single ${fit.single}`).not.toBeNull();
   expect(Math.abs(at(fit.plan!,600))).toBeLessThan(.4);
   expect(Math.abs(at(fit.plan!,1800+by)+by)).toBeLessThan(.4);
   const v=withSpeechTiming({ok:true,status:200},jumped,all);
   expect(v.lineRetime).toBe(true);expect(timingReady(v,true)).toBe(true);
   const retimed=retimeTimeline(jumped,speechRetimePlan(jumped,all)!);
   expect(fitToSpeech(retimed,all)?.inPlace).toBe(true);
  });
 }
 it('a jump between the first windows only is never a confident wrong answer',()=>{
  const jumped=cut(synced,1200,35);
  const fit=fitSpeechJumps(jumped,first);
  if(fit?.plan){const retimed=retimeTimeline(jumped,fit.plan);expect(fitToSpeech(retimed,all)?.share??0).toBeGreaterThan(.45);}
 });
 it('never retimes another episode\'s subtitle by jumps, cut or not',()=>{
  for(const k of ['e9_wrong','e7_wrong','e8_wrong','e1_wrong']){
   for(const timeline of [tl(k),cut(tl(k),1200,35),cut(tl(k),900,-40)]){
    expect(fitSpeechJumps(timeline,all)?.plan??null,k).toBeNull();
    expect(speechRetimePlan(timeline,all),k).toBeNull();
    expect(withSpeechTiming({ok:true,status:200},timeline,all).lineRetime,k).not.toBe(true);
   }
  }
 });
 it('a 25 fps subtitle with a cut is planned at that rate',()=>{
  const pal=cut(synced,1200,35).map(t=>t*25/23.976);
  const v=withSpeechTiming({ok:true,status:200},pal,all);
  expect(v.lineRetime).toBe(true);
  const plan=speechRetimePlan(pal,all)!;
  expect(plan.rate).toBeCloseTo(23.976/25,4);
  expect(fitToSpeech(retimeTimeline(pal,plan),all)?.inPlace).toBe(true);
 });
});
