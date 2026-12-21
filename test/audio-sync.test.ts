import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fitToSpeech,withSpeechTiming,type SpeechTimeline} from '../src/verify/speech-timing.js';
import {withVideoTiming,lineRetimePlan} from '../src/verify/video-timing.js';
import {timingReady} from '../src/label/timing.js';
import {buildRowLabel,formatResultLabel} from '../src/label/label.js';
import type {Candidate} from '../src/types.js';
import {speechSegments,detectSpeech} from '../src/video-sync/speech.js';
import {loadConfig} from '../src/config.js';
import {VideoTimingService,type VideoTimingReference} from '../src/video-sync/service.js';
import {TimingError} from '../src/video-sync/diagnostics.js';
import {videoHash,type VideoReader} from '../src/video-sync/range.js';
import {audioSync,audioOnly,saveRuntimeSettings} from '../src/runtime-settings.js';

/** A 45-minute episode: 500 lines, voices heard where about 60% of them start (others merge or are drowned), plus noise. */
let seed=7;const random=()=>(seed=(seed*16807)%2147483647)/2147483647;
function episode(lines=500,minutes=45){const out:number[]=[];let t=30;for(let i=0;i<lines;i++){t+=1+random()*(minutes*60-60)/lines*2;out.push(Math.round(t*1000)/1000);}return out.filter(x=>x<minutes*60-10);}
const POINTS=[.1,.26,.42,.58,.74,.9];
function hear(video:number[],{minutes=45,share=.6,noise=.3,jitter=.12,points=POINTS}={}):SpeechTimeline{
 const windows=points.map(p=>{const a=minutes*60*p-15;return [a+.3,a+30] as [number,number];});
 const onsets:number[]=[];
 for(const [a,b] of windows){
  for(const t of video)if(t+.15>=a&&t+.15<=b&&random()<share)onsets.push(t+.15+(random()-.5)*2*jitter);
  const extra=Math.round(video.filter(t=>t>=a&&t<=b).length*noise);for(let i=0;i<extra;i++)onsets.push(a+random()*(b-a));
 }
 return {windows,onsets:onsets.sort((x,y)=>x-y)};
}

