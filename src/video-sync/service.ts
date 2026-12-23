import { webdavConfig } from './webdav.js';
import { createHash } from 'node:crypto';
import type {CueInterval} from '../verify/groups.js';
import type { Config } from '../config.js';
import type { RequestExtras } from '../types.js';
import { WorkLimiter ,WorkQueueFullError} from '../work-limit.js';
import {embeddedLanguage,embeddedTrackRank} from './track-language.js';
import { VideoReader, videoHash } from './range.js';
import { readIndexedSubtitles, sampleClusterSubtitles } from './mkvcues.js';
const isMatroska=(b:Uint8Array)=>b[0]===0x1a&&b[1]===0x45&&b[2]===0xdf&&b[3]===0xa3;
import { sampleTimings,sampleTimingTracks,type SampleOptions,SAMPLE_MIN_ONSETS,SAMPLE_WINDOWS,SAMPLE_WINDOW_SECONDS,BACKGROUND_WINDOWS,BACKGROUND_WINDOW_SECONDS } from './probe.js';
import { findVideoFiles, matchesVideoSize, NZB_FILE_RATIO, sameName, type VideoSourceOptions,type VideoFile } from './sources.js';
import {TimingCache,timingCacheDir,timingKey,VIDEO_REFERENCE_CACHE_POLICY} from './cache.js';
import {join} from 'node:path';
import {TimingDiagnostics,timingFailure,retryTiming,type TimingFailure,type TimingDiagnostic,type TimingStage} from './diagnostics.js';
import {beforeDeadline} from '../search-readiness.js';
import {videoTimingDeadline} from '../playback-budget.js';
import {guessTorBoxFile,type GuessOptions,type VideoGuess} from './guess.js';
import {aioLogsConfig,clickedFile} from './aio-logs.js';
import {audioSync,audioMaxMb,audioDailyGb,audioOnly,homeServer,voiceGender} from '../runtime-settings.js';
import {sampleVoice} from './voice-pitch.js';
import type {VoiceTrack} from '../ai/voice.js';
import {sampleSpeech,AUDIO_DENSE_POINTS,AUDIO_DENSE_SECONDS,AUDIO_FIRST_POINTS,type SpeechReference} from './audio.js';
import {fitToSpeech} from '../verify/speech-timing.js';
/** `language` (normalized, e.g. en/ar) and `sdh` rank how far a track's timing is trusted; older cached references lack them. */
export interface VideoTimingTrack {timeline:number[];cues?:CueInterval[];language?:string;sdh?:boolean}
/** `trusted` only for TorBox-read references; only those may become shared (after a second account agrees) or publish shared syncs.
 *  `videoSize` is the read file's byte size. */
export interface VideoTimingReference extends VideoTimingTrack {alternatives?:VideoTimingTrack[];source:'embedded';method:'mkv-index'|'sampled'|'audio';bytesRead:number;trusted?:boolean;fingerprint?:string;videoSize?:number;
  /** method 'audio': where voices start in the windows heard (`timeline` holds the same voice starts). */
  speech?:SpeechReference;
  /** Video frame rate from the container (MKV DefaultDuration); narrows the rate ratios alignment tries. */
  fps?:number;
  /** method 'audio' read to check the file's own tracks (checkTrack): per track of the reference it checked (`checkedKey`),
   *  the rate and shift that put it on the voices, or null where it is on them or no fit is clear. */
  trackCheck?:Array<TrackFix|null>;checkedKey?:string;
  /** Never stored: the file's own tracks were checked against the voices, and moved onto them where they were off. */
  voiceChecked?:'fixed'|'ok'}
export interface TrackFix {offset:number;rate:number}
/** The tracks of a reference, as a track check names them. */
export const trackCheckKey=(reference:VideoTimingReference)=>timingKey(['track-check-v1',[reference,...reference.alternatives??[]].map(t=>t.timeline)]);
/** A track is moved only when the voices put it at least this far off, with a clear fit: some releases carry subtitles
 *  seconds off their own audio, and every subtitle timed by such a track follows it (the idea of BttrSubs' track check). */
export const TRACK_CHECK={minOffset:.5,minShare:.45,minMargin:.2,maxTracks:16,windowSeconds:20};
/** Voices with those of the extra windows added; marked dense either way, so those windows are read once. */
const mergeDense=(speech:SpeechReference,extra:SpeechReference|null):SpeechReference=>({...speech,dense:true,...(extra?.windows.length?{
  windows:[...speech.windows,...extra.windows].sort((a,b)=>a[0]-b[0]).slice(0,32),onsets:[...speech.onsets,...extra.onsets].sort((a,b)=>a-b).slice(0,5000)}:{})});
const clearFit=(timeline:number[],speech:SpeechReference)=>{
  const fit=fitToSpeech(timeline,speech);
  return fit&&fit.share>=TRACK_CHECK.minShare&&fit.share-fit.runnerUp>=TRACK_CHECK.minMargin?fit:null;
};
/** The voices say clearly where the main track belongs (on them or off). When not, the check reads more of the audio. */
export const trackDecided=(reference:VideoTimingReference,speech:SpeechReference)=>!!clearFit(reference.timeline,speech);
export function trackFixes(reference:VideoTimingReference,speech:SpeechReference):Array<TrackFix|null>{
  return [reference,...reference.alternatives??[]].slice(0,64).map((track,i)=>{
    if(i>=TRACK_CHECK.maxTracks)return null;
    const fit=clearFit(track.timeline,speech);
    if(!fit||fit.inPlace)return null;
    return Math.abs(fit.offset)>=TRACK_CHECK.minOffset||fit.rate!==1?{offset:fit.offset,rate:fit.rate}:null;
  });
}
/** The reference with each track moved by its fix: lines, and line spans where known. */
export function applyTrackFixes(reference:VideoTimingReference,fixes:Array<TrackFix|null>):VideoTimingReference{
  const at=(t:number,f:TrackFix)=>Math.round((t*f.rate+f.offset)*1000)/1000;
  const move=(track:VideoTimingTrack,fix:TrackFix|null|undefined):VideoTimingTrack=>!fix?track:{...track,timeline:track.timeline.map(t=>at(t,fix)).filter(t=>t>=0),
    ...(track.cues?{cues:track.cues.map(c=>({start:at(c.start,fix),end:at(c.end,fix)})).filter(c=>c.start>=0&&c.end>c.start)}:{})};
  const [main,...rest]=[reference,...reference.alternatives??[]].map((t,i)=>move(t,fixes[i]));
  return {...reference,...main!,...(reference.alternatives?{alternatives:rest}:{}),voiceChecked:'fixed'};
}
export interface VideoTimingOptions extends VideoSourceOptions {
  findFiles?:typeof findVideoFiles; reader?:(url:string,origins:string[])=>VideoReader;
  indexed?:typeof readIndexedSubtitles; sample?:typeof sampleTimings; speech?:typeof sampleSpeech; waitMs?:number; cacheDir?:string;
  /** Defaults to on unless VIDEO_BACKGROUND_SAMPLING=false. */
  backgroundSampling?:boolean;
  /** Test hook for the no-details TorBox guess. */
  guess?:typeof guessTorBoxFile;guessOptions?:GuessOptions;
  /** Test hook for the file name AIOStreams' log gives. */
  clicked?:typeof clickedFile;
  /** Background re-checks after a lookup found no file (see scheduleRecheck); [] turns them off. Off in tests unless set. */
  recheckDelaysMs?:number[];
}
/** A guess for one install and title is remembered this long, so switching files soon after is guessed again. */
export const GUESS_TTL_MS=90000;
/** No guess for one install and title: not asked TorBox again for this long. */
export const GUESS_EMPTY_MS=120000;
/** Looking for the file AIOStreams' log names. The subtitle list stops waiting on its own (server.ts); the lookup goes on for
 *  the next request or the subtitle's opening. 6 s cut off a 5,500-file account just before its link came (2026-12-23). */
export const CLICKED_LOOKUP_MS=15000;
/** Background sampling fills the shared cache for files too large to sample during playback. */
const envBytes=(name:string,fallback:number)=>{const value=Number(process.env[name]);return Number.isFinite(value)&&value>0?value:fallback;};
export const BACKGROUND_SAMPLING={
  maxBytes:envBytes('VIDEO_BACKGROUND_SAMPLE_MAX_BYTES',1024**3),
  dailyBytes:envBytes('VIDEO_BACKGROUND_SAMPLE_DAILY_BYTES',20*1024**3),
  deadlineMs:6*60000,probeTimeoutMs:120000,chunkBytes:4*1024*1024,queue:8,retryAfterMs:24*3600000,
};
/** A first audio pass that heard fewer voices than this is followed at once by the extra windows (densifyAudio). */
export const AUDIO_EAGER_DENSE_VOICES=160;
/** Audio sync (runtime-settings audioSync): reads a few audio windows of a video with no subtitle track, after the
 *  playback response; the next list or the download uses the stored result. Audio is interleaved with the video, so a
 *  30-second window costs about 30 seconds of the file's bitrate. */
