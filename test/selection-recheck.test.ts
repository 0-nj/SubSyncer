import * as outbound from '../src/public-fetch.js';
import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,readdirSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {SelectionRecheck,type SelectionInput} from '../src/selection-recheck.js';
import {VideoTimingService} from '../src/video-sync/service.js';
import {loadConfig} from '../src/config.js';
import {parseTimeline} from '../src/verify/cues.js';

let time=10,seed=314159;const timeline=Array.from({length:90},()=>{seed=seed*16807%2147483647;time+=2+seed%500/100;return time;});
const stamp=(t:number)=>{const ms=Math.round(t*1000);return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');};
const srt=(offset=0)=>timeline.map((t,i)=>`${i+1}\n${stamp(t+offset)} --> ${stamp(t+offset+1)}\nحوار عربي ${i}`).join('\n\n');
const config={...loadConfig({PUBLIC_MODE:'true'}),torboxApiKey:'private-key'};
const owner='a'.repeat(32),input:SelectionInput={owner,mediaId:'tt1:1:1',type:'series',extras:{filename:'Private.Video.mkv',videoHash:'0123456789abcdef'},original:srt(5),fallback:{offset:0,rate:1,flags:'a'},filename:'Show.S01E01.srt',language:'ar'};
const id=(path:string)=>path.split('/')[2]!.replace('.srt','');
const reference={timeline,source:'embedded' as const,method:'mkv-index' as const,bytesRead:100};
afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers();});
function fixture(){const timing=new VideoTimingService();let ready=false;vi.spyOn(timing,'cached').mockImplementation(()=>ready?{extras:input.extras,reference,status:'ready'}:null);vi.spyOn(timing,'prepare').mockImplementation(async()=>({extras:input.extras,reference:ready?reference:null,status:ready?'ready':'timeout'}));const store=new SelectionRecheck(timing,()=>config);return{store,timing,ready:()=>{ready=true;}};}
it('rechecks downloaded bytes once the exact video becomes ready, without a provider download',async()=>{
 const f=fixture(),path=f.store.ticket(input)!,network=vi.spyOn(outbound,'remoteFetch');
 const pending=await f.store.download(id(path));expect(pending?.timingStatus).toBe('timeout');expect(parseTimeline(pending!.body)[0]).toBeCloseTo(timeline[0]!+5);
 f.ready();const result=await f.store.download(id(path));expect(result?.timingStatus).toBe('corrected');expect(result?.offset).toBeCloseTo(-5);expect(parseTimeline(result!.body)[0]).toBeCloseTo(timeline[0]!);
 expect(network).not.toHaveBeenCalled();expect(f.store.ticket(input)).toBe(path);
});
it('preserves usable unconfirmed subtitles when video analysis does not finish',async()=>{
 vi.useFakeTimers();const f=fixture();vi.mocked(f.timing.prepare).mockImplementation(()=>new Promise(()=>{}));
 const task=f.store.download(id(f.store.ticket(input)!));await vi.advanceTimersByTimeAsync(8000);
 expect(await task).toMatchObject({timingStatus:'timeout',offset:0,rate:1});expect((await task)?.body).toContain('حوار عربي');
});
it('keeps incompatible cuts unshifted rather than applying an unreliable correction',async()=>{
 const f=fixture();f.ready();const original=timeline.map((t,i)=>`${i+1}\n${stamp(t+(i<45?3:-7))} --> ${stamp(t+(i<45?3:-7)+1)}\nحوار عربي ${i}`).join('\n\n');
 const result=await f.store.download(id(f.store.ticket({...input,original})!));expect(result?.timingStatus).toBe('mismatch');expect(result?.offset).toBe(0);expect(result?.rate).toBe(1);
});
const incompatible=()=>timeline.map((t,i)=>`${i+1}\n${stamp(t+(i<45?3:-7))} --> ${stamp(t+(i<45?3:-7)+1)}\nحوار مختلف ${i}`).join('\n\n');
it('replaces a mismatched selection with a verified same-language alternative without downloading again',async()=>{
 const f=fixture();f.ready();const network=vi.spyOn(outbound,'remoteFetch');
 const path=f.store.ticket({...input,original:incompatible(),alternatives:[{original:srt(5),filename:'Better.Cut.srt',language:'ara'}]})!;
 const result=await f.store.download(id(path));
 expect(result).toMatchObject({timingStatus:'corrected',fallbackUsed:true,attempts:2,filename:'Better.Cut.srt'});
 expect(result?.offset).toBeCloseTo(-5);expect(parseTimeline(result!.body)[0]).toBeCloseTo(timeline[0]!);expect(network).not.toHaveBeenCalled();
});
it('bounds recovery to three unique alternatives and retains the selected file when none passes',async()=>{
 const f=fixture();f.ready();const original=incompatible(),alternatives=Array.from({length:4},(_,i)=>({original:i===3?srt(5):original+'\n\n'+String(i),filename:`Other${i}.srt`,language:'ar'}));
 const path=f.store.ticket({...input,original,alternatives:[{original:srt(5),filename:'English.srt',language:'en'},{original,filename:'Duplicate.srt',language:'ar'},...alternatives]})!;
 expect(f.store.get(id(path))?.alternatives).toHaveLength(3);
 const result=await f.store.download(id(path));expect(result).toMatchObject({timingStatus:'mismatch',fallbackUsed:false,attempts:4,offset:0,rate:1});
 expect(result?.body).toContain('حوار مختلف');
});
it('does not switch a valid selection or one with no timing reference',async()=>{
 const f=fixture(),path=f.store.ticket({...input,alternatives:[{original:srt(),filename:'Other.srt',language:'ar'}]})!;
 expect(await f.store.download(id(path))).toMatchObject({timingStatus:'timeout'});
 expect((await f.store.download(id(path)))?.fallbackUsed).not.toBe(true);
 f.ready();expect(await f.store.download(id(path))).toMatchObject({timingStatus:'corrected',fallbackUsed:false,attempts:1});
});
it('keeps the bounded alternative queue encrypted and usable after restart',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'selection-alternatives-'));try{
  const f=fixture();f.ready();const one=new SelectionRecheck(f.timing,()=>config,dir);
  const path=one.ticket({...input,original:incompatible(),alternatives:[{original:srt(5),filename:'Private.Alternative.srt',language:'ara'}]})!;
  const bytes=readdirSync(dir).filter(f=>f.endsWith('.bin')).map(f=>readFileSync(join(dir,f)).toString()).join('');
  expect(bytes).not.toContain('Private.Alternative');expect(bytes).not.toContain('حوار عربي');
  const result=await new SelectionRecheck(f.timing,()=>config,dir).download(id(path));
  expect(result).toMatchObject({fallbackUsed:true,timingStatus:'corrected',attempts:2});
 }finally{rmSync(dir,{recursive:true,force:true});}
});
it('retains encrypted selection links across restarts, scopes them to their owner, and expires them',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'selection-recheck-'));try{
  const timing=new VideoTimingService();vi.spyOn(timing,'cached').mockReturnValue(null);vi.spyOn(timing,'prepare').mockResolvedValue({extras:input.extras,reference:null,status:'unavailable'});
  const one=new SelectionRecheck(timing,()=>config,dir),path=one.ticket(input)!;
  const serialized=readdirSync(dir).filter(f=>f.endsWith('.bin')).map(f=>readFileSync(join(dir,f))).map(b=>b.toString()).join('');expect(serialized).not.toContain(owner);expect(serialized).not.toContain('Private.Video');expect(serialized).not.toContain('حوار عربي');
  const two=new SelectionRecheck(timing,()=>config,dir);expect(two.ticket(input)).toBe(path);expect((await two.download(id(path)))?.body).toContain('حوار عربي');
  expect(two.ticket({...input,owner:'b'.repeat(32)})).not.toBe(path);
  expect(new SelectionRecheck(timing,()=>null,dir).get(id(path))).toBeUndefined();
  vi.useFakeTimers();vi.advanceTimersByTime(24*3600000+1);expect(await two.download(id(path))).toBeNull();
 }finally{rmSync(dir,{recursive:true,force:true});}
});