describe('timing by speech',()=>{
 beforeEach(()=>{seed=7;});
 it('finds the correction for a shifted subtitle, both ways',()=>{
  const video=episode(),speech=hear(video);
  for(const shift of [3.2,-12.7,.8]){
   const fit=fitToSpeech(video.map(t=>t+shift),speech)!;
   expect(fit).not.toBeNull();
   expect(Math.abs(fit.offset+shift)).toBeLessThan(.12);
   expect(fit.rate).toBe(1);expect(fit.inPlace).toBe(false);expect(fit.windows).toBeGreaterThanOrEqual(3);
  }
 });
 it('leaves a subtitle that already fits where it is',()=>{
  const video=episode(),fit=fitToSpeech(video,hear(video))!;
  expect(fit.inPlace).toBe(true);
  const v=withSpeechTiming({ok:true,status:200},video,hear(video));
  expect(v).toMatchObject({withinSecond:true,offset:0,rate:1,speechTiming:true,timingSource:'embedded'});
  expect(timingReady(v,true)).toBe(true);
 });
 it('finds a subtitle made for 25 fps on a 23.976 fps video',()=>{
  const video=episode(),rate=23.976/25,subtitle=video.map(t=>t*rate);
  const fit=fitToSpeech(subtitle,hear(video))!;
  expect(fit).not.toBeNull();
  // The correction maps the subtitle back onto the video: rate 25/23.976.
  expect(fit.rate).toBeCloseTo(25/23.976,4);expect(Math.abs(fit.offset)).toBeLessThan(.15);
 });
 it('finds a longer opening beyond twenty seconds with stricter tests',()=>{
  const video=episode(),fit=fitToSpeech(video.map(t=>t-47.5),hear(video))!;
  expect(fit).not.toBeNull();expect(Math.abs(fit.offset-47.5)).toBeLessThan(.15);
 });
 it('never reports the edge of the near range for a shift beyond it, and keeps one that really is there',()=>{
  const video=episode(),three=hear(video,{points:[.2,.5,.8]});
  // The Dreamers, 2026-12-03: the subtitle needed +20 s, heard in three windows; the wide scan peaks there too.
  const at20=fitToSpeech(video.map(t=>t-20),three);
  expect(at20).not.toBeNull();expect(Math.abs(at20!.offset-20)).toBeLessThan(.15);
  // +26 s with three windows: beyond the near range, and too few windows for the far search: no fit, never "+20".
  const beyond=fitToSpeech(video.map(t=>t-26),three);
  expect(beyond===null||Math.abs(beyond.offset-26)<.15).toBe(true);
 });
 it('refuses another episode\'s subtitle, too few voices, and too few windows',()=>{
  const video=episode();
  seed=99;const other=episode();
  seed=7;expect(fitToSpeech(other,hear(video))).toBeNull();
  // A score with almost no voices: a chance fit must not be applied.
  expect(fitToSpeech(video,{...hear(video,{share:.02,noise:0})})).toBeNull();
  expect(fitToSpeech(video,hear(video,{points:[.1,.5]}))).toBeNull();
 });
 it('authorizes the correction through the normal video timing path, and no line-by-line retime',()=>{
  const video=episode(),speech=hear(video),reference:VideoTimingReference={timeline:speech.onsets,speech:{...speech,duration:2700},source:'embedded',method:'audio',bytesRead:1,trusted:false};
  const subtitle=video.map(t=>t+6);
  const v=withVideoTiming({ok:true,status:200},subtitle,undefined,reference);
  expect(v).toMatchObject({shiftVerified:true,speechTiming:true,differentCut:false});
  expect(Math.abs(v.offset!+6)).toBeLessThan(.12);
  expect(timingReady(v,true)).toBe(true);
  expect(lineRetimePlan(subtitle,reference)).toBeNull();
 });
 it('is fast enough to check many subtitles in a list',()=>{
  const video=episode(),speech=hear(video),started=performance.now();
  for(let i=0;i<10;i++)fitToSpeech(video.map(t=>t+i),speech);
  expect((performance.now()-started)/10).toBeLessThan(150);
 });
});

describe('speech detection',()=>{
 it('turns frame probabilities into voice stretches',()=>{
  const frame=512/16000,p=new Float32Array(200);
  p.fill(.9,10,40);p.fill(.4,40,42);p.fill(.9,42,60); // a dip shorter than the end silence keeps one stretch
  p.fill(.9,100,103); // shorter than 0.2 s: not counted
  p.fill(.8,150,200);  // still speaking at the end
  const s=speechSegments(p);
  expect(s).toHaveLength(2);
  expect(s[0]!.start).toBeCloseTo(10*frame,5);expect(s[0]!.end).toBeCloseTo(60*frame,5);
  expect(s[1]!.start).toBeCloseTo(150*frame,5);
 });
 it('loads the model and hears nothing in silence',async()=>{
  expect(await detectSpeech(new Float32Array(16000*2))).toEqual([]);
 },30000);
});

