import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fitSpeechSteps} from '../src/verify/speech-timing.js';
import {retimeTimeline} from '../src/verify/line-retime.js';
import {loadConfig} from '../src/config.js';
import {VideoTimingService,trackDecided,trackFixes,applyTrackFixes,type VideoTimingReference} from '../src/video-sync/service.js';
import {videoHash,type VideoReader} from '../src/video-sync/range.js';

// The Rainmaker S01E10 voices and subtitles (see speech-steps.test.ts).
const data=JSON.parse(readFileSync(new URL('./fixtures/speech-steps-rainmaker.json',import.meta.url),'utf8'));
const all={windows:[...data.first.windows,...data.extra.windows].sort((a:number[],b:number[])=>a[0]!-b[0]!),onsets:[...data.first.onsets,...data.extra.onsets].sort((a:number,b:number)=>a-b),duration:data.duration as number,dense:true};
const tl=(k:string):number[]=>data.timelines[k];
const synced=retimeTimeline(tl('e10_right'),fitSpeechSteps(tl('e10_right'),all)!.plan!);
const reference=(timeline:number[],alternatives:number[][]=[]):VideoTimingReference=>({timeline,source:'embedded',method:'mkv-index',bytesRead:1,
 ...(alternatives.length?{alternatives:alternatives.map(t=>({timeline:t}))}:{})});

describe('the file\'s own tracks checked against its voices',()=>{
 it('finds a track seconds off the voices, and leaves one that is on them',()=>{
  const fixes=trackFixes(reference(synced.map(t=>t+2.4),[synced]),all);
  expect(fixes[0]).not.toBeNull();expect(fixes[0]!.rate).toBe(1);expect(fixes[0]!.offset).toBeCloseTo(-2.4,0);
  expect(fixes[1]).toBeNull();
 });
 it('never moves a track that is another episode\'s or a little off within the voices\' scatter',()=>{
  expect(trackFixes(reference(tl('e9_wrong')),all)).toEqual([null]);
  expect(trackFixes(reference(synced.map(t=>t+.15)),all)).toEqual([null]);
 });
 it('moves the lines and line spans of the off track only',()=>{
  const ref:VideoTimingReference={...reference([10,20,30],[[11,21]]),cues:[{start:10,end:12},{start:20,end:22},{start:30,end:31}]};
  const fixed=applyTrackFixes(ref,[{offset:-2,rate:1},null]);
  expect(fixed.timeline).toEqual([8,18,28]);expect(fixed.cues).toEqual([{start:8,end:10},{start:18,end:20},{start:28,end:29}]);
  expect(fixed.alternatives).toEqual([{timeline:[11,21]}]);expect(fixed.voiceChecked).toBe('fixed');
 });
});

