import {mockNetwork} from './mock-network.js';
import {afterEach,expect,it,vi} from 'vitest';
import {runPipeline} from '../src/pipeline.js';
import {loadConfig} from '../src/config.js';
import {parseShiftPath} from '../src/shift/route.js';
import {timingReady,timingPercent,partialTiming} from '../src/label/timing.js';
import {buildRowLabel,formatResultLabel} from '../src/label/label.js';
import type {Candidate,Verification} from '../src/types.js';

let position=20,seed=17;
const times=Array.from({length:90},()=>{seed=seed*16807%2147483647;position+=2+seed%500/100;return position;});
const stamp=(t:number)=>{const n=Math.round(t*1000);return [Math.floor(n/3600000),Math.floor(n/60000)%60,Math.floor(n/1000)%60].map(v=>String(v).padStart(2,'0')).join(':')+','+String(n%1000).padStart(3,'0');};
const srt=(offset=0)=>times.map((t,i)=>`${i+1}\n${stamp(t+offset)} --> ${stamp(t+offset+1)}\nحوار تجريبي`).join('\n\n');
const config={...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example',AUTO_SHIFT:'true',LANG_PREF:'ar'}),resultLocale:'en' as const,resultFormat:'{sync} · {percent}'};
const extras={filename:'Zwei.Staatsanwalte.2025.1080p.WEBRip.x264.AAC5.1-WORLD.mp4'};
afterEach(()=>vi.unstubAllGlobals());

it.each(['en','ar'] as const)('does not confirm or correct agreeing release-matched subtitles without video evidence (%s)',async resultLocale=>{
 mockNetwork(async(url:unknown)=>new Response(srt(String(url).includes('shifted')?4:0)));
 const result=await runPipeline([
  {id:'anchor',url:'https://subs.example/anchor.srt',lang:'ar',releaseName:extras.filename},
  {id:'copy',url:'https://subs.example/copy.srt',lang:'ar',releaseName:extras.filename},
  {id:'shifted',url:'https://subs.example/shifted.srt',lang:'ar',releaseName:'Zwei.Staatsanwalte.2025.1080p.WEBRip.x264-OTHER'},
 ],extras,{...config,resultLocale},{timingStatus:'timeout'});
 expect(result.subtitles.length).toBeGreaterThan(0);expect(result.stats.timingReady).toBe(0);
 for(const row of result.subtitles){
  // Unconfirmed rows keep the 🟡 unconfirmed label, followed by their uncoloured name match (2026-12-11).
  expect(row.label).toMatch(resultLocale==='ar'?/🟡 .*الاسم/:/🟡 unconfirmed.*name \d+%/);
  expect(row.label).not.toMatch(/🟢 (?:in sync|sync fixed|drift fixed|timing match)/);
  const shift=parseShiftPath(new URL(row.url).pathname);
  if(shift){expect(shift.offset).toBe(0);expect(shift.rate).toBe(1);}
 }
});

it.each(['release','identity',undefined] as const)('rejects stale confidence and corrected labels with %s provenance',timingSource=>{
 const verification:Verification={ok:true,status:200,timingAnchored:true,timingSource,offset:4,rate:1,agreement:1,runnerUp:0,differentCut:false,groupConsistent:true,maxMovement:4};
 const candidate:Candidate={raw:{id:'one',url:'https://subs.example/a.srt',lang:'ar'},releaseText:'Example',parsed:{parser:'none',confidence:0,sdh:false,dub:false},score:0,reasons:['timing corrected'],verification};
 expect(timingReady(verification,true)).toBe(false);expect(partialTiming(verification)).toBe(false);expect(timingPercent(verification)).toBe('?%');
 for(const locale of ['en','ar'] as const){
  expect(formatResultLabel(candidate,0,1,locale,'{sync}')).toContain('🟡');
  expect(buildRowLabel(candidate,0,1,locale)).not.toMatch(/🟢 (?:in sync|sync fixed|drift fixed|timing match)/);
 }
});

it('does not apply an external release-only correction, but still accepts an exact-hash reference',async()=>{
 mockNetwork(async()=>new Response(srt(4)));
 for(const source of ['release','hash'] as const){
  const result=await runPipeline([{id:'ar',url:'https://subs.example/ar.srt',lang:'ar'}],extras,config,{externalTimingReference:{source,timeline:times,cues:times.map(start=>({start,end:start+1}))}});
  expect(result.stats.timingReady).toBe(source==='hash'?1:0);
  const shift=parseShiftPath(new URL(result.subtitles[0]!.url).pathname);
  expect(shift?.offset??0).toBe(source==='hash'?-4:0);
 }
});