const hasFfmpeg=(()=>{try{execFileSync('ffmpeg',['-version'],{stdio:'ignore'});return true;}catch{return false;}})();
describe.skipIf(!hasFfmpeg)('audio windows',()=>{
 let dir:string;
 beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),'audio-sync-'));});
 afterEach(()=>{rmSync(dir,{recursive:true,force:true});vi.doUnmock('../src/video-sync/speech.js');vi.resetModules();});
 it('reads each window through the bounded reader and places voices in video time',async()=>{
  const file=join(dir,'v.mkv');
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=c=black:s=64x36:r=5:d=300','-f','lavfi','-i','sine=f=300:d=300','-c:v','libx264','-preset','ultrafast','-c:a','aac','-b:a','32k','-shortest',file]);
  const bytes=readFileSync(file),size=statSync(file).size;
  vi.resetModules();
  vi.doMock('../src/video-sync/speech.js',async original=>({...await original<typeof import('../src/video-sync/speech.js')>(),
   // One voice 5 s and one 20 s into every window.
   detectSpeech:async()=>[{start:5,end:6},{start:20,end:21}]}));
  const {sampleSpeech,AUDIO_FIRST_POINTS,AUDIO_MORE_POINTS}=await import('../src/video-sync/audio.js');
  let read=0;
  const reader={read:async(from:number,to:number)=>{read+=to-from+1;return {bytes:bytes.subarray(from,to+1),size,url:'https://x.example/v'};},remainingBytes:undefined} as unknown as VideoReader;
  let counts:number[]=[];
  const speech=(await sampleSpeech(reader,'https://x.example/v',size,Infinity,{onWindows:(...n)=>{counts=n;}}))!;
  expect(counts).toEqual([11,11,22]);
  expect(speech).not.toBeNull();
  // Few voices after the first pass: the second pass is read too.
  expect(speech.windows).toHaveLength(AUDIO_FIRST_POINTS.length+AUDIO_MORE_POINTS.length);
  const first=300*AUDIO_FIRST_POINTS[0]!-15;
  expect(speech.windows[0]![0]).toBeCloseTo(first+.3,2);expect(speech.windows[0]![1]).toBeCloseTo(first+30,0);
  expect(speech.onsets[0]).toBeCloseTo(first+5,2);expect(speech.onsets[1]).toBeCloseTo(first+20,2);
  expect(read).toBeGreaterThan(0);
  // A tight budget (a high-bitrate file): 15-second windows instead of none.
  const tight=Math.ceil(size/300*6*15.5*1.3);
  const short=(await sampleSpeech(reader,'https://x.example/v',size,Infinity,{budgetBytes:tight}))!;
  expect(short).not.toBeNull();expect(short.windows[0]![1]-short.windows[0]![0]).toBeCloseTo(15-.3,0);
  // Over budget: reported and skipped before any window is read.
  let estimate=0;
  expect(await sampleSpeech(reader,'https://x.example/v',size,Infinity,{budgetBytes:1000,onBudget:b=>{estimate=b;}})).toBeNull();
  expect(estimate).toBeGreaterThan(1000);
 },60000);
});

