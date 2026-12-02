import {afterEach,expect,it,vi} from 'vitest';
import fixture from './fixtures/sympathizer-timing.json';
import {withVideoTiming} from '../src/verify/video-timing.js';
import {inspectContent} from '../src/verify/fetch.js';
import {timingReady,partialTiming} from '../src/label/timing.js';
import {timingDescription,formatResultLabel} from '../src/label/label.js';
import {VideoTimingService,type VideoTimingReference} from '../src/video-sync/service.js';
import {SelectionRecheck} from '../src/selection-recheck.js';
import {ExternalTimingService,withExternalTiming} from '../src/external-timing.js';
import {runPipeline} from '../src/pipeline.js';
import {loadConfig} from '../src/config.js';
import type {Candidate} from '../src/types.js';

const tracks=fixture.tracks.map(t=>({timeline:t.cues.map(c=>c.start),cues:t.cues}));
const english=tracks[fixture.tracks.findIndex(t=>t.name==='Eng')]!;
const russian=tracks[fixture.tracks.findIndex(t=>t.name==='Rus')]!;
const reference:VideoTimingReference={...english,alternatives:tracks.filter(t=>t!==english),source:'embedded',method:'mkv-index',bytesRead:470130};
const single:VideoTimingReference={...reference,alternatives:undefined};
const config={...loadConfig({PUBLIC_MODE:'true',AUTO_SHIFT:'true',PUBLIC_URL:'https://subs.example'}),resultLocale:'en' as const};
const stamp=(t:number)=>{const ms=Math.round(t*1000);return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');};
const body=fixture.candidate.map((c,i)=>`${i+1}\n${stamp(c.start)} --> ${stamp(c.end)}\nحوار ${i}`).join('\n\n');
const inspected=inspectContent(Buffer.from(body));
const check=(ref=reference)=>withVideoTiming(inspected.verification,inspected.timeline,inspected.cues,ref);
const candidate=(verification=check(single)):Candidate=>({raw:{id:'one',lang:'ar',url:''},parsed:{parser:'none',confidence:0,sdh:false,dub:false},releaseText:'Episode',score:0,reasons:[],verification});
afterEach(()=>vi.restoreAllMocks());

it('confirms the real Sympathizer subtitle against the better embedded track with unchanged safety thresholds',()=>{
 const weak=check(single),best=check();
 expect(timingReady(weak,true)).toBe(false);expect(partialTiming(weak)).toBe(true);
 expect(timingReady(best,true)).toBe(true);expect(best.agreement).toBeGreaterThan(.88);
 expect(best.groupConsistent).toBe(true);expect(Math.abs(best.offset!)).toBeLessThan(.1);
 expect(best).toEqual(check({...reference,...russian,alternatives:tracks.filter(t=>t!==russian)}));
});

it('uses the better embedded track in the normal addon pipeline',async()=>{
 const url='https://subs.example/candidate.srt';
 const result=await runPipeline([{id:'one',url,lang:'ar',source:'SubSource'}],{}, {...config,resultFormat:'{sync}'}, {timingReference:reference,localSubtitles:new Map([[url,body]])});
 expect(result.subtitles).toHaveLength(1);expect(result.subtitles[0]!.label).toBe('✍🏻 🟢 in sync');
});

it('preserves separate partial and unknown labels in both languages',()=>{
 const partial=candidate();
 expect(timingDescription(partial)).toBe('partial match');
 expect(formatResultLabel(partial,0,1,'ar','{sync}')).toBe('✍🏻 🟡 تطابق جزئي');
 expect(formatResultLabel(partial,0,1,'en','{sync}')).not.toContain('unconfirmed');
 expect(timingDescription(candidate({ok:true,status:200}))).toBe('timing unconfirmed');
 const medium={...check(single),agreement:.62,runnerUp:.25};
 expect(timingDescription(candidate(medium))).toBe('partial match');
 expect(timingReady(medium,true)).toBe(false);
 expect(partialTiming({...medium,runnerUp:.6})).toBe(false);
});

it('returns confirmed, partial and unconfirmed distinctly when the subtitle is selected',async()=>{
 for(const [ref,status] of [[reference,'confirmed'],[single,'partial'],[null,'unconfirmed']] as const){
  const timing=new VideoTimingService();
  vi.spyOn(timing,'cached').mockReturnValue(ref?{reference:ref,extras:{},status:'ready'}:null);
  vi.spyOn(timing,'prepare').mockResolvedValue({reference:ref,extras:{},status:ref?'ready':'unavailable'});
  const selections=new SelectionRecheck(timing,()=>config);
  const path=selections.ticket({owner:'a'.repeat(32),mediaId:'tt14404618:1:1',type:'series',extras:{},original:body,fallback:{offset:0,rate:1},filename:'Episode.srt',language:'ar'})!;
  const result=await selections.download(path.split('/').at(-1)!.replace('.srt',''));
  expect(result?.timingStatus).toBe(status);expect(result?.offset).toBe(0);expect(result?.rate).toBe(1);
  expect(inspectContent(Buffer.from(result!.body)).timeline).toEqual(inspected.timeline);
 }
});

it('uses exact-hash evidence but keeps release-only evidence from upgrading partial embedded timing',async()=>{
 const extras={videoHash:'0123456789abcdef',filename:'Example.2025.1080p.WEB-DL-GROUP.mkv'};
 for(const hash of [true,false]){
  const service=new ExternalTimingService();
  const external=await service.prepare('owner',config,extras,'movie','tt1',single,async()=>[{id:'en',lang:'en',url:'https://subs.example/english.srt',moviehash:hash,origin:'first-party' as const,releaseName:hash?'Unknown':'Example.2025.1080p.WEB-DL-GROUP'}],async()=>inspected);
  expect(external?.source).toBe(hash?'hash':'release');
  expect(service.peek('owner',extras,'movie','tt1',single)).toEqual(external);
  const result=withExternalTiming(check(single),inspected.timeline,inspected.cues,single,external);
  expect(timingReady(result,true)).toBe(hash);expect(result.timingSource).toBe(hash?'hash':'embedded');
 }
});

it('cannot turn an arbitrary external subtitle into a trusted release fallback',async()=>{
 const service=new ExternalTimingService();
 expect(await service.prepare('owner',config,{videoHash:'0123456789abcdef',filename:'Example.2025.1080p.WEB-DL-GROUP.mkv'},'movie','tt1',single,
  async()=>[{id:'en',lang:'en',url:'https://subs.example/english.srt',releaseName:'Unrelated.2025.720p.WEB-DL-OTHER'}],async()=>inspected)).toBeNull();
});

it('validates the external English bridge against an alternative embedded track',async()=>{
 const service=new ExternalTimingService();
 const result=await service.prepare('owner',config,{videoHash:'0123456789abcdef'},'movie','tt1',reference,
  async()=>[{id:'en',lang:'en',url:'https://subs.example/english.srt'}],async()=>inspected);
 expect(result?.source).toBe('embedded');
});

it('does not auto-correct when equally valid embedded tracks demand contradictory offsets',()=>{
 const shifted={timeline:inspected.timeline.map(t=>t+4),cues:inspected.cues!.map(c=>({start:c.start+4,end:c.end+4}))};
 const v=check({...reference,timeline:inspected.timeline,cues:inspected.cues,alternatives:[shifted]});
 expect(timingReady(v,true)).toBe(false);expect(partialTiming(v)).toBe(false);
});