export const AUDIO_SYNC={
  /** Per video and per day: the admin's Self-host tab, else AUDIO_SYNC_MAX_BYTES / AUDIO_SYNC_DAILY_BYTES. */
  maxBytes:()=>audioMaxMb()*1024**2,
  dailyBytes:()=>audioDailyGb()*1024**3,
  deadlineMs:4*60000,chunkBytes:2*1024*1024,queue:8,retryAfterMs:6*3600000,
};
/** Tries at the extra windows when the host refuses reads; after the last, what was heard is kept as final. */
export const DENSE_TRIES=3;
/** Wait before audio is read again after a failure: a rate limit (TorBox 429, about 5 minutes) passes soon. */
const audioPause=(error:unknown)=>{const f=timingFailure(error);return f.code==='rate_limited'?Math.min(AUDIO_SYNC.retryAfterMs,Math.max(10*60000,f.retryAfterMs??0)):AUDIO_SYNC.retryAfterMs;};
/** The reader, keeping the first temporary refusal: a window whose read was refused only counts as unheard in sampleSpeech. */
const watchReader=(reader:VideoReader)=>{
  const watch={refused:undefined as unknown,get remainingBytes(){return reader.remainingBytes;},read:async(...args:Parameters<VideoReader['read']>)=>{
    try{return await reader.read(...args);}catch(error){if(timingFailure(error).retryable)watch.refused??=error;throw error;}}};
  return watch;
};
/** Daily video bytes read through one installation's own stream addons or links. */
export const UNTRUSTED_DAILY_BYTES=envBytes('VIDEO_UNTRUSTED_DAILY_BYTES',2*1024**3);
/** Poll interval while waiting for the player to add the file to TorBox. Each poll lists the account (three to four API calls). */
export const DISCOVERY_POLL_MS=1000;
/** After a full empty poll, how long the same video is looked up once per request instead of polled. */
export const EMPTY_POLL_QUIET_MS=5*60000;
/** A file the player is adding (an uncached torrent, a TorBox download) or a slow stream addon is often found minutes after
 *  the subtitle request (prod 2026-12-08: the played file appeared in TorBox 4-11 min later; an AIOStreams answer took
 *  over the 10 s discovery budget). Look again in the background, with a longer budget for the stream addon, and keep
 *  the result for the next list or the subtitle download. */