describe('audio sync in the timing service',()=>{
 let state:string;
 beforeEach(()=>{state=mkdtempSync(join(tmpdir(),'audio-state-'));process.env.ADMIN_STATE_DIR=state;delete process.env.AUDIO_SYNC;});
 afterEach(()=>{delete process.env.ADMIN_STATE_DIR;delete process.env.AUDIO_SYNC;rmSync(state,{recursive:true,force:true});});
 const head=Buffer.alloc(65536,1),tail=Buffer.alloc(65536,2),size=2_000_000;
 const hint={filename:'Show.S01E01.WEB.mp4',videoSize:size,videoHash:videoHash(size,head,tail)};
 const config=()=>({...loadConfig({PUBLIC_MODE:'true',AUTO_SHIFT:'true'}),torboxApiKey:'audio-sync-key'});
 const service=(speech:ReturnType<typeof vi.fn>,cacheDir:string)=>new VideoTimingService({cacheDir,waitMs:2000,backgroundSampling:false,
  findFiles:async()=>[{name:hint.filename,size,url:'https://cdn.torbox.app/audio-video',source:'torbox'}],
  reader:()=>({read:async(from:number)=>({bytes:from===0?head:tail,size,url:'https://cdn.torbox.app/audio-video'}),close(){},bytesRead:131072}) as unknown as VideoReader,
  indexed:async()=>[],sample:async()=>null,speech:speech as never});
 const speech={windows:[[100,130],[400,430],[700,730]] as Array<[number,number]>,onsets:Array.from({length:30},(_,i)=>[100,400,700][i%3]!+1+Math.floor(i/3)*2.5).sort((a,b)=>a-b),duration:900};
 // A first pass that heard plenty of voices (AUDIO_EAGER_DENSE_VOICES or more).
 const many={windows:[[100,130],[400,430],[700,730]] as Array<[number,number]>,onsets:Array.from({length:180},(_,i)=>[100,400,700][i%3]!+1+Math.floor(i/3)*.45).sort((a,b)=>a-b),duration:900};

 it('is off unless the environment or the admin turns it on',()=>{
  expect(audioSync()).toBe(false);
  process.env.AUDIO_SYNC='true';expect(audioSync()).toBe(true);
  saveRuntimeSettings({audioSync:false});expect(audioSync()).toBe(false);
  expect(()=>saveRuntimeSettings({audioSync:'yes'})).toThrow(/audio/);
 });
 it('listens in the background when the video has no subtitle track, then serves the voices',async()=>{
  process.env.AUDIO_SYNC='true';
  const listen=vi.fn(async()=>many),s=service(listen,join(state,'cache'));
  expect(await s.reference(config(),hint,'series','tt1:1:1')).toBeNull();
  await vi.waitFor(()=>expect(listen).toHaveBeenCalledTimes(1));
  await vi.waitFor(async()=>expect(await s.reference(config(),hint,'series','tt1:1:1')).toMatchObject({method:'audio',trusted:false,speech:{onsets:many.onsets}}));
  // Enough voices: no extra windows are read.
  await new Promise(r=>setTimeout(r,50));
  expect(listen).toHaveBeenCalledTimes(1);
  expect((await s.reference(config(),hint,'series','tt1:1:1'))!.speech).not.toHaveProperty('dense');
 });
 it('reads the extra windows once when asked, from the same file, and adds them to the audio timing',async()=>{
  process.env.AUDIO_SYNC='true';
  const extra={windows:[[250,270],[550,570]] as Array<[number,number]>,onsets:[251,255,260,551,556,562],duration:900};
  const listen=vi.fn(async(_r:unknown,_u:string,_s:number,_d:number,options:{points?:number[]})=>options.points?extra:speech),s=service(listen,join(state,'cache-dense'));
  expect(await s.reference(config(),hint,'series','tt1:1:3')).toBeNull();
  // 30 voices (fewer than AUDIO_EAGER_DENSE_VOICES): the extra windows follow the first pass without being asked.
  await vi.waitFor(async()=>expect((await s.reference(config(),hint,'series','tt1:1:3'))?.speech).toMatchObject({dense:true}));
  const ref=(await s.reference(config(),hint,'series','tt1:1:3'))!;
  expect(listen).toHaveBeenCalledTimes(2);
  expect(listen.mock.calls[1]![4]).toMatchObject({points:expect.arrayContaining([.06,.94]),maxWindowSeconds:20});
  expect(ref.speech!.windows).toHaveLength(5);expect(ref.speech!.onsets).toHaveLength(36);expect(ref.timeline).toEqual(ref.speech!.onsets);
  // Once per video: a dense timing is never read again.
  expect(s.densifyAudio(config(),hint,'series','tt1:1:3')).toBe(false);
 });
 it('after a restart, finds the file again for the extra windows',async()=>{
  process.env.AUDIO_SYNC='true';
  const extra={windows:[[250,270]] as Array<[number,number]>,onsets:[251,255,260],duration:900};
  // Enough voices in the first pass (no extra windows yet); a later list asks for them after a restart.
  const listen=vi.fn(async(_r:unknown,_u:string,_s:number,_d:number,options:{points?:number[]})=>options.points?extra:many),dir=join(state,'cache-restart');
  const first=service(listen,dir);
  expect(await first.reference(config(),hint,'series','tt1:1:4')).toBeNull();
  await vi.waitFor(async()=>expect(await first.reference(config(),hint,'series','tt1:1:4')).toMatchObject({method:'audio'}));
  const restarted=service(listen,dir);
  expect(restarted.densifyAudio(config(),hint,'series','tt1:1:4')).toBe(true);
  await vi.waitFor(async()=>expect((await restarted.reference(config(),hint,'series','tt1:1:4'))?.speech).toMatchObject({dense:true}));
  expect((await restarted.reference(config(),hint,'series','tt1:1:4'))!.speech!.onsets).toHaveLength(many.onsets.length+3);
 });
 describe('when the host refuses reads (TorBox 429)',()=>{
  const extra={windows:[[250,270],[550,570]] as Array<[number,number]>,onsets:[251,255,260,551,556,562],duration:900};
  type Reader={read(from:number,to:number):Promise<unknown>};
  /** `refuse` per audio read, in order: whether a window's read is refused, as sampleSpeech swallows it. */
  const refusing=(refuse:boolean[],answer:(dense:boolean)=>unknown,dir:string)=>{
   let now=false,n=0;
   const listen=vi.fn(async(reader:Reader,_u:string,_s:number,_d:number,options:{points?:number[]})=>{
    now=refuse[n++]??false;await reader.read(500000,500100).catch(()=>{});now=false;return answer(!!options.points);});
   const s=new VideoTimingService({cacheDir:dir,waitMs:2000,backgroundSampling:false,
    findFiles:async()=>[{name:hint.filename,size,url:'https://cdn.torbox.app/audio-video',source:'torbox'}],
    reader:()=>({read:async(from:number)=>{if(now)throw new TimingError('refused','rate_limited',true,429,300000);return {bytes:from===0?head:tail,size,url:'https://cdn.torbox.app/audio-video'};},close(){},bytesRead:131072}) as unknown as VideoReader,
    indexed:async()=>[],sample:async()=>null,speech:listen as never});
   return {s,listen};
  };
  const wait=()=>new Promise(r=>setTimeout(r,50));
  let clock:ReturnType<typeof vi.spyOn>|undefined;
  const later=(ms:number)=>{clock?.mockRestore();const real=Date.now.bind(Date);clock=vi.spyOn(Date,'now').mockImplementation(()=>real()+ms);};
  beforeEach(()=>{process.env.AUDIO_SYNC='true';});
  afterEach(()=>{clock?.mockRestore();clock=undefined;});

  it('leaves refused extra windows unread, and reads them on a play after the pause',async()=>{
   const {s,listen}=refusing([false,true,false],dense=>dense?extra:speech,join(state,'refused-dense'));
   const ask=()=>s.reference(config(),hint,'series','tt1:1:5');
   await ask();await vi.waitFor(()=>expect(listen).toHaveBeenCalledTimes(2));await wait();
   const partial=(await ask())!;
   expect(partial.speech).not.toHaveProperty('dense');expect(partial.speech!.windows).toHaveLength(3);
   expect(s.densifyAudio(config(),hint,'series','tt1:1:5')).toBe(false);expect(listen).toHaveBeenCalledTimes(2);
   later(11*60000);
   s.cached(config(),hint,'series','tt1:1:5');
   await vi.waitFor(async()=>expect((await ask())?.speech).toMatchObject({dense:true}));
   expect(listen).toHaveBeenCalledTimes(3);expect((await ask())!.speech!.windows).toHaveLength(5);
  });
  it('keeps what was heard after three refused tries, and stops',async()=>{
   const {s,listen}=refusing([false,true,true,true,true],dense=>dense?extra:speech,join(state,'refused-always'));
   const ask=()=>s.reference(config(),hint,'series','tt1:1:6');
   await ask();await vi.waitFor(()=>expect(listen).toHaveBeenCalledTimes(2));await wait();
   later(11*60000);await ask();await vi.waitFor(()=>expect(listen).toHaveBeenCalledTimes(3));await wait();
   expect((await ask())!.speech).not.toHaveProperty('dense');
   later(22*60000);await ask();await vi.waitFor(()=>expect(listen).toHaveBeenCalledTimes(4));await wait();
   expect((await ask())!.speech).toMatchObject({dense:true});
   later(60*60000);await ask();await wait();expect(listen).toHaveBeenCalledTimes(4);
  });
  it('a refused first read keeps its voices and leaves the extra windows for a later play',async()=>{
   const {s,listen}=refusing([true,false],dense=>dense?extra:speech,join(state,'refused-first'));
   const ask=()=>s.reference(config(),hint,'series','tt1:1:7');
   await ask();await vi.waitFor(()=>expect(listen).toHaveBeenCalledTimes(1));await wait();
   expect((await ask())!.speech!.onsets).toHaveLength(30);expect(listen).toHaveBeenCalledTimes(1);
   later(11*60000);await ask();await vi.waitFor(()=>expect(listen).toHaveBeenCalledTimes(2));
  });
  it('a first read refused altogether is tried again after minutes, not hours',async()=>{
   let heard:unknown=null;
   const {s,listen}=refusing([true,false],()=>heard,join(state,'refused-all'));
   const ask=()=>s.reference(config(),hint,'series','tt1:1:8');
   await ask();await vi.waitFor(()=>expect(listen).toHaveBeenCalledTimes(1));await wait();
   heard=many;later(11*60000);
   await ask();await vi.waitFor(async()=>expect(await ask()).toMatchObject({method:'audio'}));
  });
 });
 it('does not listen when audio sync is off',async()=>{
  const listen=vi.fn(async()=>speech),s=service(listen,join(state,'cache-off'));
  expect(await s.reference(config(),hint,'series','tt1:1:2')).toBeNull();
  await new Promise(r=>setTimeout(r,50));
  expect(listen).not.toHaveBeenCalled();
 });
});