describe('track check in the timing service',()=>{
 let state:string;
 beforeEach(()=>{state=mkdtempSync(join(tmpdir(),'track-check-'));process.env.ADMIN_STATE_DIR=state;process.env.AUDIO_SYNC='true';});
 afterEach(()=>{delete process.env.ADMIN_STATE_DIR;delete process.env.AUDIO_SYNC;rmSync(state,{recursive:true,force:true});});
 const head=Buffer.alloc(65536,1),tail=Buffer.alloc(65536,2),size=2_000_000;
 const hint={filename:'Show.S01E10.WEB.mkv',videoSize:size,videoHash:videoHash(size,head,tail)};
 const config=()=>({...loadConfig({PUBLIC_MODE:'true',AUTO_SHIFT:'true'}),torboxApiKey:'track-check-key'});
 const track=(timeline:number[])=>({cues:timeline.map(t=>({start:Math.round(t*1000),end:Math.round(t*1000)+1500})),language:'eng',name:'English',codec:'S_TEXT/UTF8',forced:false,durationsKnown:true});
 const service=(timeline:number[],listen:ReturnType<typeof vi.fn>,dir:string)=>new VideoTimingService({cacheDir:dir,waitMs:2000,backgroundSampling:false,
  findFiles:async()=>[{name:hint.filename,size,url:'https://cdn.torbox.app/track-video',source:'torbox'}],
  reader:()=>({read:async(from:number)=>({bytes:from===0?head:tail,size,url:'https://cdn.torbox.app/track-video'}),close(){},bytesRead:131072}) as unknown as VideoReader,
  indexed:async()=>[track(timeline)] as never,sample:async()=>null,speech:listen as never});

 it('moves a track that is off the voices onto them, once per video, from a short read',async()=>{
  const listen=vi.fn(async()=>all),s=service(synced.map(t=>t+2.4),listen,join(state,'off'));
  const before=(await s.reference(config(),hint,'series','tt1:1:10'))!;
  expect(before.method).toBe('mkv-index');expect(before.voiceChecked).toBeUndefined();
  expect(s.checkTrack(config(),hint,'series','tt1:1:10')).toBe(true);
  await vi.waitFor(async()=>expect((await s.reference(config(),hint,'series','tt1:1:10'))?.voiceChecked).toBe('fixed'));
  expect((listen.mock.calls as unknown[][])[0]![4]).toMatchObject({points:[.1,.26,.42,.58,.74,.9],maxWindowSeconds:20});
  const after=(await s.reference(config(),hint,'series','tt1:1:10'))!;
  expect(after.method).toBe('mkv-index');
  expect(after.timeline[0]!-before.timeline[0]!).toBeCloseTo(-2.4,0);
  expect(s.checkTrack(config(),hint,'series','tt1:1:10')).toBe(false);
  expect(listen).toHaveBeenCalledTimes(1);
  // After a restart the check is still there.
  const restarted=service(synced.map(t=>t+2.4),listen,join(state,'off'));
  expect((await restarted.reference(config(),hint,'series','tt1:1:10'))?.voiceChecked).toBe('fixed');
 });
 // The voices split as the two reads hear them: too few windows to place anything, then the rest.
 const part=(from:number,to?:number)=>{const windows=all.windows.slice(from,to);return {windows,onsets:all.onsets.filter((o:number)=>windows.some(([a,b]:number[])=>o>=a!&&o<=b!)),duration:all.duration};};
 it('reads the extra windows once when the short read cannot place the track',async()=>{
  // Sounds at a steady beat: they fit no line better than another.
  const thin={...part(0,3),onsets:part(0,3).windows.flatMap(([a]:number[])=>Array.from({length:6},(_,i)=>a!+1+i*2.7))};
  expect(trackDecided(reference(synced.map(t=>t+2.4)),thin)).toBe(false);
  const listen=vi.fn().mockResolvedValueOnce(thin).mockResolvedValueOnce(part(3)),s=service(synced.map(t=>t+2.4),listen,join(state,'more'));
  const before=(await s.reference(config(),hint,'series','tt1:1:13'))!;
  expect(s.checkTrack(config(),hint,'series','tt1:1:13')).toBe(true);
  await vi.waitFor(async()=>expect((await s.reference(config(),hint,'series','tt1:1:13'))?.voiceChecked).toBe('fixed'));
  expect(listen).toHaveBeenCalledTimes(2);
  expect(listen.mock.calls[1]![4].points).toHaveLength(12);
  expect((await s.reference(config(),hint,'series','tt1:1:13'))!.timeline[0]!-before.timeline[0]!).toBeCloseTo(-2.4,0);
 });
 it('reads the extra windows when the short read heard too little to report',async()=>{
  const listen=vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(all),s=service(synced.map(t=>t+2.4),listen,join(state,'silent'));
  await s.reference(config(),hint,'series','tt1:1:15');
  s.checkTrack(config(),hint,'series','tt1:1:15');
  await vi.waitFor(async()=>expect((await s.reference(config(),hint,'series','tt1:1:15'))?.voiceChecked).toBe('fixed'));
  expect(listen).toHaveBeenCalledTimes(2);
 });
 it('stores no answer when the host refused the reads that would have decided',async()=>{
  const {TimingError}=await import('../src/video-sync/diagnostics.js');
  const dir=join(state,'refused');
  let refuse=false;
  const listen=vi.fn(async(reader:{read(from:number,to:number):Promise<unknown>})=>{refuse=true;await reader.read(500000,500100).catch(()=>{});refuse=false;return null;});
  const s=new VideoTimingService({cacheDir:dir,waitMs:2000,backgroundSampling:false,
   findFiles:async()=>[{name:hint.filename,size,url:'https://cdn.torbox.app/track-video',source:'torbox'}],
   reader:()=>({read:async(from:number)=>{if(refuse)throw new TimingError('refused','rate_limited',true);return {bytes:from===0?head:tail,size,url:'https://cdn.torbox.app/track-video'};},close(){},bytesRead:131072}) as unknown as VideoReader,
   indexed:async()=>[track(tl('e9_wrong'))] as never,sample:async()=>null,speech:listen as never});
  await s.reference(config(),hint,'series','tt1:1:16');
  expect(s.checkTrack(config(),hint,'series','tt1:1:16')).toBe(true);
  await vi.waitFor(()=>expect(listen).toHaveBeenCalledTimes(2));
  await new Promise(r=>setTimeout(r,50));
  expect((await s.reference(config(),hint,'series','tt1:1:16'))?.voiceChecked).toBeUndefined();
  // After the pause (a restart forgets it) the check runs again.
  const later=service(tl('e9_wrong'),vi.fn(async()=>all),dir);
  await later.reference(config(),hint,'series','tt1:1:16');
  expect(later.checkTrack(config(),hint,'series','tt1:1:16')).toBe(true);
 });
 it('moves nothing when both reads together stay undecided, and does not read again',async()=>{
  const listen=vi.fn().mockResolvedValueOnce(part(0,3)).mockResolvedValue(null),s=service(tl('e9_wrong'),listen,join(state,'quiet'));
  const before=(await s.reference(config(),hint,'series','tt1:1:14'))!;
  s.checkTrack(config(),hint,'series','tt1:1:14');
  await vi.waitFor(async()=>expect((await s.reference(config(),hint,'series','tt1:1:14'))?.voiceChecked).toBe('ok'));
  expect((await s.reference(config(),hint,'series','tt1:1:14'))!.timeline).toEqual(before.timeline);
  expect(s.checkTrack(config(),hint,'series','tt1:1:14')).toBe(false);
  expect(listen).toHaveBeenCalledTimes(2);
 });
 it('keeps a track that is on the voices as it is',async()=>{
  const listen=vi.fn(async()=>all),s=service(synced,listen,join(state,'on'));
  const before=(await s.reference(config(),hint,'series','tt1:1:11'))!;
  expect(s.checkTrack(config(),hint,'series','tt1:1:11')).toBe(true);
  await vi.waitFor(async()=>expect((await s.reference(config(),hint,'series','tt1:1:11'))?.voiceChecked).toBe('ok'));
  expect((await s.reference(config(),hint,'series','tt1:1:11'))!.timeline).toEqual(before.timeline);
 });
 it('does nothing when audio sync is off or there is no track timing',async()=>{
  const listen=vi.fn(async()=>all),s=service(synced,listen,join(state,'none'));
  expect(s.checkTrack(config(),hint,'series','tt1:1:12')).toBe(false);
  await s.reference(config(),hint,'series','tt1:1:12');
  delete process.env.AUDIO_SYNC;
  expect(s.checkTrack(config(),hint,'series','tt1:1:12')).toBe(false);
  expect(listen).not.toHaveBeenCalled();
 });
});
