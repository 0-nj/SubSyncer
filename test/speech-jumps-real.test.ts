import {describe,expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import {fitToSpeech,speechRetimePlan,withSpeechTiming} from '../src/verify/speech-timing.js';
import {retimeTimeline} from '../src/verify/line-retime.js';

// A real film heard by SubSyncer: The Suspect (1944), 84 minutes, its published English subtitle in sync with it.
const data=JSON.parse(readFileSync(new URL('./fixtures/speech-suspect-1944.json',import.meta.url),'utf8'));
const first={windows:data.first.windows,onsets:data.first.onsets};
const all={windows:[...data.first.windows,...data.extra.windows].sort((a:number[],b:number[])=>a[0]!-b[0]!),onsets:[...data.first.onsets,...data.extra.onsets].sort((a:number,b:number)=>a-b),dense:true};
const timeline:number[]=data.timeline;
const cut=(t:number[],at:number,by:number)=>t.map(x=>x>=at?x+by:x);
const mid=timeline[timeline.length>>1]!;

describe('jumps on a real film (The Suspect, 1944)',()=>{
 it('the published subtitle is in sync',()=>{expect(fitToSpeech(timeline,all)?.inPlace).toBe(true);});
 for(const [label,t] of [['+35 s from the middle',cut(timeline,mid,35)],['-25 s from the middle',cut(timeline,mid,-25)],['+60 s from a third',cut(timeline,timeline[Math.floor(timeline.length/3)]!,60)],['25 fps with +35 s',cut(timeline,mid,35).map(x=>x*25/23.976)]] as const){
  it(`a cut of ${label} is put back on the voices`,()=>{
   const plan=speechRetimePlan(t,all)!;
   expect(plan).not.toBeNull();
   expect(fitToSpeech(retimeTimeline(t,plan),all)?.inPlace).toBe(true);
  });
 }
 it('from the first windows alone, a cut that half fits one shift asks for the extra windows',()=>{
  expect(withSpeechTiming({ok:true,status:200},cut(timeline,mid,35),first).speechNeedsMore).toBe(true);
 });
});