describe('audio-synced results say so',()=>{
 const video=episode(),speech=hear(video);
 const row=(verification:Candidate['verification'],reasons:string[]=[]):Candidate=>({raw:{id:'x',lang:'en',url:'',fileName:'Show.S01E01.WEB.srt',title:'Show'},parsed:{sdh:false,dub:false,parser:'none',confidence:0},releaseText:'Show.S01E01.WEB',score:0,reasons,verification});
 it('labels speech timing as synced by audio, in English and Arabic, and offers {subtitle.audioSync}',()=>{
  seed=7;
  const inPlace=row(withSpeechTiming({ok:true,status:200},video,speech));
  expect(buildRowLabel(inPlace,0,1)).toContain('synced by audio');
  expect(buildRowLabel(inPlace,0,1)).not.toContain('video timing reference');
  expect(buildRowLabel(inPlace,0,1,'ar')).toContain('مزامنة بالصوت');
  expect(formatResultLabel(inPlace,0,1,'en','{subtitle.audioSync::istrue["🎧"||"-"]}',false)).toBe('🎧');
  const shifted=row(withSpeechTiming({ok:true,status:200},video.map(t=>t+5),speech),['timing corrected']);
  expect(buildRowLabel(shifted,0,1)).toMatch(/sync fixed.*synced by audio/);
  const embedded=row({ok:true,status:200,withinSecond:true,offset:0,rate:1,timingSource:'embedded',agreement:1,shiftVerified:true} as never);
  expect(buildRowLabel(embedded,0,1)).not.toContain('synced by audio');
  expect(formatResultLabel(embedded,0,1,'en','{subtitle.audioSync::istrue["🎧"||"-"]}',false)).toBe('-');
 });
});