export const RECHECK={delaysMs:[30_000,60_000,90_000,120_000],discoveryMs:20_000,maxChains:50};
/** SHA-256 of the same bytes the OpenSubtitles hash sums, which cannot be forged by adjusting a checksum. */
export const videoFingerprint=(size:number,head:Uint8Array,tail:Uint8Array)=>createHash('sha256').update(String(size)+':').update(head).update(tail).digest('hex');
/** Two timelines from the same video: nearly every cue of the longer one has a cue within this many seconds in the other. */
const AGREE_SECONDS=.05,AGREE_SHARE=.9;
function timelinesAgree(a:number[],b:number[]):boolean{
  if(Math.min(a.length,b.length)<50)return false;
  let j=0,matched=0;
  for(const t of a){while(j<b.length&&b[j]!<t-AGREE_SECONDS)j++;if(j<b.length&&Math.abs(b[j]!-t)<=AGREE_SECONDS)matched++;}
  return matched>=AGREE_SHARE*Math.max(a.length,b.length);
}
/** Same video when the main timeline of one matches the main or an alternative track of the other. */
export function referencesAgree(a:VideoTimingReference,b:VideoTimingReference):boolean{
  return [b,...(b.alternatives??[])].some(t=>timelinesAgree(a.timeline,t.timeline))||(a.alternatives??[]).some(t=>timelinesAgree(t.timeline,b.timeline));
}
/** TorBox accounts that read a video hash, each pointing at its own (scoped) reference. */
interface ReferenceCandidates {entries:Array<{account:string;size:number;key:string}>}
export const hasVideoConnection=(config:Config)=>!!(config.playbackVideo||config.torboxApiKey||config.premiumizeApiKey||config.streamAddons?.length||webdavConfig());
/** A file of the owner's AIOStreams WebDAV share is read with the owner's login (range.ts allows it for this reader only). */
export function webdavReader(file:VideoFile,reader:VideoReader):VideoReader{return file.source==='aiostreams-webdav'?reader.allowWebdav():reader;}
/** Holds packet times only. Credentials and signed media URLs never enter results or disk caches. */
export class VideoTimingService {
  private fingerprintPending=new Map<string,Promise<{extras:RequestExtras;reference:VideoTimingReference|null}>>();
  private fingerprints=new Map<string,{expires:number;extras:RequestExtras}>();
  private noGuess=new Map<string,number>();
  private discovered=new Map<string,{expires:number;files:VideoFile[]}>();
  /** Settled when a lookup's first full round (TorBox account, stream addons, fresh account) found no video:
   *  the playback response stops waiting there while polling goes on in the background for the next request. */
  private emptyRounds=new Map<string,{promise:Promise<void>;resolve:()=>void}>();
  private emptyRound(key:string){
    let round=this.emptyRounds.get(key);
    if(!round){let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});round={promise,resolve};this.emptyRounds.set(key,round);while(this.emptyRounds.size>300)this.emptyRounds.delete(this.emptyRounds.keys().next().value!);}
    return round;
  }
  private cache=new Map<string,{expires:number;value:VideoTimingReference|null;failure:TimingFailure}>();
  private pending=new Map<string,Promise<VideoTimingReference|null>>();
  private background:Array<()=>Promise<void>>=[];
  private backgroundKeys=new Set<string>();
  private backgroundFailures=new Map<string,number>();
  private backgroundRunning=false;
  private backgroundDay={day:'',bytes:0};
  private audio:Array<()=>Promise<void>>=[];
  private audioKeys=new Set<string>();
  /** Voice pitch per video and installation (voiceTrack), kept 24 h; a running read is shared. */
  private voices=new Map<string,{track:Promise<VoiceTrack|null>;expires:number}>();
  private audioFailures=new Map<string,number>();
  /** Extra windows the host refused: when a later play may ask for them again, and the tries so far (DENSE_TRIES). */
  private denseRetry=new Map<string,{at:number;tries:number}>();
  /** The file each audio timing was read from, so the extra windows (densifyAudio) read the same file. */
  private audioSources=new Map<string,{file:VideoFile;origins:string[];expires:number}>();
  private audioRunning=false;
  private audioDay={day:'',bytes:0};
  /** Bytes read today from untrusted sources, per connection scope. */
  private untrustedBytes=new Map<string,{day:string;bytes:number}>();
  private work=new WorkLimiter(10,8);
  private shared:TimingCache<VideoTimingReference>;
  private candidates:TimingCache<ReferenceCandidates>;
  private diagnostics:TimingDiagnostics;
  constructor(private options:VideoTimingOptions={}){
    const dir=options.cacheDir??timingCacheDir();
    this.diagnostics=new TimingDiagnostics(dir);
    this.shared=new TimingCache(dir?join(dir,'references'):undefined,(value:unknown):value is VideoTimingReference=>{
      const validTrack=(t:VideoTimingTrack)=>!!t&&Array.isArray(t.timeline)&&t.timeline.length>=SAMPLE_MIN_ONSETS&&t.timeline.length<=100000&&t.timeline.every(Number.isFinite)&&(t.cues===undefined||(Array.isArray(t.cues)&&t.cues.length<=100000&&t.cues.every(c=>!!c&&Number.isFinite(c.start)&&Number.isFinite(c.end)&&c.start>=0&&c.end>c.start)))&&(t.language===undefined||(typeof t.language==='string'&&t.language.length<=16))&&(t.sdh===undefined||typeof t.sdh==='boolean');
      const validSpeech=(s:SpeechReference|undefined)=>!!s&&Number.isFinite(s.duration)&&Array.isArray(s.windows)&&s.windows.length>=3&&s.windows.length<=32&&s.windows.every(w=>Array.isArray(w)&&w.length===2&&w.every(Number.isFinite)&&w[1]>w[0])&&Array.isArray(s.onsets)&&s.onsets.length>=12&&s.onsets.length<=5000&&s.onsets.every(Number.isFinite);
      const v=value as VideoTimingReference;return !!v&&v.source==='embedded'&&(v.trusted===undefined||typeof v.trusted==='boolean')&&(v.fps===undefined||(typeof v.fps==='number'&&v.fps>=1&&v.fps<=300))&&(v.fingerprint===undefined||(typeof v.fingerprint==='string'&&/^[a-f0-9]{64}$/.test(v.fingerprint)))&&(v.videoSize===undefined||(Number.isSafeInteger(v.videoSize)&&v.videoSize>0))&&(v.method==='audio'?validSpeech(v.speech)&&Array.isArray(v.timeline)&&v.timeline.length<=5000&&v.timeline.every(Number.isFinite)&&v.alternatives===undefined:['mkv-index','sampled'].includes(v.method)&&validTrack(v)&&v.speech===undefined)&&Number.isFinite(v.bytesRead)&&(v.alternatives===undefined||(Array.isArray(v.alternatives)&&v.alternatives.length<=63&&v.alternatives.every(validTrack)&&[v,...v.alternatives].reduce((sum,t)=>sum+t.timeline.length,0)<=100000))&&(v.trackCheck===undefined||(v.method==='audio'&&Array.isArray(v.trackCheck)&&v.trackCheck.length<=64&&v.trackCheck.every(f=>f===null||(!!f&&Number.isFinite(f.offset)&&Math.abs(f.offset)<=300&&Number.isFinite(f.rate)&&f.rate>.9&&f.rate<1.1))&&typeof v.checkedKey==='string'&&/^[a-f0-9]{64}$/.test(v.checkedKey)))&&v.voiceChecked===undefined;
    },VIDEO_REFERENCE_CACHE_POLICY);
    this.candidates=new TimingCache(dir?join(dir,'reference-candidates'):undefined,(value:unknown):value is ReferenceCandidates=>{
      const v=value as ReferenceCandidates;return !!v&&Array.isArray(v.entries)&&v.entries.length<=8&&v.entries.every(e=>!!e&&/^[a-f0-9]{64}$/.test(e.account)&&/^[a-f0-9]{64}$/.test(e.key)&&Number.isSafeInteger(e.size)&&e.size>0);
    },VIDEO_REFERENCE_CACHE_POLICY);
  }
  private report(event:TimingDiagnostic):void{this.diagnostics.record(event);this.options.onDiagnostic?.(event);}
  private failed(key:string,failure:TimingFailure):void{
    // No video after a full discovery round is not retried within seconds (11k empty lookups in 72 h, 2026-11-19);
    // a title that stays empty after polling is left alone for the quiet period.
    const emptyTtl=failure.code==='no_candidates'&&!failure.retryable?(this.emptyDiscoveries.get(key)?EMPTY_POLL_QUIET_MS:60000):undefined;
    // A refused key or plan (401/403) does not come right within a minute: one install was refused 149 times a day per video (2026-12-08).
    const ttl=emptyTtl??(failure.status===401||failure.status===403?15*60000:failure.status===429?Math.max(30000,failure.retryAfterMs??0):failure.retryable?Math.max(2000,failure.retryAfterMs??0):60000);
    this.cache.set(key,{value:null,expires:Date.now()+ttl,failure});
    while(this.cache.size>300)this.cache.delete(this.cache.keys().next().value!);
  }
  /** Keep a temporary timing outage out of the normal subtitle-list cache. */
  retryDelayMs(config:Config,hint:RequestExtras,type:string,id:string):number|undefined{
    const hit=this.cache.get(this.key(config,hint,type,id));
    return hit?.failure.retryable?Math.max(0,hit.expires-Date.now()):undefined;
  }
  /** Videos a full poll did not find: later requests look once instead of polling ten seconds again
   *  (one episode polled 101 times in a day, eight TorBox list reads a poll, 2026-11-11). */
  private emptyPolls=new Map<string,number>();
  /** Lookups whose discovery finished at least one full round empty (not cut short by a deadline or an error);
   *  the value says whether the title was then in its quiet period. Their no_candidates is final, not retryable. */
  private emptyDiscoveries=new Map<string,boolean>();
  /** Connections whose stream addons answered only with non-TorBox (other debrid) links: polling cannot find a
   *  TorBox file there, so it is skipped for a while. Per connection scope. */
  private nonTorBox=new Map<string,number>();
  private noCandidates(key:string):TimingFailure{return {code:'no_candidates',retryable:!this.emptyDiscoveries.has(key)};}
  /** Per connection and title, not per file: switching streams of a title the account lacks re-polled up to 9 times in
   *  8 minutes (2026-11-13). A new file still gets one lookup; only the ten-second polling is skipped. */
  private titleKey(config:Config,type:string,id:string):string {return createHash('sha256').update(JSON.stringify(['empty-title',config.torboxApiKey,config.premiumizeApiKey,config.streamAddons,type,id])).digest('hex');}
  private async files(config:Config,hint:RequestExtras,type:string,id:string,budgetMs=10000):Promise<VideoFile[]>{
    const key=this.key(config,hint,type,id),cached=this.discovered.get(key);
    if(cached&&cached.expires>Date.now())return cached.files;
    const titleKey=this.titleKey(config,type,id),scope=this.scope(config);
    let quiet=(this.emptyPolls.get(titleKey)??0)>Date.now()||(this.nonTorBox.get(scope)??0)>Date.now();
    if(!hasVideoConnection(config)||(!hint.videoHash&&!hint.filename&&!config.playbackVideo))return [];
    this.emptyDiscoveries.delete(key);
    let completedRound=false;
    const started=Date.now();
    const deadline=Math.min(started+budgetMs,config.playbackDeadlineAt===undefined?Infinity:videoTimingDeadline(config.playbackDeadlineAt,config.maxResults,started,true)-2000);
    let attempt=0;
    while(Date.now()<deadline){
      attempt++;
      const listed=await beforeDeadline(retryTiming(()=>Date.now()>=deadline?Promise.resolve([]):(this.options.findFiles??findVideoFiles)(config,hint,type,id,{
        ...this.options,discoveryDeadlineAt:deadline,freshAccount:attempt>1,
        // Alternate TorBox-only refreshes with full lookups. Avoid two account
        // refreshes per poll, and do not rerun the addon on every empty scan.
        // The first round is TorBox only: a slow stream addon (5 s, 2026-11-20) must not hold back the fresh
        // account list that finds a torrent the play has just added.
        skipStreamLookup:!!config.torboxApiKey&&attempt%2===1,skipImmediateRefresh:attempt>1,
        onDiagnostic:event=>{
          // Every stream rejected as another debrid's link: no TorBox file will appear by polling.
          if(!config.torboxApiKey&&event.operation==='streams'&&(event.received??0)>0&&event.unsupportedRejected===event.received){
            this.nonTorBox.set(scope,Date.now()+EMPTY_POLL_QUIET_MS*6);while(this.nonTorBox.size>1000)this.nonTorBox.delete(this.nonTorBox.keys().next().value!);
            quiet=true;
          }
          this.report({...event,mediaId:id});
        },
      }),failure=>this.report({event:'video_timing_retry',stage:'discovery',mediaId:id,attempt,...failure})),deadline,()=>null);
      const files=listed??[];
      if(listed!==null)completedRound=true;
      if(files.length){
        this.emptyPolls.delete(titleKey);
        this.discovered.set(key,{expires:Date.now()+15000,files});
        while(this.discovered.size>100)this.discovered.delete(this.discovered.keys().next().value!);
        return files;
      }
      if(attempt===1)this.emptyRound(key).resolve();
      // A file the player is adding to TorBox right now appears within seconds;
      // every second of polling delay is a second less for alignment.
      if(quiet||Date.now()+DISCOVERY_POLL_MS>=deadline)break;
      this.report({event:'video_timing_retry',stage:'discovery',mediaId:id,attempt:attempt+1,code:'no_candidates',retryable:true,elapsedMs:Date.now()-started});
      await new Promise(resolve=>setTimeout(resolve,DISCOVERY_POLL_MS));
    }
    if(attempt>2){this.emptyPolls.set(titleKey,Date.now()+EMPTY_POLL_QUIET_MS);while(this.emptyPolls.size>1000)this.emptyPolls.delete(this.emptyPolls.keys().next().value!);}
    if(completedRound){this.emptyDiscoveries.set(key,quiet||(this.emptyPolls.get(titleKey)??0)>Date.now());while(this.emptyDiscoveries.size>1000)this.emptyDiscoveries.delete(this.emptyDiscoveries.keys().next().value!);}
    return [];
  }
  private reader(file:VideoFile,origins:string[],id:string,stage:()=>TimingStage,deadline=Infinity,maxBytes=32*1024*1024,maxTimeoutMs=45000):VideoReader{
    return this.options.reader?.(file.url,origins)??webdavReader(file,new VideoReader(file.url,origins,maxBytes,Math.max(1,Math.min(maxTimeoutMs,deadline-Date.now())),file.source==='torbox'||file.source==='premiumize'||file.source==='realdebrid'||file.source==='alldebrid'?[new URL(file.url).origin]:[],event=>this.report({...event,stage:stage(),mediaId:id,source:file.source}),file.source==='aiostreams-usenet'||file.source==='aiostreams-debrid'&&!file.proxy?[new URL(file.url).origin]:[],
      (file.source==='realdebrid'||file.source==='alldebrid')&&homeServer(),file.source==='aiostreams-debrid'&&file.proxy?[new URL(file.url).origin]:[]));
  }
  /** Shared across installations. The video hash can be forged, so one TorBox account's read never fills it alone:
   *  a reference is kept for its own connections first and shared once a second account's read of the same hash and
   *  size agrees (v5 drops v4 entries, which a single install wrote). */
  private sharedKey(hint:RequestExtras){return timingKey(['verified-video-v5-corroborated',hint.videoHash?.toLowerCase()]);}
  private candidateKey(hint:RequestExtras){return timingKey(['video-reference-candidates-v1',hint.videoHash?.toLowerCase()]);}
  /** Keep a fresh reference for its own connections; a TorBox read also counts toward sharing it. */
  private keep(config:Config,hint:RequestExtras,reference:VideoTimingReference){
    const scoped=this.scopedKey(config,hint);this.shared.set(scoped,reference);
    const size=reference.videoSize;
    if(reference.trusted!==true||!config.torboxApiKey||!hint.videoHash||!size)return;
    const sharedKey=this.sharedKey(hint);if(this.shared.get(sharedKey))return;
    const account=createHash('sha256').update(JSON.stringify(['video-timing-account',config.torboxApiKey])).digest('hex');
    const listKey=this.candidateKey(hint),entries=this.candidates.get(listKey)?.entries??[];
    for(const entry of entries){
      if(entry.account===account||entry.size!==size)continue;
      const theirs=this.shared.get(entry.key);
      if(theirs?.trusted===true&&theirs.videoSize===size&&referencesAgree(theirs,reference)){
        this.shared.set(sharedKey,reference);this.candidates.delete(listKey);
        console.log(JSON.stringify({event:'video_timing_reference_shared',accounts:2}));return;
      }
    }
    this.candidates.set(listKey,{entries:[...entries.filter(e=>e.account!==account),{account,size,key:scoped}].slice(-8)});
  }
  /** The installation's own video connections: references read through them are visible only to the same connections. */
  private scope(config:Config){return createHash('sha256').update(JSON.stringify(['video-scope',config.torboxApiKey??null,...(config.premiumizeApiKey?[config.premiumizeApiKey]:[]),config.streamAddons??[],config.playbackVideo?.url?new URL(config.playbackVideo.url).origin:null])).digest('hex');}
  private scopedKey(config:Config,hint:RequestExtras){return timingKey(['scoped-video-v1-tracks',this.scope(config),hint.videoHash?.toLowerCase()]);}
  private stored(config:Config,hint:RequestExtras){
    // Audio-only test: only this install's own audio timing counts; timings from subtitle tracks are passed over.
    const audio=this.shared.get(this.audioKey(config,hint));
    if(audioOnly())return audio?.method==='audio'?audio:undefined;
    const embedded=this.storedEmbedded(config,hint);
    return embedded?this.voiceChecked(embedded,audio):audio;
  }
  /** The timing read from the file's own subtitle tracks (shared or this installation's), as stored. */
  private storedEmbedded(config:Config,hint:RequestExtras):VideoTimingReference|undefined{
    const shared=this.shared.get(this.sharedKey(hint));
    if(shared&&!(hint.videoSize&&shared.videoSize&&!matchesVideoSize(shared.videoSize,hint.videoSize)))return shared;
    const own=this.shared.get(this.scopedKey(config,hint));
    return own?.method==='audio'?undefined:own;
  }
  private fixedRefs=new Map<string,VideoTimingReference>();
  /** The file's tracks as this installation's track check found them against the voices (checkTrack). */
  private voiceChecked(reference:VideoTimingReference,audio:VideoTimingReference|undefined):VideoTimingReference{
    if(audio?.method!=='audio'||!audio.trackCheck||!audio.checkedKey)return reference;
    const key=trackCheckKey(reference);if(audio.checkedKey!==key)return reference;
    const memo=timingKey([key,audio.trackCheck]),hit=this.fixedRefs.get(memo);if(hit)return hit;
    const fixed:VideoTimingReference=audio.trackCheck.some(Boolean)?applyTrackFixes(reference,audio.trackCheck):{...reference,voiceChecked:'ok'};
    this.fixedRefs.set(memo,fixed);while(this.fixedRefs.size>200)this.fixedRefs.delete(this.fixedRefs.keys().next().value!);
    return fixed;
  }
  /** Audio timing has its own slot, so an audio-only test never replaces a timing read from the file's subtitle tracks. */
  private audioKey(config:Config,hint:RequestExtras){return timingKey(['audio-timing-v1',this.scopedKey(config,hint)]);}
  private untrustedLeft(config:Config){const day=new Date().toISOString().slice(0,10),row=this.untrustedBytes.get(this.scope(config));return UNTRUSTED_DAILY_BYTES-(row?.day===day?row.bytes:0);}
  private chargeUntrusted(config:Config,bytes:number){
    const day=new Date().toISOString().slice(0,10),key=this.scope(config),row=this.untrustedBytes.get(key);
    this.untrustedBytes.delete(key);this.untrustedBytes.set(key,{day,bytes:(row?.day===day?row.bytes:0)+bytes});
    while(this.untrustedBytes.size>5000)this.untrustedBytes.delete(this.untrustedBytes.keys().next().value!);
  }
  private key(config:Config,hint:RequestExtras,type:string,id:string):string {
    return createHash('sha256').update(JSON.stringify([config.torboxApiKey,...(config.premiumizeApiKey?[config.premiumizeApiKey]:[]),config.streamAddons,config.playbackVideo?.url,hint.videoHash,hint.videoSize,hint.filename,type,id,...(hint.clickedFile&&!hint.videoHash?[hint.clickedFile]:[])])).digest('hex');
  }
  peek(config:Config,hint:RequestExtras,type:string,id:string):VideoTimingReference|null {
    if(!config.verify||!config.autoShift||!hint.videoHash||!/^[0-9a-f]{16}$/i.test(hint.videoHash))return null;
    const stored=this.stored(config,hint);if(stored)return stored;
    const hit=this.cache.get(this.key(config,hint,type,id));return hit&&hit.expires>Date.now()?hit.value:null;
  }
  /** Read only previously fingerprinted timing; a filename alone never vouches for a video. */
  cached(config:Config,hint:RequestExtras,type:string,id:string):{extras:RequestExtras;reference:VideoTimingReference;status:'ready'}|null {
    if(!config.verify||!config.autoShift)return null;
    let extras=hint;
    if(!extras.videoHash){
      const hit=this.fingerprints.get(this.key(config,hint,type,id));
      if(hit&&hit.expires>Date.now())extras={...hint,...hit.extras};
    }
    const reference=this.peek(config,extras,type,id);
    if(reference)this.resumeDense(config,extras,type,id,reference);
    return reference?{extras,reference,status:'ready'}:null;
  }
  async reference(config:Config,hint:RequestExtras,type:string,id:string):Promise<VideoTimingReference|null> {
    if(!config.verify||!config.autoShift||!hint.videoHash||!/^[0-9a-f]{16}$/i.test(hint.videoHash))return null;
    const key=this.key(config,hint,type,id);
    const stored=this.stored(config,hint);if(stored){this.resumeDense(config,hint,type,id,stored);return stored;}
    if(!hasVideoConnection(config))return null;
    const hit=this.cache.get(key);if(hit&&hit.expires>Date.now())return hit.value;
    // Work is shared only between requests whose results may be shared.
    const pendingKey=this.scopedKey(config,hint);
    let task=this.pending.get(pendingKey);
    if(!task){
      const deadline=Date.now()+60000;
      task=this.work.run(()=>this.build(config,hint,type,id,deadline),{deadline}).catch(error=>{
        const failure=timingFailure(error);this.report({event:'video_timing_failure',stage:'probe',mediaId:id,...failure});return {reference:null,failure};
      }).then(result=>{
        if(result.reference){this.keep(config,hint,result.reference);this.cache.delete(key);}
        else{const failure=result.failure??{code:'no_usable_tracks',retryable:false};this.failed(key,failure);if(failure.code==='no_candidates'||failure.code==='timeout')this.scheduleRecheck(config,hint,type,id);}
        return result.reference;
      }).finally(()=>this.pending.delete(pendingKey));this.pending.set(pendingKey,task);
    }
    let timer:ReturnType<typeof setTimeout>|undefined;
    // A slow sparse-file probe can finish in the background and serve the next player retry.
    try{return await Promise.race([task,new Promise<null>(resolve=>{timer=setTimeout(()=>resolve(null),this.options.waitMs??20000);})]);}
    finally{if(timer)clearTimeout(timer);}
  }
  private rechecks=new Set<string>();
  /** Look for the played file again after the request (RECHECK): a found file is read and kept like a live result. */
  private scheduleRecheck(config:Config,hint:RequestExtras,type:string,id:string):void{
    const delays=this.options.recheckDelaysMs??(process.env.VITEST?[]:RECHECK.delaysMs);
    const scoped=this.scopedKey(config,hint);
    if(!delays.length||this.rechecks.has(scoped)||this.rechecks.size>=RECHECK.maxChains)return;
    this.rechecks.add(scoped);
    // In the background there is no playback deadline: discovery gets RECHECK.discoveryMs, the stream addon included.
    const background:Config={...config,playbackDeadlineAt:undefined};
    void (async()=>{
      try{
        for(const [index,delay] of delays.entries()){
          await new Promise(done=>{const timer=setTimeout(done,delay);timer.unref?.();});
          if(this.stored(config,hint))return;
          const deadline=Date.now()+60000;
          const result=await this.work.run(()=>this.build(background,hint,type,id,deadline,RECHECK.discoveryMs),{deadline})
            .catch(error=>({reference:null,failure:error instanceof WorkQueueFullError?{code:'queue_full',retryable:true}:timingFailure(error)} as {reference:VideoTimingReference|null;failure?:TimingFailure}));
          this.report({event:'video_timing_discovery',stage:'discovery',operation:'recheck',mediaId:id,attempt:index+1,candidates:result.reference?1:0,background:true});
          if(result.reference){this.keep(config,hint,result.reference);this.cache.delete(this.key(config,hint,type,id));return;}
          // The file was found but cannot be read (another host, no subtitle track): looking again changes nothing.
          if(result.failure&&result.failure.code!=='no_candidates'&&result.failure.code!=='timeout'&&result.failure.code!=='queue_full')return;
        }
      }catch{/* A background look must never disturb playback. */}
      finally{this.rechecks.delete(scoped);}
    })();
  }
  /** Self-host: the file clicked in the owner's AIOStreams (its log names it), found through the install's own connections.
   *  Only for a personal install link, as for the played file (server.ts, aioPlayedFile). */
  private async guessClicked(config:Config,hint:RequestExtras,type:string,id:string){
    if(!config.installOwner||!hasVideoConnection(config)||(!hint.clickedFile&&!this.options.clicked&&!aioLogsConfig()))return null;
    const filename=hint.clickedFile??await (this.options.clicked??clickedFile)(type,id);if(!filename)return null;
    const file=(await this.files(config,{...hint,filename},type,id,CLICKED_LOOKUP_MS))[0];
    return file?{file,kind:'log' as const,candidates:1}:null;
  }
  /** The file AIOStreams' log names, else the TorBox guess; both are looked for at once. */
  private async guessFile(config:Config,hint:RequestExtras,type:string,id:string):Promise<{file:VideoFile;kind:VideoGuess;candidates:number}|null>{
    const torbox=this.guessTorBox(config,hint,type,id);
    const clicked=await this.guessClicked(config,hint,type,id).catch(error=>{
      this.report({event:'video_timing_failure',stage:'discovery',mediaId:id,operation:'guess_log',...timingFailure(error)});return null;});
    return clicked??await torbox;
  }
  /** One guess per install and title at a time; an empty answer is remembered briefly so retries do not list TorBox again. */
  private async guessTorBox(config:Config,hint:RequestExtras,type:string,id:string){
    if(!config.torboxApiKey)return null;
    const memo=createHash('sha256').update(JSON.stringify(['guess',config.torboxApiKey,hint.videoSize??null,type,id])).digest('hex');
    if((this.noGuess.get(memo)??0)>Date.now())return null;
    const deadlineAt=Date.now()+Math.max(2000,(this.options.waitMs??20000)-4000);
    const found=await (this.options.guess??guessTorBoxFile)(config,hint,type,id,{deadlineAt,...this.options.guessOptions,...(this.options.fetch?{fetch:this.options.fetch}:{})}).catch(error=>{
      this.report({event:'video_timing_failure',stage:'discovery',mediaId:id,source:'torbox',operation:'guess',...timingFailure(error)});return null;});
    if(!found){this.noGuess.set(memo,Date.now()+GUESS_EMPTY_MS);while(this.noGuess.size>2000)this.noGuess.delete(this.noGuess.keys().next().value!);}
    return found;
  }
  /** Resolve clients that initially supply filename/size without moviehash. */
  async prepare(config:Config,hint:RequestExtras,type:string,id:string):Promise<{extras:RequestExtras;reference:VideoTimingReference|null;status:'ready'|'unavailable'|'timeout'}> {
    if(!config.verify||!config.autoShift)return {extras:hint,reference:null,status:'unavailable'};
    const cached=this.cached(config,hint,type,id);if(cached)return cached;
    const started=Date.now(),waitMs=this.options.waitMs??20000;
    const key=this.key(config,hint,type,id);
    const failed=this.cache.get(key);if(failed&&failed.expires>Date.now())return {extras:hint,reference:null,status:'unavailable'};
    let task=this.fingerprintPending.get(key);
    if(!task){
      task=(async()=>{
        let extras={...hint};
        if(!extras.videoHash){
          const hit=this.fingerprints.get(key);
          if(hit&&hit.expires>Date.now())extras={...extras,...hit.extras};
          else {
            let guessed:Awaited<ReturnType<typeof guessTorBoxFile>>=null;
            if(!hint.filename&&!config.playbackVideo){
              // The app named no file: guess it from AIOStreams' log or the TorBox account (guess.ts), or give up.
              guessed=await this.guessFile(config,hint,type,id);
              if(!guessed)this.emptyRound(key).resolve();
              if(!guessed)return {extras,reference:null};
            }else if(!hasVideoConnection(config))return {extras,reference:null};
            const files=guessed?[guessed.file]:await this.files(config,hint,type,id);
            for(const file of files){
              // Size alone cannot identify a video when the player omitted its hash (a guess is fingerprinted and marked as one).
              const basename=(name:string)=>name.replace(/\\/g,'/').split('/').at(-1)?.toLowerCase();
              // AIOStreams reports the NZB's size for Usenet rows, not the served file's: the file was already matched by link, library or row name and size.
              const nzbSize=file.source==='aiostreams-usenet'||file.source==='aiostreams-webdav'||file.nzb===true;
              if(!guessed&&nzbSize&&!config.playbackVideo&&hint.filename&&!sameName(file.name,hint.filename))console.log(JSON.stringify({event:'video_timing_name_differs',mediaId:id,source:file.source}));
              if(!guessed&&((!config.playbackVideo&&(!hint.filename||(nzbSize?!sameName(file.name,hint.filename):basename(file.name)!==basename(hint.filename))))||(!nzbSize&&hint.videoSize&&file.size>0&&!matchesVideoSize(file.size,hint.videoSize))))continue;
              const origins=(config.streamAddons??[]).map(url=>new URL(url).origin);
              const reader=this.reader(file,origins,id,()=>'fingerprint');
              try{
                const head=await reader.read(0,65535),tail=await reader.read(head.size-65536,head.size-1,head.url);
                if(file.confirmSize!==undefined&&!(head.size>=file.confirmSize*NZB_FILE_RATIO.min&&head.size<=file.confirmSize*NZB_FILE_RATIO.max)){console.log(JSON.stringify({event:'video_timing_size_differs',mediaId:id,source:file.source,ratio:Math.round(head.size/file.confirmSize*1000)/1000,confirm:false}));continue;}
                if(hint.videoSize&&!matchesVideoSize(head.size,hint.videoSize)){
                  if(!nzbSize){console.log(JSON.stringify({event:'video_timing_size_differs',mediaId:id,source:file.source,ratio:Math.round(head.size/hint.videoSize*1000)/1000}));continue;}
                  // fileExact: the served file has exactly AIOStreams' own file size (streamData.size); undefined when it sent none.
                  console.log(JSON.stringify({event:'video_timing_size_differs',mediaId:id,source:file.source,ratio:Math.round(head.size/hint.videoSize*1000)/1000,kept:true,fileExact:file.fileSize?head.size===file.fileSize:undefined}));
                }
                extras={...extras,...(!extras.filename&&file.name?{filename:file.name}:{}),videoSize:head.size,videoHash:videoHash(head.size,head.bytes,tail.bytes),...(guessed?{videoGuess:guessed.kind}:{})};
                if(guessed)this.report({event:'video_timing_guess',stage:'fingerprint',mediaId:id,source:guessed.file.source,guess:guessed.kind,candidates:guessed.candidates});
                // Carry the discovered URL into timing extraction after hashing.
                this.discovered.set(this.key(config,extras,type,id),{expires:Date.now()+15000,files:[file]});
                this.fingerprints.set(key,{expires:Date.now()+(guessed?GUESS_TTL_MS:600000),extras});
                while(this.fingerprints.size>300)this.fingerprints.delete(this.fingerprints.keys().next().value!);
                break;
              }catch(error){const failure=timingFailure(error);this.failed(key,failure);this.report({event:'video_timing_failure',stage:'fingerprint',mediaId:id,source:file.source,...failure});}finally{reader.close();}
            }
          }
        }
        if(!extras.videoHash){const failure=this.noCandidates(key);this.failed(key,failure);this.report({event:'video_timing_failure',stage:'fingerprint',mediaId:id,...failure});return {extras,reference:null};}
        return {extras,reference:await this.reference(config,extras,type,id)};
      })().catch(error=>{const failure=timingFailure(error);this.failed(key,failure);this.report({event:'video_timing_failure',stage:'fingerprint',mediaId:id,...failure});return {extras:hint,reference:null};}).finally(()=>{this.fingerprintPending.delete(key);this.emptyRounds.delete(key);});
      this.fingerprintPending.set(key,task);
    }
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{
      const empty=this.emptyRound(key).promise.then(()=>'empty' as const);
      const result=await Promise.race([task,empty,new Promise<null>(resolve=>{timer=setTimeout(()=>resolve(null),waitMs);})]);
      if(result==='empty')return {extras:hint,reference:null,status:'unavailable'};
      if(!result)return {extras:hint,reference:null,status:'timeout'};
      return {...result,status:result.reference?'ready':Date.now()-started>=waitMs-10?'timeout':'unavailable'};
    }finally{if(timer)clearTimeout(timer);}
  }
  private async build(config:Config,hint:RequestExtras,type:string,id:string,deadline:number,budgetMs?:number):Promise<{reference:VideoTimingReference|null;failure?:TimingFailure}> {
    const started=Date.now();
    let files=await beforeDeadline(this.files(config,hint,type,id,budgetMs),deadline,()=>[]);
    if(Date.now()>=deadline)return {reference:null,failure:{code:'timeout',retryable:true}};
    let failure:TimingFailure=files.length?{code:'no_usable_tracks',retryable:false}:this.noCandidates(this.key(config,hint,type,id));
    const origins=(config.streamAddons??[]).map(url=>new URL(url).origin);
    for(let phase=0;phase<2;phase++){
    for(const file of files){
      if(Date.now()>=deadline)return {reference:null,failure:{code:'timeout',retryable:true}};
      const trusted=file.source==='torbox'||file.source==='premiumize'||file.source==='realdebrid'||file.source==='alldebrid';
      if(!trusted&&this.untrustedLeft(config)<=0){failure={code:'read_budget',retryable:false};this.report({event:'video_timing_failure',stage:'head',mediaId:id,source:file.source,...failure});continue;}
      let stage:TimingStage='head';
      const reader=this.reader(file,origins,id,()=>stage,deadline,trusted?undefined:Math.max(1,Math.min(32*1024*1024,this.untrustedLeft(config))));
      try{
        const head=await reader.read(0,65535);
        stage='tail';const tail=await reader.read(head.size-65536,head.size-1,head.url);
        const provenance={trusted,fingerprint:videoFingerprint(head.size,head.bytes,tail.bytes),videoSize:head.size};
        if(videoHash(head.size,head.bytes,tail.bytes)!==hint.videoHash!.toLowerCase()){
          failure={code:'hash_mismatch',retryable:false};this.report({event:'video_timing_failure',stage:'fingerprint',mediaId:id,source:file.source,...failure});continue;
        }
        // Audio-only test: no subtitle track is read; the voices are heard instead.
        if(audioOnly()){if(this.scheduleAudio(config,file,origins,hint,type,id)){failure={code:'audio_pending',retryable:true,retryAfterMs:AUDIO_SYNC.deadlineMs};}continue;}
        stage='index';
        const tracks=await (this.options.indexed??readIndexedSubtitles)(head.url,reader).catch(error=>{failure=timingFailure(error);this.report({event:'video_timing_failure',stage:'index',mediaId:id,source:file.source,...failure});return null;});
        const usable=(tracks??[]).filter(t=>!t.forced&&!/signs|songs|karaoke|forced/i.test(t.name||'')&&t.cues.length>=50);
        const language=(s:string|undefined)=>{const rank=['en','ar'].indexOf(embeddedLanguage(s));return rank<0?9:rank;};
        usable.sort((a,b)=>Number(/PGS|VOBSUB/.test(a.codec))-Number(/PGS|VOBSUB/.test(b.codec))||language(a.language)-language(b.language)||embeddedTrackRank(a.language,undefined,a.name)-embeddedTrackRank(b.language,undefined,b.name));
        const references:VideoTimingTrack[]=[],seen=new Set<string>();let totalCues=0;
        for(const track of usable){
          const timeline=[...new Set(track.cues.map(c=>c.start/1000).filter(Number.isFinite))].sort((a,b)=>a-b);
          const duration=track.durationSeconds;
          if(timeline.length<50||timeline.at(-1)!-timeline[0]!<120||(duration&&timeline.at(-1)!-timeline[0]!<duration*.6))continue;
          const reference:VideoTimingTrack={timeline,language:embeddedLanguage(track.language),...(/\b(?:sdh|cc|hoh|hearing)\b/i.test(track.name||'')?{sdh:true}:{}),...(track.durationsKnown?{cues:track.cues.map(c=>({start:c.start/1000,end:c.end/1000})).filter(c=>c.start>=0&&c.end>c.start)}:{})};
          const identity=timingKey(reference);if(seen.has(identity))continue;
          if(references.length>=64||totalCues+timeline.length>100000)continue;
          seen.add(identity);references.push(reference);totalCues+=timeline.length;
        }
        if(references.length){
          this.report({event:'video_timing_ready',stage:'index',mediaId:id,source:file.source,cues:totalCues,bytes:reader.bytesRead,elapsedMs:Date.now()-started});
          const fps=usable.find(t=>t.fps)?.fps;
          return {reference:{...references[0]!,...(references.length>1?{alternatives:references.slice(1)}:{}),source:'embedded',method:'mkv-index',bytesRead:reader.bytesRead,...provenance,...(fps?{fps}:{})}};
        }
        if(Date.now()>=deadline)return {reference:null,failure:{code:'timeout',retryable:true}};
        stage='sample';
        let skipped:number|undefined;
        // Unindexed high-bitrate files cannot fit six sample windows in this
        // request's budget; stop now and let a background read fill the cache.
        const budget:SampleOptions=typeof reader.remainingBytes==='number'?{budgetBytes:reader.remainingBytes,onBudget:estimate=>{skipped=estimate;}}:{};
        const sampled=this.options.sample?await this.options.sample(reader,head.url,head.size,deadline,budget).then(t=>t?[t]:null):await sampleTimingTracks(reader,head.url,head.size,deadline,budget);
        if(skipped!==undefined){
          failure={code:'sample_budget',retryable:false};
          this.report({event:'video_timing_failure',stage:'sample',mediaId:id,source:file.source,code:failure.code,retryable:false,bytes:reader.bytesRead,elapsedMs:Date.now()-started});
          if(trusted||file.source==='aiostreams-webdav')this.scheduleBackground(config,file,origins,hint,id,skipped);
          continue;
        }
        const sampledTracks=(sampled??[]).filter(t=>t.length>=SAMPLE_MIN_ONSETS);
        if(sampledTracks.length){this.report({event:'video_timing_ready',stage:'sample',mediaId:id,source:file.source,cues:sampledTracks.reduce((n,t)=>n+t.length,0),bytes:reader.bytesRead,elapsedMs:Date.now()-started});return {reference:{timeline:sampledTracks[0]!,...(sampledTracks.length>1?{alternatives:sampledTracks.slice(1).map(timeline=>({timeline}))}:{}),source:'embedded',method:'sampled',bytesRead:reader.bytesRead,...provenance}};}
        // No subtitle track to time by: listen to the voices instead, after this response (audio sync, if on).
        if(this.scheduleAudio(config,file,origins,hint,type,id)){failure={code:'audio_pending',retryable:true,retryAfterMs:AUDIO_SYNC.deadlineMs};continue;}
      }catch(error){failure=timingFailure(error);this.report({event:'video_timing_failure',stage,mediaId:id,source:file.source,elapsedMs:Date.now()-started,bytes:reader.bytesRead,...failure});}
      finally{reader.close();if(!trusted)this.chargeUntrusted(config,reader.bytesRead);}
    }
    if(phase===0&&files.length&&files.every(file=>file.source==='torbox')&&config.streamAddons?.length&&Date.now()<deadline)files=await beforeDeadline(this.files({...config,torboxApiKey:undefined},hint,type,id,budgetMs),deadline,()=>[]);
    else break;
    }
    this.report({event:'video_timing_failure',stage:'probe',mediaId:id,elapsedMs:Date.now()-started,...failure});
    this.discovered.delete(this.key(config,hint,type,id));
    return {reference:null,failure};
  }
  /** TorBox files only: a background read fills this connection's cache and counts toward sharing it (see keep). */
  private scheduleBackground(config:Config,file:VideoFile,origins:string[],hint:RequestExtras,id:string,estimate:number):void{
    if(file.source!=='torbox'&&file.source!=='aiostreams-webdav'||!(this.options.backgroundSampling??process.env.VIDEO_BACKGROUND_SAMPLING!=='false')||!hint.videoHash)return;
    const key=this.scopedKey(config,hint),now=Date.now(),skip=(code:TimingFailure['code'])=>this.report({event:'video_timing_failure',stage:'sample',mediaId:id,source:file.source,code,retryable:false,bytes:estimate,background:true});
    if(this.stored(config,hint)||this.backgroundKeys.has(key))return;
    if((this.backgroundFailures.get(key)??0)>now)return;
    // The request's estimate is for 6 × 20 s; the background reads up to 8 × 45 s, shortened to fit its byte limit.
    const perSecond=estimate/(SAMPLE_WINDOWS*SAMPLE_WINDOW_SECONDS);
    const windowSeconds=Math.max(SAMPLE_WINDOW_SECONDS,Math.min(BACKGROUND_WINDOW_SECONDS,Math.floor(BACKGROUND_SAMPLING.maxBytes/1.5/(perSecond*BACKGROUND_WINDOWS))));
    if(windowSeconds>SAMPLE_WINDOW_SECONDS)estimate=Math.ceil(perSecond*BACKGROUND_WINDOWS*windowSeconds);
    if(estimate>BACKGROUND_SAMPLING.maxBytes){this.backgroundFailures.set(key,now+BACKGROUND_SAMPLING.retryAfterMs);return skip('read_budget');}
    if(this.background.length>=BACKGROUND_SAMPLING.queue)return skip('queue_full');
    this.backgroundKeys.add(key);
    this.background.push(async()=>{
      const day=new Date().toISOString().slice(0,10);if(this.backgroundDay.day!==day)this.backgroundDay={day,bytes:0};
      if(this.backgroundDay.bytes+estimate>BACKGROUND_SAMPLING.dailyBytes){skip('read_budget');return;}
      const started=Date.now(),deadline=started+BACKGROUND_SAMPLING.deadlineMs;
      const reader=this.reader(file,origins,id,()=>'sample',deadline,Math.min(BACKGROUND_SAMPLING.maxBytes,Math.ceil(estimate*1.5)),BACKGROUND_SAMPLING.deadlineMs);
      try{
        const head=await reader.read(0,65535),tail=await reader.read(head.size-65536,head.size-1,head.url);
        if(videoHash(head.size,head.bytes,tail.bytes)!==hint.videoHash!.toLowerCase())throw Object.assign(new Error('hash mismatch'),{code:'hash_mismatch'});
        const options:SampleOptions={chunkBytes:BACKGROUND_SAMPLING.chunkBytes,probeTimeoutMs:BACKGROUND_SAMPLING.probeTimeoutMs,capWindows:true,...(windowSeconds>SAMPLE_WINDOW_SECONDS?{windows:BACKGROUND_WINDOWS,windowSeconds}:{})};
        // Matroska: block times straight from clusters at byte positions (ffprobe reads linearly when the index is sparse).
        const clusters=!this.options.sample&&isMatroska(head.bytes)?await sampleClusterSubtitles(head.url,reader,{windows:options.windows??SAMPLE_WINDOWS,windowSeconds:options.windowSeconds??SAMPLE_WINDOW_SECONDS,deadlineAt:deadline,minOnsets:SAMPLE_MIN_ONSETS}).catch(()=>null):null;
        const tracks=(clusters?.length?clusters:(this.options.sample?await this.options.sample(reader,head.url,head.size,deadline,options).then(t=>t?[t]:null):await sampleTimingTracks(reader,head.url,head.size,deadline,options))??[]).filter(t=>t.length>=SAMPLE_MIN_ONSETS);
        if(!tracks.length)throw Object.assign(new Error('no usable tracks'),{code:'no_usable_tracks'});
        this.keep(config,hint,{timeline:tracks[0]!,...(tracks.length>1?{alternatives:tracks.slice(1).map(timeline=>({timeline}))}:{}),source:'embedded',method:'sampled',bytesRead:reader.bytesRead,trusted:file.source==='torbox',fingerprint:videoFingerprint(head.size,head.bytes,tail.bytes),videoSize:head.size});
        this.report({event:'video_timing_ready',stage:'sample',mediaId:id,source:file.source,cues:tracks.reduce((n,t)=>n+t.length,0),bytes:reader.bytesRead,elapsedMs:Date.now()-started,background:true});
      }catch(error){
        this.backgroundFailures.set(key,Date.now()+BACKGROUND_SAMPLING.retryAfterMs);
        while(this.backgroundFailures.size>1000)this.backgroundFailures.delete(this.backgroundFailures.keys().next().value!);
        const code=(error as {code?:string}).code;
        this.report({event:'video_timing_failure',stage:'sample',mediaId:id,source:file.source,...(code==='hash_mismatch'||code==='no_usable_tracks'?{code,retryable:false}:timingFailure(error)),bytes:reader.bytesRead,elapsedMs:Date.now()-started,background:true});
      }finally{reader.close();this.backgroundDay.bytes+=reader.bytesRead;}
    });
    void this.drainBackground(key);
  }
  /**
   * Self-hosted servers only (VOICE_GENDER=true): the whole audio of the video the viewer plays, as a pitch track for AI
   * gender hints (ai/voice.ts). Reads the whole file, at most VOICE_GENDER_MAX_GB (default 8) and 10 minutes; one read per
   * video and installation, kept 24 h, so a caller that stops waiting leaves it running for the next job.
   */
  voiceTrack(config:Config,hint:RequestExtras,type:string,id:string):Promise<VoiceTrack|null>{
    if(!voiceGender()||!hint.videoHash)return Promise.resolve(null);
    const key=timingKey(['voice-v2',this.scopedKey(config,hint)]),now=Date.now(),kept=this.voices.get(key);
    if(kept&&kept.expires>now)return kept.track;
    // A translation job carries the config of the list that offered it, with that list's answer deadline long past: the
    // file search would end before it began (2026-12-14, From S04E10: no_candidates). This read has its own 10 minutes.
    const {playbackDeadlineAt:_listDeadline,...background}=config;
    const track=this.readVoice(background,hint,type,id).catch(()=>null);
    this.voices.set(key,{track,expires:now+24*3600_000});
    while(this.voices.size>100)this.voices.delete(this.voices.keys().next().value!);
    // a failed read may be tried again after ten minutes
    void track.then(found=>{if(!found){const row=this.voices.get(key);if(row)row.expires=Math.min(row.expires,Date.now()+10*60_000);}});
    return track;
  }
  private async readVoice(config:Config,hint:RequestExtras,type:string,id:string):Promise<VoiceTrack|null>{
    const started=Date.now(),deadline=started+10*60_000,maxBytes=Math.max(1,Number(process.env.VOICE_GENDER_MAX_GB)||8)*1024**3;
    const files=await this.files(config,hint,type,id,15000);
    if(!files.length)console.log(JSON.stringify({event:'video_voice_failure',mediaId:id,code:'no_candidates'}));
    const origins=(config.streamAddons??[]).map(url=>new URL(url).origin);
    for(const file of files){
      if(Date.now()>=deadline)break;
      const reader=this.reader(file,origins,id,()=>'audio',deadline,maxBytes,10*60_000);
      try{
        const head=await reader.read(0,65535),tail=await reader.read(head.size-65536,head.size-1,head.url);
        if(videoHash(head.size,head.bytes,tail.bytes)!==hint.videoHash!.toLowerCase()){console.log(JSON.stringify({event:'video_voice_failure',mediaId:id,source:file.source,code:'hash_mismatch'}));continue;}
        if(head.size>maxBytes){console.log(JSON.stringify({event:'video_voice_failure',mediaId:id,source:file.source,code:'read_budget',bytes:head.size}));return null;}
        const track=await sampleVoice(reader,head.url,head.size,deadline);
        console.log(JSON.stringify({event:track?'video_voice_ready':'video_voice_failure',mediaId:id,source:file.source,bytes:reader.bytesRead,elapsedMs:Date.now()-started,...(track?{frames:track.f0.length}:{code:'no_usable_tracks'})}));
        return track;
      }catch(error){console.log(JSON.stringify({event:'video_voice_failure',mediaId:id,source:file.source,elapsedMs:Date.now()-started,...timingFailure(error)}));}
      finally{reader.close();}
    }
    return null;
  }
  /** Any source: a background read of audio windows (audio.ts) times subtitles by the voices (verify/speech-timing.ts).
   *  Kept for this installation's connections only (trusted: false), never shared. True while one is queued or running. */
  private scheduleAudio(config:Config,file:VideoFile,origins:string[],hint:RequestExtras,type:string,id:string):boolean{
    if(!audioSync()||!hint.videoHash)return false;
    const key=this.scopedKey(config,hint),now=Date.now(),skip=(code:TimingFailure['code'],bytes?:number)=>this.report({event:'video_timing_failure',stage:'audio',mediaId:id,source:file.source,code,retryable:false,background:true,...(bytes!==undefined?{bytes}:{})});
    if(this.audioKeys.has(key))return true;
    if(this.stored(config,hint)||(this.audioFailures.get(key)??0)>now)return false;
    const day=new Date().toISOString().slice(0,10);if(this.audioDay.day!==day)this.audioDay={day,bytes:0};
    if(this.audioDay.bytes>=AUDIO_SYNC.dailyBytes()){skip('read_budget');return false;}
    if(this.audio.length>=AUDIO_SYNC.queue){skip('queue_full');return false;}
    this.audioKeys.add(key);
    this.rememberAudioSource(key,file,origins);
    this.audio.push(async()=>{
      const started=Date.now(),deadline=started+AUDIO_SYNC.deadlineMs;
      const left=Math.max(1,Math.min(AUDIO_SYNC.maxBytes(),AUDIO_SYNC.dailyBytes()-this.audioDay.bytes));
      const reader=this.reader(file,origins,id,()=>'audio',deadline,left,AUDIO_SYNC.deadlineMs);
      let estimate:number|undefined,windows:{tried:number;heard:number;voices:number}|undefined,denser=false;
      try{
        const head=await reader.read(0,65535),tail=await reader.read(head.size-65536,head.size-1,head.url);
        if(videoHash(head.size,head.bytes,tail.bytes)!==hint.videoHash!.toLowerCase())throw Object.assign(new Error('hash mismatch'),{code:'hash_mismatch'});
        const watched=watchReader(reader);
        const speech=await (this.options.speech??sampleSpeech)(watched,head.url,head.size,deadline,{budgetBytes:reader.remainingBytes,onBudget:bytes=>{estimate=bytes;},chunkBytes:AUDIO_SYNC.chunkBytes,onWindows:(tried,heard,voices)=>{windows={tried,heard,voices};}});
        if(estimate!==undefined)throw Object.assign(new Error('audio budget'),{code:'read_budget'});
        if(!speech&&watched.refused)throw watched.refused;
        if(!speech)throw Object.assign(new Error('no speech'),{code:'no_usable_tracks'});
        this.shared.set(this.audioKey(config,hint),{timeline:speech.onsets,speech,source:'embedded',method:'audio',bytesRead:reader.bytesRead,trusted:false,fingerprint:videoFingerprint(head.size,head.bytes,tail.bytes),videoSize:head.size});
        this.report({event:'video_timing_ready',stage:'audio',mediaId:id,source:file.source,cues:speech.onsets.length,bytes:reader.bytesRead,elapsedMs:Date.now()-started,background:true,...windows});
        denser=!speech.dense&&speech.onsets.length<AUDIO_EAGER_DENSE_VOICES;
        // The host is refusing reads now: the extra windows wait for a later play.
        if(denser&&watched.refused){denser=false;this.retryDenseLater(key,watched.refused,0);}
      }catch(error){
        this.audioFailures.set(key,Date.now()+audioPause(error));
        while(this.audioFailures.size>1000)this.audioFailures.delete(this.audioFailures.keys().next().value!);
        const code=(error as {code?:string}).code;
        this.report({event:'video_timing_failure',stage:'audio',mediaId:id,source:file.source,...(code==='hash_mismatch'||code==='no_usable_tracks'||code==='read_budget'?{code,retryable:false}:timingFailure(error)),bytes:estimate??reader.bytesRead,elapsedMs:Date.now()-started,background:true,...windows});
      }finally{reader.close();this.audioDay.bytes+=reader.bytesRead;this.audioKeys.delete(key);}
      // Few voices: the extra windows are read right away rather than when a later list asks for them, so the step fit a
      // drifting subtitle needs is there by the next open (Rainmaker S01E08: 93 voices could not prove the 6-stretch retime
      // of two rows; with the extra windows, 159, it fits and 23% → 70% of lines land within 0.3 s).
      if(denser)this.densifyAudio(config,hint,type,id);
    });
    void this.drainAudio();
    return true;
  }
  /** The file's own subtitle tracks checked against its voices, once per video and installation, after a subtitle was moved
   *  a second or more by them: a release whose tracks are off its own audio puts every subtitle timed by them off too. A
   *  short read (six 20-second windows); tracks found clearly off are moved onto the voices from the next list or open on.
   *  Kept in this installation's audio slot, never shared. True when a check was queued. */
  checkTrack(config:Config,hint:RequestExtras,type:string,id:string):boolean{
    if(!audioSync()||audioOnly()||!config.verify||!config.autoShift||!hint.videoHash)return false;
    const key=this.scopedKey(config,hint),slot=this.audioKey(config,hint),embedded=this.storedEmbedded(config,hint);
    if(!embedded)return false;
    const checkedKey=trackCheckKey(embedded);
    if(this.shared.get(slot)?.checkedKey===checkedKey||this.audioKeys.has(key)||(this.audioFailures.get(key)??0)>Date.now())return false;
    const skip=(code:TimingFailure['code'],source?:VideoFile['source'])=>this.report({event:'video_timing_failure',stage:'audio',operation:'track-check',mediaId:id,...(source?{source}:{}),code,retryable:false,background:true});
    const day=new Date().toISOString().slice(0,10);if(this.audioDay.day!==day)this.audioDay={day,bytes:0};
    if(this.audioDay.bytes>=AUDIO_SYNC.dailyBytes()){skip('read_budget');return false;}
    if(this.audio.length>=AUDIO_SYNC.queue){skip('queue_full');return false;}
    this.audioKeys.add(key);
    const known=this.audioSources.get(key);
    this.audio.push(async()=>{
      const started=Date.now(),deadline=started+AUDIO_SYNC.deadlineMs;
      let windows:{tried:number;heard:number;voices:number}|undefined,bytes=0,source:VideoFile['source']|undefined,found=false;
      try{
        const origins=known&&known.expires>Date.now()?known.origins:(config.streamAddons??[]).map(url=>new URL(url).origin);
        const files=known&&known.expires>Date.now()?[known.file]:await (this.options.findFiles??findVideoFiles)(config,hint,type,id,{...this.options,skipImmediateRefresh:true});
        for(const file of files.slice(0,3)){
          const left=Math.max(1,Math.min(AUDIO_SYNC.maxBytes(),AUDIO_SYNC.dailyBytes()-this.audioDay.bytes-bytes));
          const reader=this.reader(file,origins,id,()=>'audio',deadline,left,AUDIO_SYNC.deadlineMs);
          try{
            const head=await reader.read(0,65535),tail=await reader.read(head.size-65536,head.size-1,head.url);
            if(videoHash(head.size,head.bytes,tail.bytes)!==hint.videoHash!.toLowerCase())continue;
            source=file.source;found=true;this.rememberAudioSource(key,file,origins);
            const watched=watchReader(reader);
            const listen=(points:number[],maxWindowSeconds:number)=>{
              const before=windows;
              return (this.options.speech??sampleSpeech)(watched,head.url,head.size,deadline,{points,maxWindowSeconds,budgetBytes:reader.remainingBytes,chunkBytes:AUDIO_SYNC.chunkBytes,
                onWindows:(tried,heard,voices)=>{windows={tried:tried+(before?.tried??0),heard:heard+(before?.heard??0),voices:voices+(before?.voices??0)};}});
            };
            // Too few voices to place the main track (or to report at all): the extra windows are read too, once (Dexter
            // Resurrection S02E01, 2026-12-21: 29 voices showed nothing, 64 placed it exactly). Quiet shows may stay
            // undecided, and then nothing is moved.
            const short=await listen(AUDIO_FIRST_POINTS,TRACK_CHECK.windowSeconds);
            let speech=short;
            if(!short||!trackDecided(this.storedEmbedded(config,hint)??embedded,short)){
              const extra=await listen(AUDIO_DENSE_POINTS,AUDIO_DENSE_SECONDS);
              speech=short?mergeDense(short,extra):extra&&mergeDense(extra,null);
            }
            // Undecided because the host refused reads (TorBox 429): not an answer, so not stored; tried again later.
            if(watched.refused&&(!speech||!trackDecided(this.storedEmbedded(config,hint)??embedded,speech)))throw watched.refused;
            if(!speech){skip('no_usable_tracks',source);this.audioFailures.set(key,Date.now()+AUDIO_SYNC.retryAfterMs);break;}
            // The tracks as stored now: a reference read again meanwhile is checked as it is.
            const now=this.storedEmbedded(config,hint)??embedded,fixes=trackFixes(now,speech);
            this.shared.set(slot,{timeline:speech.onsets,speech,source:'embedded',method:'audio',bytesRead:reader.bytesRead,trusted:false,fingerprint:videoFingerprint(head.size,head.bytes,tail.bytes),videoSize:head.size,trackCheck:fixes,checkedKey:trackCheckKey(now)});
            this.report({event:'video_timing_ready',stage:'audio',operation:'track-check',mediaId:id,source,cues:speech.onsets.length,bytes:reader.bytesRead,elapsedMs:Date.now()-started,background:true,...windows});
            const first=fixes[0];
            console.log(JSON.stringify({event:'video_track_check',mediaId:id,tracks:Math.min(fixes.length,TRACK_CHECK.maxTracks),off:fixes.filter(Boolean).length,decided:trackDecided(now,speech),extraRead:speech.dense===true,...(first?{offset:first.offset,rate:first.rate}:{})}));
            break;
          }finally{reader.close();bytes+=reader.bytesRead;}
        }
        if(!found)skip('no_candidates');
      }catch(error){
        this.audioFailures.set(key,Date.now()+audioPause(error));
        this.report({event:'video_timing_failure',stage:'audio',operation:'track-check',mediaId:id,...(source?{source}:{}),...timingFailure(error),bytes,elapsedMs:Date.now()-started,background:true,...windows});
      }finally{this.audioDay.bytes+=bytes;this.audioKeys.delete(key);}
    });
    void this.drainAudio();
    return true;
  }
  private rememberAudioSource(key:string,file:VideoFile,origins:string[]){
    this.audioSources.delete(key);this.audioSources.set(key,{file,origins,expires:Date.now()+24*3600_000});
    while(this.audioSources.size>500)this.audioSources.delete(this.audioSources.keys().next().value!);
  }
  /** Extra audio windows (AUDIO_DENSE_POINTS) for a video whose voices hint at step-wise drift but are too few to prove it
   *  (verify/speech-timing.ts): read once and added to the same audio timing. From the file the first windows came from,
   *  or (after a restart) the file found again, only if its fingerprint is the same video's. */
  densifyAudio(config:Config,hint:RequestExtras,type:string,id:string):boolean{
    if(!audioSync()||!hint.videoHash)return false;
    const key=this.scopedKey(config,hint),slot=this.audioKey(config,hint),current=this.shared.get(slot),known=this.audioSources.get(key);
    if(current?.method!=='audio'||!current.speech||(current.speech as SpeechReference).dense||this.audioKeys.has(key)||(this.denseRetry.get(key)?.at??0)>Date.now())return false;
    const skip=(code:TimingFailure['code'],source?:VideoFile['source'])=>this.report({event:'video_timing_failure',stage:'audio',operation:'dense',mediaId:id,...(source?{source}:{}),code,retryable:false,background:true});
    const day=new Date().toISOString().slice(0,10);if(this.audioDay.day!==day)this.audioDay={day,bytes:0};
    if(this.audioDay.bytes>=AUDIO_SYNC.dailyBytes()){skip('read_budget');return false;}
    if(this.audio.length>=AUDIO_SYNC.queue){skip('queue_full');return false;}
    this.audioKeys.add(key);
    this.audio.push(async()=>{
      const started=Date.now(),deadline=started+AUDIO_SYNC.deadlineMs;
      let windows:{tried:number;heard:number;voices:number}|undefined,extra:SpeechReference|null=null,bytes=0,source:VideoFile['source']|undefined,refused:unknown;
      try{
        const origins=known&&known.expires>Date.now()?known.origins:(config.streamAddons??[]).map(url=>new URL(url).origin);
        const files=known&&known.expires>Date.now()?[known.file]:await (this.options.findFiles??findVideoFiles)(config,hint,type,id,{...this.options,skipImmediateRefresh:true});
        for(const file of files.slice(0,3)){
          const left=Math.max(1,Math.min(AUDIO_SYNC.maxBytes(),AUDIO_SYNC.dailyBytes()-this.audioDay.bytes-bytes));
          const reader=this.reader(file,origins,id,()=>'audio',deadline,left,AUDIO_SYNC.deadlineMs);
          try{
            const head=await reader.read(0,65535),tail=await reader.read(head.size-65536,head.size-1,head.url);
            if(videoHash(head.size,head.bytes,tail.bytes)!==hint.videoHash!.toLowerCase())continue;
            source=file.source;this.rememberAudioSource(key,file,origins);
            const watched=watchReader(reader);
            extra=await (this.options.speech??sampleSpeech)(watched,head.url,head.size,deadline,{points:AUDIO_DENSE_POINTS,maxWindowSeconds:AUDIO_DENSE_SECONDS,budgetBytes:reader.remainingBytes,chunkBytes:AUDIO_SYNC.chunkBytes,onWindows:(tried,heard,voices)=>{windows={tried,heard,voices};}});
            refused=watched.refused;
            break;
          }finally{reader.close();bytes+=reader.bytesRead;}
        }
        if(refused)this.report({event:'video_timing_failure',stage:'audio',operation:'dense',mediaId:id,...(source?{source}:{}),...timingFailure(refused),bytes,elapsedMs:Date.now()-started,background:true,...windows});
        else if(extra)this.report({event:'video_timing_ready',stage:'audio',operation:'dense',mediaId:id,...(source?{source}:{}),cues:extra.onsets.length,bytes,elapsedMs:Date.now()-started,background:true,...windows});
        else skip(source?'no_usable_tracks':'no_candidates',source);
      }catch(error){
        if(timingFailure(error).retryable)refused=error;
        this.report({event:'video_timing_failure',stage:'audio',operation:'dense',mediaId:id,...(source?{source}:{}),...timingFailure(error),bytes,elapsedMs:Date.now()-started,background:true,...windows});
      }finally{
        this.audioDay.bytes+=bytes;this.audioKeys.delete(key);
        // Marked dense once the file was read (or found to have no speech): one extra read per video, never a loop.
        // Not found at all: left as it is, so a later play can try again. Refused by the host (TorBox 429): what was heard is
        // left out and all of the extra windows are read again on a later play, a few times at most.
        const tries=(this.denseRetry.get(key)?.tries??0)+1,again=!!refused&&tries<DENSE_TRIES;
        if(again)this.retryDenseLater(key,refused,tries);else this.denseRetry.delete(key);
        const now=this.shared.get(slot);
        if(!again&&source&&now?.method==='audio'&&now.speech){
          const add=extra?.windows.length?extra:undefined;
          const merged=mergeDense(now.speech as SpeechReference,extra);
          this.shared.set(slot,{...now,speech:merged,timeline:merged.onsets,...(add?{bytesRead:(now.bytesRead??0)+bytes}:{})});
        }
      }
    });
    void this.drainAudio();
    return true;
  }
  private retryDenseLater(key:string,error:unknown,tries:number){
    this.denseRetry.delete(key);this.denseRetry.set(key,{at:Date.now()+audioPause(error),tries});
    while(this.denseRetry.size>1000)this.denseRetry.delete(this.denseRetry.keys().next().value!);
  }
  /** Extra windows refused earlier are asked for again once their pause is over (called when a play uses the timing). */
  private resumeDense(config:Config,hint:RequestExtras,type:string,id:string,reference:VideoTimingReference){
    if(reference.speech&&this.denseRetry.has(this.scopedKey(config,hint)))this.densifyAudio(config,hint,type,id);
  }
  private async drainAudio():Promise<void>{
    if(this.audioRunning)return;this.audioRunning=true;
    try{while(this.audio.length){const task=this.audio.shift()!;try{await task();}catch{/* Reported inside the task. */}}}
    finally{this.audioRunning=false;}
  }
  private async drainBackground(_key?:string):Promise<void>{
    if(this.backgroundRunning)return;this.backgroundRunning=true;
    try{while(this.background.length){const task=this.background.shift()!;try{await task();}catch{/* Reported inside the task. */}}}
    finally{this.backgroundRunning=false;this.backgroundKeys.clear();}
  }

}
