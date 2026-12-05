import {describe,expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import {fitSpeechSteps,fitToSpeech,withSpeechTiming,speechRetimePlan} from '../src/verify/speech-timing.js';
import {retimeTimeline,retimeSubtitle} from '../src/verify/line-retime.js';
import {timingReady} from '../src/label/timing.js';

const data=JSON.parse(readFileSync(new URL('./fixtures/speech-steps-rainmaker.json',import.meta.url),'utf8'));
const first={windows:data.first.windows,onsets:data.first.onsets};
const all={windows:[...data.first.windows,...data.extra.windows].sort((a:number[],b:number[])=>a[0]!-b[0]!),onsets:[...data.first.onsets,...data.extra.onsets].sort((a:number,b:number)=>a-b),dense:true};
const tl=(k:string):number[]=>data.timelines[k];

describe('step-wise drift timed by voices (The Rainmaker S01E10, another edit\'s ad breaks)',()=>{
 it('one shift fits neither the first windows nor all of them',()=>{
  expect(fitToSpeech(tl('e10_right'),first)).toBeNull();
  expect(fitToSpeech(tl('e10_right'),all)).toBeNull();
 });
 it('85 voices only ask for more windows; wrong episodes do not',()=>{
  const right=fitSpeechSteps(tl('e10_right'),first)!;
  expect(right.plan).toBeNull();expect(right.needsMore).toBe(true);
  for(const k of ['e8_wrong','e1_wrong'])expect(fitSpeechSteps(tl(k),first)?.needsMore).toBe(false);
  expect(withSpeechTiming({ok:true,status:200},tl('e10_right'),first).speechNeedsMore).toBe(true);
 });
 it('152 voices prove the steps and place them at the ad breaks',()=>{
  const fit=fitSpeechSteps(tl('e10_right'),all)!;
  expect(fit.plan).not.toBeNull();expect(fit.share-fit.chance).toBeGreaterThan(.12);
  const deltas=fit.plan!.segments.map(s=>s.delta);
  expect(deltas.length).toBeGreaterThanOrEqual(4);
  expect(deltas[0]).toBeGreaterThan(.7);expect(deltas[0]).toBeLessThan(1.7);
  expect(deltas.at(-1)).toBeGreaterThan(6);expect(deltas.at(-1)).toBeLessThan(7.1);
  for(let i=1;i<deltas.length;i++)expect(deltas[i]).toBeGreaterThan(deltas[i-1]!);
  // Minutes 7-11 are +2.3 s (voices at 7:37 and 9:27), not left at the first stretch's +1.2 s.
  const at=(t:number)=>{let d=fit.plan!.segments[0]!.delta;for(const s of fit.plan!.segments)if(t>=s.from)d=s.delta;return d;};
  expect(at(500)).toBeGreaterThan(1.9);expect(at(500)).toBeLessThan(2.7);
  // Retimed, the subtitle sits on the voices: one shift now fits it in place.
  const retimed=retimeTimeline(tl('e10_right'),fit.plan!);
  expect(fitToSpeech(retimed,all)?.inPlace).toBe(true);
  // The other release of the same text is fitted too.
  expect(fitSpeechSteps(tl('e10_right_other'),all)?.plan).not.toBeNull();
 });
 it('never retimes another episode\'s subtitle by steps',()=>{
  for(const k of ['e9_wrong','e7_wrong','e8_wrong','e1_wrong']){
   const fit=fitSpeechSteps(tl(k),all)!;
   expect(fit.plan,k).toBeNull();expect(fit.needsMore,k).toBe(false);
   expect(speechRetimePlan(tl(k),all),k).toBeNull();
  }
 });
 it('marks the row ready for a per-stretch retime when opened, and retimes an SRT body',()=>{
  const v=withSpeechTiming({ok:true,status:200},tl('e10_right'),all);
  expect(v.lineRetime).toBe(true);expect(v.speechTiming).toBe(true);expect(timingReady(v,true)).toBe(true);
  const plan=speechRetimePlan(tl('e10_right'),all)!;
  const srt=tl('e10_right').slice(0,3).map((t,i)=>{const c=(x:number)=>new Date(x*1000).toISOString().slice(11,23).replace('.',',');return `${i+1}\n${c(t)} --> ${c(t+1)}\nline\n`;}).join('\n');
  const body=retimeSubtitle(srt,plan)!;
  expect(body).toContain('00:00:0'+(tl('e10_right')[0]!+plan.segments[0]!.delta).toFixed(3).replace('.',',').slice(0,5));
 });
});