describe('ASS header repair',()=>{
 it('drops a banner above the script and puts back a missing [Script Info]',async()=>{
  const {repairAssHeader}=await import('../src/shift/timestamps.js');
  const {rewriteSubtitle}=await import('../src/shift/route.js');
  const banner='▒▒▒▒ 【T】【H】【E】 ▒▒\n▒ https://subscene.com/u/1 ▒\nScriptType: v4.00+\nPlayResX: 1280\nPlayResY: 720\n\n[V4+ Styles]\nFormat: Name, Fontname\nStyle: Default,Arial\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Hello';
  const fixed=repairAssHeader(banner);
  expect(fixed.startsWith('[Script Info]\nScriptType: v4.00+\nPlayResX: 1280')).toBe(true);
  expect(fixed).not.toContain('subscene');
  expect(rewriteSubtitle(banner,{url:'https://x.invalid/a.srt',offset:1,rate:1,flags:'0'})).toMatch(/^\[Script Info\]\nScriptType[\s\S]*Dialogue: 0,0:00:02\.00,0:00:03\.00/);
  expect(repairAssHeader('junk\n[Script Info]\nTitle: x')).toBe('[Script Info]\nTitle: x');
  const fine='﻿[Script Info]\nTitle: x';expect(repairAssHeader(fine)).toBe(fine);
 });
});