it('downloads a deferred subtitle only on selection, corrects it, and caches the selected result',async()=>{
 const f=fixture();f.ready();const network=vi.spyOn(outbound,'remoteFetch').mockResolvedValue(new Response(srt(5)));
 const path=f.store.ticket({...input,original:'',sourceUrl:'https://cdn.example/deferred.srt'})!;
 expect(network).not.toHaveBeenCalled();expect(f.store.get(id(path))?.sourceUrl).toContain('deferred.srt');
 const result=await f.store.download(id(path));
 expect(result).toMatchObject({timingStatus:'corrected',fallbackUsed:false,attempts:1,offset:-5});
 expect(parseTimeline(result!.body)[0]).toBeCloseTo(timeline[0]!);expect(network).toHaveBeenCalledTimes(1);
 await f.store.download(id(path));expect(network).toHaveBeenCalledTimes(1);
});
it('recovers a deferred mismatch using the already inspected good subtitle',async()=>{
 const f=fixture();f.ready();const network=vi.spyOn(outbound,'remoteFetch').mockResolvedValue(new Response(incompatible()));
 const path=f.store.ticket({...input,original:'',sourceUrl:'https://cdn.example/deferred.srt',alternatives:[{original:srt(),filename:'Ready.srt',language:'ar'}]})!;
 const result=await f.store.download(id(path));expect(result).toMatchObject({timingStatus:'confirmed',fallbackUsed:true,attempts:2,filename:'Ready.srt'});expect(network).toHaveBeenCalledTimes(1);
});
it('serves a deferred subtitle unshifted if timing references are unavailable',async()=>{
 const f=fixture();vi.spyOn(outbound,'remoteFetch').mockResolvedValue(new Response(srt(5)));
 const path=f.store.ticket({...input,original:'',sourceUrl:'https://cdn.example/deferred.srt'})!;
 const result=await f.store.download(id(path));expect(result?.timingStatus).toBe('timeout');expect(parseTimeline(result!.body)[0]).toBeCloseTo(timeline[0]!+5);
});
it('preserves deferred links across restarts and rejects unsafe download URLs',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'selection-deferred-'));try{
  const f=fixture();f.ready();const network=vi.spyOn(outbound,'remoteFetch').mockResolvedValue(new Response(srt(5)));
  const store=new SelectionRecheck(f.timing,()=>config,dir);
  expect(store.ticket({...input,original:'',sourceUrl:'http://127.0.0.1/private'})).toBeUndefined();
  const path=store.ticket({...input,original:'',sourceUrl:'https://cdn.example/private-deferred.srt'})!;
  const serialized=readdirSync(dir).filter(file=>file.endsWith('.bin')).map(file=>readFileSync(join(dir,file)).toString()).join('');expect(serialized).not.toContain('private-deferred');
  const result=await new SelectionRecheck(f.timing,()=>config,dir).download(id(path));expect(result?.timingStatus).toBe('corrected');expect(network).toHaveBeenCalledTimes(1);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
it('reports a failed deferred provider download instead of returning an empty subtitle',async()=>{
 const f=fixture();f.ready();vi.spyOn(outbound,'remoteFetch').mockResolvedValue(new Response('missing',{status:404}));
 const path=f.store.ticket({...input,original:'',sourceUrl:'https://cdn.example/missing.srt'})!;
 await expect(f.store.download(id(path))).rejects.toThrow('Selected subtitle download failed');
});

it('reuses deferred provider bytes when a pending timing reference becomes ready',async()=>{
 const f=fixture(),network=vi.spyOn(outbound,'remoteFetch').mockResolvedValue(new Response(srt(5)));
 const path=f.store.ticket({...input,original:'',sourceUrl:'https://cdn.example/late-reference.srt'})!;
 expect((await f.store.download(id(path)))?.timingStatus).toBe('timeout');
 f.ready();expect((await f.store.download(id(path)))?.timingStatus).toBe('corrected');expect(network).toHaveBeenCalledTimes(1);
});

it('uses video timing that arrives after the former three-second selection wait',async()=>{
 vi.useFakeTimers();const f=fixture();
 vi.mocked(f.timing.prepare).mockImplementation(async()=>{await new Promise(r=>setTimeout(r,6000));f.ready();return {extras:input.extras,reference,status:'ready'};});
 const task=f.store.download(id(f.store.ticket(input)!));await vi.advanceTimersByTimeAsync(6001);
 expect(await task).toMatchObject({timingStatus:'corrected',offset:-5});
});

it('serves the first working backup when the picked provider cannot deliver the file',async()=>{
 const timing=new VideoTimingService();
 vi.spyOn(timing,'cached').mockImplementation(()=>null);
 vi.spyOn(timing,'prepare').mockImplementation(async()=>({extras:{},reference:null,status:'unavailable' as const}));
 const tried:string[]=[];
 const {inspectContent,DEFAULT_FETCH_OPTIONS}=await import('../src/verify/fetch.js');
 const load=async(url:string)=>{tried.push(url);
  if(url.includes('subsource'))return {verification:{ok:false,status:502,providerStatus:502},timeline:[]} as any;
  return inspectContent(Buffer.from(srt(0)),{...DEFAULT_FETCH_OPTIONS,languageHint:'ar'});};
 const store=new SelectionRecheck(timing,()=>config,mkdtempSync(join(tmpdir(),'select-backup-')),undefined,load);
 const path=store.ticket({...input,extras:{},original:'',sourceUrl:'https://subs.example/file/subsource.srt',backupUrls:['https://subs.example/file/subdl.srt','https://subs.example/file/os.srt']})!;
 const result=await store.download(id(path));
 expect(tried).toEqual(['https://subs.example/file/subsource.srt','https://subs.example/file/subdl.srt']);
 expect(parseTimeline(result!.body).length).toBe(timeline.length);
});
