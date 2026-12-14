import {mockNetwork} from './mock-network.js';
import {afterEach,describe,it,expect,vi} from 'vitest';
import {prefetchVerification,runPipeline} from '../src/pipeline.js';
import {loadConfig} from '../src/config.js';
import {parseShiftPath} from '../src/shift/route.js';
import {applyShift} from '../src/shift/rewrite.js';
import {parseTimeline,align} from '../src/verify/cues.js';
const times:number[]=[];let time=10,seed=314159;
for(let i=0;i<90;i++){seed=(seed*16807)%2147483647;time+=2+(seed%500)/100;times.push(time);}
const clock=(seconds:number)=>{const ms=Math.round(seconds*1000);return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');};
const srt=(onsets:number[])=>onsets.map((t,i)=>`${i+1}\n${clock(t)} --> ${clock(t+1)}\nمرحبا بكم في القصة\nWelcome to the story`).join('\n\n')+'\n';
const reference={timeline:times,source:'embedded' as const,method:'mkv-index' as const,bytesRead:300000};
const config=()=>loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example',AUTO_SHIFT:'true',LANG_PREF:'ar',FIX_OVERLAPS:'false',REMOVE_HI:'false'});
afterEach(()=>vi.unstubAllGlobals());
describe('video reference to corrected Arabic playback',()=>{
 it('keeps embedded video timing above a contradictory release-matching subtitle cluster',async()=>{
  mockNetwork(async(url:unknown)=>new Response(srt(String(url).includes('wrong')?times.map(t=>t+69):times)));
  const result=await runPipeline([
    {id:'actual',lang:'ara',url:'https://cdn.example/actual.srt',releaseName:'Movie.2025.1080p.WEB-DL.x265-OTHER'},
    {id:'wrong1',lang:'ara',url:'https://cdn.example/wrong1.srt',releaseName:'Movie.2025.1080p.BluRay.x264-TARGET'},
    {id:'wrong2',lang:'ara',url:'https://cdn.example/wrong2.srt',releaseName:'Movie.2025.1080p.BluRay.x264-TARGET'},
  ],{filename:'Movie.2025.1080p.BluRay.x264-TARGET.mkv'}, {...config(),resultLocale:'en',resultFormat:'{filename} · {sync} · {percent}'},{timingReference:reference});
  const actual=result.subtitles.find(s=>s.label?.includes('OTHER'));expect(actual).toBeDefined();expect(actual!.label).toContain('in sync');
  for(const row of result.subtitles.filter(s=>s.label?.includes('TARGET')))expect(row.label).not.toContain('sync fixed');
 });
 it.each(['en','ar'] as const)('shows a corrected Arabic subtitle in an ID-only picker with %s descriptions',async resultLocale=>{
  const content=srt(times.map(t=>t-2.5));mockNetwork(async()=>new Response(content));
  const result=await runPipeline([{id:'arabic',lang:'ara',url:'https://cdn.example/arabic.srt'}],{},{...config(),resultLocale},{timingReference:reference});
  expect(result.subtitles).toHaveLength(1);const shift=parseShiftPath(new URL(result.subtitles[0]!.url).pathname);
  expect(shift).not.toBeNull();expect(shift?.offset).toBe(2.5);expect(shift?.rate).toBe(1);
  const corrected=applyShift(content,shift!);const actual=parseTimeline(corrected);expect(actual).toHaveLength(times.length);actual.forEach((t,i)=>expect(t).toBeCloseTo(times[i]!,3));
  expect(result.subtitles[0]?.lang).toBe('ara');
  expect(result.subtitles[0]?.id).toBe(result.subtitles[0]?.label);
  expect(result.subtitles[0]?.id).toContain(resultLocale==='ar'?'تمت المزامنة':'sync fixed');
  expect(result.subtitles[0]?.id).toContain(resultLocale==='ar'?'التوقيت من الفيديو':'video timing reference');
 });
 it.each(['en','ar'] as const)('distinguishes an original timing match from a correction with %s descriptions',async resultLocale=>{
  mockNetwork(async()=>new Response(srt(times)));
  const result=await runPipeline([{id:'original',lang:'ara',url:'https://cdn.example/original.srt',moviehash:'abcdef',origin:'first-party' as const}],{videoHash:'abcdef'},{...config(),resultLocale},{timingReference:reference});
  const row=result.subtitles[0]!;
  expect(row.lang).toBe('ara');expect(row.id).toBe(row.label);
  expect(row.id).not.toContain(resultLocale==='ar'?'تطابق تام':'exact match');
  expect(row.id).toContain(resultLocale==='ar'?'توقيت مؤكد':'in sync');
  expect(row.id).not.toContain(resultLocale==='ar'?'تمت المزامنة':'sync fixed');
  expect(parseShiftPath(new URL(row.url).pathname)).toMatchObject({url:'https://cdn.example/original.srt',offset:0,rate:1});
 });
 it('takes back a provider hash bonus when the video reference contradicts it',async()=>{
  // Unrelated timing for both: neither is ready, so only the hash claim and the name differ.
  const noise=(salt:number)=>{let r=salt;return Array.from({length:90},(_,i)=>{r=(r*48271)%2147483647;return 20+i*13+(r%900)/100;});};
  mockNetwork(async(url:unknown)=>new Response(srt(noise(String(url).includes('claimed')?7:11))));
  const result=await runPipeline([
   {id:'claimed',lang:'ara',url:'https://cdn.example/claimed.srt',releaseName:'Movie.2025',moviehash:true,origin:'builtin' as const},
   {id:'named',lang:'ara',url:'https://cdn.example/named.srt',releaseName:'Movie.2025.x264-TARGET',origin:'builtin' as const},
  ],{filename:'Movie.2025.1080p.BluRay.x264-TARGET.mkv',videoHash:'abcdef0123456789'},{...config(),relabel:false},{timingReference:reference});
  expect(result.subtitles.map(s=>s.id)).toEqual(['named','claimed']);
 });
 it('keeps a subtitle from a different cut unshifted when different scenes demand conflicting offsets',async()=>{
  mockNetwork(async()=>new Response(srt(times.map((t,i)=>t+(i<45?3:-7)))));
  const result=await runPipeline([{id:'different-cut',lang:'ara',url:'https://cdn.example/different.srt'}],{},config(),{timingReference:reference});
  expect(parseShiftPath(new URL(result.subtitles[0]!.url).pathname)).toMatchObject({url:'https://cdn.example/different.srt',offset:0,rate:1});
 });
});

it('handles onset jitter between Arabic and a verified embedded reference with one-to-one matches',()=>{
 const candidate=times.map((t,i)=>t-2.5+((i%5)-2)*.22);
 const result=align(candidate,times,{matchTolerance:.5,rates:[1]});
 expect(result.offset).toBe(2.5);expect(result.agreement).toBe(1);expect(result.runnerUp!/result.agreement).toBeLessThan(.5);
});

it('repairs the dense SubtitleCat release using real embedded intervals and reports its timing agreement',async()=>{
 const {readFile}=await import('node:fs/promises');
 const fixture=JSON.parse(await readFile(new URL('./fixtures/crow-girl-s01e01-timing.json',import.meta.url),'utf8')) as {target:{start:number;end:number}[];reference:{start:number;end:number}[]};
 const content=fixture.target.map((c,i)=>`${i+1}\n${clock(c.start)} --> ${clock(c.end)}\nحوار تجريبي ${i}`).join('\n\n');
 mockNetwork(async()=>new Response(content));
 const result=await runPipeline([{id:'subtitle-cat',lang:'ara',url:'https://cdn.example/dense.srt',source:'SubtitleCat'}],{}, {...config(),resultLocale:'en',resultFormat:'{source} · {sync} · {percent}'},{timingReference:{...reference,timeline:fixture.reference.map(c=>c.start),cues:fixture.reference}});
 expect(result.subtitles).toHaveLength(1);
 expect(result.subtitles[0]!.label).toContain('🟢 sync fixed');expect(result.subtitles[0]!.label).not.toContain('100%');
 expect(parseShiftPath(new URL(result.subtitles[0]!.url).pathname)?.offset).toBeCloseTo(-5.44,1);
});


describe('first ready result with selection-time alternatives',()=>{
 // Download-limited rows (OpenSubtitles API, SubDL): with the timing ready, only the first is downloaded.
 const candidates=()=>Array.from({length:6},(_,i)=>({id:String(i),lang:'ar',url:`https://cdn.example/${i}.srt`,downloadLimited:true}));
 const freeCandidates=()=>candidates().map(({downloadLimited:_,...row})=>row);
 it('with the timing ready, also checks a runner-up whose download is free, so a reopened video keeps both confirmed rows',async()=>{
  const network=vi.fn(async(url:unknown)=>new Response(srt(String(url).includes('/1.srt')?times.map(t=>t+.01):times)));mockNetwork(network);
  const result=await runPipeline(freeCandidates(),{filename:'Movie.mkv'}, {...config(),resultLocale:'en',resultFormat:'{sync}'},{timingReference:reference,deferTiming:true,onSelection:file=>file.sourceUrl?'https://subs.example/select/deferred.srt':undefined});
  expect(network).toHaveBeenCalledTimes(2);expect(result.stats.inspected).toBe(2);
  expect(result.subtitles.filter(row=>row.label?.includes('in sync'))).toHaveLength(2);
 });
 it('does not download a download-limited runner-up once the timing is ready',async()=>{
  const network=vi.fn(async()=>new Response(srt(times)));mockNetwork(network);
  const rows=[...freeCandidates().slice(0,1),...candidates().slice(1)];
  const result=await runPipeline(rows,{filename:'Movie.mkv'}, {...config(),resultLocale:'en',resultFormat:'{sync}'},{timingReference:reference,deferTiming:true,onSelection:file=>file.sourceUrl?'https://subs.example/select/deferred.srt':undefined});
  expect(network).toHaveBeenCalledTimes(1);expect(result.stats.inspected).toBe(1);
 });
 it('downloads only the first ready subtitle and keeps every unchecked alternative selectable',async()=>{
  const network=vi.fn(async()=>new Response(srt(times)));mockNetwork(network);
  const selected:unknown[]=[];
  const result=await runPipeline(candidates(),{filename:'Movie.mkv'}, {...config(),resultLocale:'en',resultFormat:'{sync}'},{timingReference:reference,deferTiming:true,onSelection:file=>{selected.push(file);return `https://subs.example/select/${selected.length}.srt`;}});
  expect(network).toHaveBeenCalledTimes(1);expect(result.stats.inspected).toBe(1);expect(result.subtitles).toHaveLength(6);
  expect(result.subtitles[0]!.label).toContain('in sync');
  expect(result.subtitles.slice(1).every(row=>row.label?.includes('checks when selected'))).toBe(true);
  expect(selected.filter((file:any)=>file.sourceUrl)).toHaveLength(5);
  expect(selected.filter((file:any)=>file.sourceUrl).every((file:any)=>file.original===''&&file.alternatives.length===1)).toBe(true);
 });
 it('stops after the first safely correctable candidate, leaving others untouched until selection',async()=>{
  const network=vi.fn(async()=>new Response(srt(times.map(t=>t+5))));mockNetwork(network);
  const result=await runPipeline(candidates(),{filename:'Movie.mkv'}, {...config(),resultLocale:'en',resultFormat:'{sync}'},{timingReference:reference,deferTiming:true,onSelection:file=>file.sourceUrl?'https://subs.example/select/deferred.srt':undefined});
  expect(network).toHaveBeenCalledTimes(1);expect(result.subtitles[0]!.label).toContain('sync fixed');
  expect(parseShiftPath(new URL(result.subtitles[0]!.url).pathname)?.offset).toBe(-5);
  expect(result.subtitles.slice(1).every(row=>row.url.includes('/select/'))).toBe(true);
 });
 it('finds a ready result for each language rather than stopping all languages after the first',async()=>{
  const network=vi.fn(async()=>new Response(srt(times)));mockNetwork(network);
  const rows=[...candidates().slice(0,3),...candidates().slice(3).map(row=>({...row,lang:'en'}))];
  const result=await runPipeline(rows,{filename:'Movie.mkv'}, {...config(),langPref:['ar','en'],dropOtherLangs:false},{timingReference:reference,deferTiming:true,onSelection:file=>file.sourceUrl?'https://subs.example/select/deferred.srt':undefined});
  expect(network).toHaveBeenCalledTimes(2);expect(result.stats.inspected).toBe(2);expect(result.subtitles).toHaveLength(6);
 });
 it('does not treat filename similarity or unanchored subtitle consensus as confirmed sync',async()=>{
  const network=vi.fn(async()=>new Response(srt(times)));mockNetwork(network);
  const result=await runPipeline(candidates(),{filename:'Movie.mkv'}, {...config(),resultLocale:'en',resultFormat:'{sync}'},{deferTiming:true,onSelection:()=>undefined});
  expect(network).toHaveBeenCalledTimes(6);expect(result.subtitles.every(row=>!row.label?.includes('in sync')&&!row.label?.includes('sync fixed'))).toBe(true);
 });
 it('does not defer candidates when a selection handler is unavailable',async()=>{
  const network=vi.fn(async()=>new Response(srt(times)));mockNetwork(network);
  await runPipeline(candidates(),{filename:'Movie.mkv'},config(),{timingReference:reference,deferTiming:true});
  expect(network.mock.calls.length).toBeGreaterThan(1);
 });
});

describe('video reference arriving during a provider download',()=>{
 it.each([0,5])('uses late exact-video timing before labelling a selected row (offset %s)',async(offset)=>{
  let ready=false;
  const network=vi.fn(async()=>{await Promise.resolve();ready=true;return new Response(srt(times.map(t=>t+offset)));});
  mockNetwork(network);
  const refreshTimingReference=vi.fn(()=>ready?reference:undefined);
  const result=await runPipeline([
   {id:'first',lang:'ar',url:'https://cdn.example/first.srt'},
   {id:'second',lang:'ar',url:'https://cdn.example/second.srt'},
  ],{filename:'Movie.mkv'}, {...config(),playbackDeadlineAt:Date.now()+8000,resultLocale:'en',resultFormat:'{sync}'},{
   deferTiming:true,refreshTimingReference,
   onSelection:file=>file.sourceUrl?'https://subs.example/select/deferred.srt':undefined,
  });
  expect(refreshTimingReference).toHaveBeenCalled();
  // No reference at the start: the top two are downloaded together, then both are aligned.
  expect(network).toHaveBeenCalledTimes(2);expect(result.stats.inspected).toBe(2);
  expect(result.subtitles[0]!.label).toContain(offset?'sync fixed':'in sync');
  expect(result.readyUrls).toContain(result.subtitles[0]!.url);
 });
 it('keeps timing unconfirmed when background discovery is still unavailable',async()=>{
  mockNetwork(async()=>new Response(srt(times)));
  const result=await runPipeline([{id:'first',lang:'ar',url:'https://cdn.example/first.srt'}],{filename:'Movie.mkv'},
   {...config(),playbackDeadlineAt:Date.now()+8000,resultLocale:'en',resultFormat:'{sync}'},
   {deferTiming:true,refreshTimingReference:()=>undefined,onSelection:()=> 'https://subs.example/select/pending.srt'});
  expect(result.subtitles[0]!.label).toContain('unconfirmed');
  expect(result.stats.timingReady).toBe(0);
 });
});

it('confirms the real Dark Matter timing, reuses complete measurements, and isolates metadata',async()=>{
 const {readFile}=await import('node:fs/promises');
 const {withVideoTiming}=await import('../src/verify/video-timing.js');
 const {timingReady}=await import('../src/label/timing.js');
 const fixture=JSON.parse(await readFile(new URL('./fixtures/dark-matter-timing.json',import.meta.url),'utf8'));
 const start=performance.now();
 const first=withVideoTiming({ok:true,status:200,contentHash:'first-provider',bytes:123},fixture.subtitle.timeline,fixture.subtitle.cues,fixture.reference);
 const coldMs=performance.now()-start;
 expect(timingReady(first,true)).toBe(true);
 expect(first.offset).toBeCloseTo(0,2);
 expect(first.rate).toBeCloseTo(1,5);
 const warmStart=performance.now();
 const warm=withVideoTiming({ok:true,status:206,contentHash:'second-provider',bytes:456},fixture.subtitle.timeline,fixture.subtitle.cues,fixture.reference);
 const warmMs=performance.now()-warmStart;
 expect(warm).toMatchObject({status:206,contentHash:'second-provider',bytes:456,offset:first.offset,agreement:first.agreement,groupConsistent:first.groupConsistent});
 console.log(JSON.stringify({fixture:'Dark Matter 40-track verification',coldMs:Math.round(coldMs),warmMs:Math.round(warmMs)}));
 const contradictory={...fixture.reference,alternatives:[{timeline:fixture.subtitle.timeline.map((t:number)=>t+5),cues:fixture.subtitle.cues.map((c:{start:number;end:number})=>({start:c.start+5,end:c.end+5}))},...fixture.reference.alternatives]};
 const conflict=withVideoTiming({ok:true,status:200},fixture.subtitle.timeline,fixture.subtitle.cues,contradictory);
 expect(timingReady(conflict,true)).toBe(false);
 expect(conflict.groupConsistent).toBe(false);
});

it('confirms timing that arrives just after inspection without downloading the subtitle twice',async()=>{
 const network=vi.fn(async()=>new Response(srt(times)));mockNetwork(network);
 let ready=false;
 const waiting=vi.fn(async()=>{await new Promise(resolve=>setTimeout(resolve,25));ready=true;return reference;});
 const result=await runPipeline([{id:'first',lang:'ar',url:'https://cdn.example/first.srt'}],{filename:'Movie.mkv'},
  {...config(),playbackDeadlineAt:Date.now()+8000,resultLocale:'en',resultFormat:'{sync}'},
  {deferTiming:true,refreshTimingReference:()=>ready?reference:undefined,waitForTimingReference:waiting,onSelection:()=>undefined});
 expect(waiting).toHaveBeenCalledTimes(1);expect(network).toHaveBeenCalledTimes(1);
 expect(result.subtitles[0]!.label).toContain('in sync');expect(result.stats.timingReady).toBe(1);
});

it('bounds the late-reference grace period and still returns a usable unconfirmed subtitle',async()=>{
 mockNetwork(async()=>new Response(srt(times)));
 const waiting=vi.fn(()=>new Promise<undefined>(()=>{}));
 const started=Date.now();
 const result=await runPipeline([{id:'first',lang:'ar',url:'https://cdn.example/first.srt'}],{filename:'Movie.mkv'},
  {...config(),playbackDeadlineAt:Date.now()+8000,resultLocale:'en',resultFormat:'{sync}'},
  {deferTiming:true,waitForTimingReference:waiting,onSelection:()=> 'https://subs.example/select/pending.srt'});
 expect(waiting).toHaveBeenCalledTimes(1);
 expect(Date.now()-started).toBeLessThan(3600);
 expect(result.subtitles[0]!.label).toContain('unconfirmed');expect(result.stats.timingReady).toBe(0);
});

it('does not spend the grace period after the verification deadline',async()=>{
 mockNetwork(async()=>new Response(srt(times)));
 const waiting=vi.fn(async()=>reference);
 const result=await runPipeline([{id:'first',lang:'ar',url:'https://cdn.example/first.srt'}],{filename:'Movie.mkv'},
  {...config(),playbackDeadlineAt:Date.now()+1400,resultLocale:'en',resultFormat:'{sync}'},
  {deferTiming:true,waitForTimingReference:waiting,onSelection:()=> 'https://subs.example/select/pending.srt'});
 expect(waiting).not.toHaveBeenCalled();expect(result.stats.timingReady).toBe(0);
});

it('waits past the download deadline for a still-running reference but ends 500 ms before the work deadline',async()=>{
 const network=vi.fn(async()=>new Response(srt(times)));mockNetwork(network);
 let ready=false;
 // Reference read finishes 1.6 s after the first download: later than the old 1 s grace.
 const waiting=vi.fn(async(deadline:number)=>{await new Promise(r=>setTimeout(r,Math.min(1600,deadline-Date.now())));ready=Date.now()<deadline;return ready?reference:undefined;});
 const started=Date.now();
 const result=await runPipeline([{id:'first',lang:'ar',url:'https://cdn.example/first.srt'},{id:'second',lang:'ar',url:'https://cdn.example/second.srt'}],{filename:'Movie.mkv'},
  {...config(),playbackDeadlineAt:started+2600,resultLocale:'en',resultFormat:'{sync}'},
  {deferTiming:true,refreshTimingReference:()=>ready?reference:undefined,waitForTimingReference:waiting,onSelection:()=>undefined});
 const graceDeadline=waiting.mock.calls[0]![0];
 expect(graceDeadline).toBeLessThanOrEqual(started+2600-500);
 expect(result.stats.timingReady).toBe(1);expect(result.subtitles[0]!.label).toContain('in sync');
 // Both top files were downloaded before the grace wait; the download deadline then stopped further downloads.
 expect(network).toHaveBeenCalledTimes(2);expect(Date.now()-started).toBeLessThan(2600);
});

describe('late reference with the top two checked',()=>{
 it('confirms a correct runner-up when the hash-claimed first file has the wrong timing',async()=>{
  // Rick and Morty S05E01: the OpenSubtitles hash claim was another cut; SubDL was right.
  const wrong=times.map((t,i)=>t+(i<45?3:-7));
  mockNetwork(async(url:unknown)=>new Response(srt(String(url).includes('opensubtitles')?wrong:times)));
  // The reference lands 1.6 s in: after the download deadline (2.6 s - 1.5 s), inside the grace wait.
  let ready=false;
  const waiting=vi.fn(async(deadline:number)=>{await new Promise(r=>setTimeout(r,Math.min(1600,deadline-Date.now())));ready=Date.now()<deadline;return ready?reference:undefined;});
  const result=await runPipeline([
   {id:'os',lang:'ar',url:'https://cdn.example/opensubtitles.srt',upstream:'opensubtitles-api',moviehash:true,origin:'builtin' as const},
   {id:'subdl',lang:'ar',url:'https://cdn.example/subdl.srt',upstream:'subdl',origin:'builtin' as const},
  ],{filename:'Movie.mkv',videoHash:'0123456789abcdef'},{...config(),playbackDeadlineAt:Date.now()+2600,relabel:false},
  {deferTiming:true,refreshTimingReference:()=>ready?reference:undefined,waitForTimingReference:waiting,onSelection:()=>undefined});
  expect(result.stats.inspected).toBe(2);
  expect(result.subtitles[0]!.id).toBe('subdl');expect(result.readyUrls).toContain(result.subtitles[0]!.url);
 });
 it('reuses downloads started before the pipeline instead of fetching again',async()=>{
  const network=vi.fn(async()=>new Response(srt(times)));mockNetwork(network);
  const subs=[{id:'a',lang:'ar',url:'https://cdn.example/a.srt'},{id:'b',lang:'ar',url:'https://cdn.example/b.srt'},{id:'c',lang:'ar',url:'https://cdn.example/c.srt'}];
  const c={...config(),playbackDeadlineAt:Date.now()+8000};
  const prefetched=await prefetchVerification(subs,{filename:'Movie.mkv'},c);
  expect([...prefetched.keys()]).toHaveLength(2);await Promise.all(prefetched.values());
  expect(network).toHaveBeenCalledTimes(2);
  const result=await runPipeline(subs,{filename:'Movie.mkv'},c,{deferTiming:true,timingReference:reference,prefetched,onSelection:()=>undefined});
  expect(network).toHaveBeenCalledTimes(2);expect(result.stats.timingReady).toBeGreaterThan(0);
 });
});