describe('audio-only test switch',()=>{
 let state:string;
 beforeEach(()=>{state=mkdtempSync(join(tmpdir(),'audio-only-'));process.env.ADMIN_STATE_DIR=state;delete process.env.AUDIO_SYNC;delete process.env.AUDIO_ONLY;});
 afterEach(()=>{delete process.env.ADMIN_STATE_DIR;delete process.env.AUDIO_ONLY;rmSync(state,{recursive:true,force:true});});
 const head=Buffer.alloc(65536,3),tail=Buffer.alloc(65536,4),size=3_000_000;
 const hint={filename:'Film.2024.1080p.WEB.mkv',videoSize:size,videoHash:videoHash(size,head,tail)};
 const config=()=>({...loadConfig({PUBLIC_MODE:'true',AUTO_SHIFT:'true'}),torboxApiKey:'audio-only-key'});
 const track={language:'eng',name:'English',codec:'S_TEXT/UTF8',forced:false,durationsKnown:true,cues:Array.from({length:80},(_,i)=>({start:(10+i*20)*1000,end:(11+i*20)*1000}))};
 const speech={windows:[[100,130],[400,430],[700,730]] as Array<[number,number]>,onsets:Array.from({length:30},(_,i)=>[100,400,700][i%3]!+1+Math.floor(i/3)*2.5).sort((a,b)=>a-b),duration:1700};
 const make=(cacheDir:string,indexed:ReturnType<typeof vi.fn>,listen:ReturnType<typeof vi.fn>)=>new VideoTimingService({cacheDir,waitMs:2000,backgroundSampling:false,
  findFiles:async()=>[{name:hint.filename,size,url:'https://cdn.torbox.app/only-video',source:'torbox'}],
  reader:()=>({read:async(from:number)=>({bytes:from===0?head:tail,size,url:'https://cdn.torbox.app/only-video'}),close(){},bytesRead:131072}) as unknown as VideoReader,
  indexed:indexed as never,sample:async()=>null,speech:listen as never});
 it('turns audio sync on and is saved from the dashboard',async()=>{
  expect(audioOnly()).toBe(false);expect(audioSync()).toBe(false);
  saveRuntimeSettings({audioOnly:true});expect(audioOnly()).toBe(true);expect(audioSync()).toBe(true);
  expect(()=>saveRuntimeSettings({audioOnly:'yes'})).toThrow(/audio only/);
 });
 it('skips the subtitle tracks, leaves a stored file timing alone and serves the voices; off again, the file timing returns',async()=>{
  const cacheDir=join(state,'cache'),indexed=vi.fn(async()=>[track]),listen=vi.fn(async()=>speech);
  // A normal read first: the file's own subtitle track is stored.
  const first=make(cacheDir,indexed,listen);
  expect(await first.reference(config(),hint,'movie','tt7')).toMatchObject({method:'mkv-index'});
  saveRuntimeSettings({audioOnly:true});
  const s=make(cacheDir,vi.fn(async()=>[track]),listen);
  expect(s.peek(config(),hint,'movie','tt7')).toBeNull();
  expect(await s.reference(config(),hint,'movie','tt7')).toBeNull();
  // 30 voices: the first pass, then the extra windows right after it.
  await vi.waitFor(()=>expect(listen).toHaveBeenCalled());
  await vi.waitFor(async()=>expect(await s.reference(config(),hint,'movie','tt7')).toMatchObject({method:'audio'}));
  saveRuntimeSettings({audioOnly:false});
  expect(s.peek(config(),hint,'movie','tt7')).toMatchObject({method:'mkv-index'});
 });
});
