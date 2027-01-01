import { castGenders, titleFacts } from './ai/characters.js';
import {readBoundedBody} from './bounded-body.js';
import {rateSubject} from './request-rate.js';
import {readRequestBody,RequestBodyLimitError} from './request-body.js';
import {AI_PROMPT_VERSION} from './ai/provider.js';
import {ResponseCache} from './response-cache.js';
import {TimingCache,timingCacheDir,timingKey,EMBEDDED_TEXT_CACHE_POLICY} from './video-sync/cache.js';
import {ACTIVITY_PAGE_LIMIT,dailyLimitDefault,effectiveDailyLimit,globalQueueLimit,queueLimit,homeServer} from './runtime-settings.js';
import {baseMediaId,parseMediaId} from './media-id.js';
import { bypassAppLimits } from './testing-limits.js';
import {beforeDeadline} from './search-readiness.js';
import {embeddedText} from './video-sync/text.js';
import {timingFailure,TimingError} from './video-sync/diagnostics.js';
import {findVideoFiles} from './video-sync/sources.js';
import {VideoReader,videoHash} from './video-sync/range.js';
import {hasVideoConnection,videoFingerprint,VideoTimingService,webdavReader} from './video-sync/service.js';
import {checkAISource,isNoSourceMessage,isSourceBusy,markSourceBusy,mismatchSubtitle,noSourceSubtitle,SourceMismatchError} from './ai/source-timing.js';
import {problemOf,nextPacificMidnight,providerProblemSubtitle,type ProviderProblem} from './ai/provider-problem.js';
import {filenameYearConflict} from './video-year.js';
import type {RequestExtras} from './types.js';
import {openRouterAccount,projectAllowance} from './ai/account.js';
import {formatArabic} from './shift/arabic.js';
import {arabicRtl} from './shift/rtl.js';
import {PrivateRecords} from './private-records.js';
import {withLogInstall} from './log-context.js';
import {DailyBudget,DailyLimitError} from './daily-budget.js';
import {join} from 'node:path';
import {normalizeSubtitle} from './shift/formats.js';
import {parseAISubtitles} from './ai/subtitles.js';
import {faqPage} from './faq.js';
import {TVDBMetadata} from './tvdb-metadata.js';
import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Config } from './config.js';
import type { RawSubtitle } from './types.js';
import { AITranslationService, type AIArtifact, type AIMetadata } from './ai/service.js';
import { AIProviderError } from './ai/provider.js';
import { fitToSource, MakingList, type Making } from './ai/reuse.js';
import { titleIdLookup } from './ai/title-ids.js';
import { ProviderHub } from './providers.js';
import { ProviderError } from './provider-error.js';
import { publicFetch } from './public-fetch.js';
import { decodeSubtitle } from './shift/encoding.js';
import { parseShiftPath, rewriteSubtitle } from './shift/route.js';
import { stripAds } from './shift/ads.js';
import { WorkDeadlineError } from './work-limit.js';
import { stremioLanguage,canonicalLanguage } from './languages.js';
import { LibraryMetadata, releaseTitle } from './library-metadata.js';
import { parseRelease } from './parse/release.js';
import { subtitleLibraryPage } from './subtitle-library.js';
import { buildAIResultLabel } from './label/label.js';
import { isTrustedSubtitleOrigin } from './source-priority.js';
import type {WyzieFallback} from './wyzie-fallback.js';

/** A resolver may return bare text (treated as untrusted) or text with its provenance. */
export type QueueSource=string|{subtitle:string;trusted:boolean;/** Set when the resolver already aligned the text to the video (confirmed or corrected). */timing?:{status:string;agreement?:number;offset:number;rate:number}};
type LatestResult={id:string;title:string;release:string;mediaId?:string;mediaType?:string;season?:number;episode?:number;targetLanguage?:string;provider:string;model?:string;createdAt:number;versionCount?:number;media?:unknown;downloadUrl?:string;[key:string]:unknown};
type EmbeddedMedia={id:string;type:string;title?:string;originalLanguage?:string};
type Job = { /** Translated SRT so far while the job runs; memory only. */partial?:string; /** Source text the resolver already aligned to the video; memory only. */alignedSource?:string; /** Why the install's AI key failed (quota, busy, credit, key), told to the viewer in the subtitle. */problem?:ProviderProblem; /** Set when the source or video file was another film (0 = timing, else the file's year); answered with a one-line explanation. */mismatchYear?:number; /** SHA-256 of the address that last selected this built-in key job; counts toward its daily allowance. */viewer?:string; /** SHA-256 of the client address (rateSubject) that queued or started the job: caps one address's share of the server queue. */client?:string;playbackVideo?:Config['playbackVideo']; externalTarget?:{hint:RequestExtras;media:EmbeddedMedia};sourceTiming?:{status:string;agreement?:number;offset:number;rate:number};startedAt?:number;completedAt?:number;sourceKind?:'embedded'|'external';request?:{id:string;allowClosest:boolean};id?:string;
  /** Server-fetched provider subtitle or TorBox extraction: eligible for the shared catalog. */
  sourceTrusted?:boolean;
  /** Started on the website (Translate page, Queue): saved as an upload, private until an admin publishes it from the
   *  Uploads tab. A job that answers a public request stays public. */
  website?:boolean;
  /** Failed runs; drives exponential retry backoff and the restart cap. */
  failures?:number;failedAt?:number;createdAt?:number;updatedAt?:number;sourceText?:string;sourceUrl?:string;ticketKey?:string;embeddedTarget?:{hint:RequestExtras;media:EmbeddedMedia};queueTarget?:{mediaId:string;type:'movie'|'series'};configHash?:string;cancelled?:boolean;resultId?:string;retryAt?:number;progress?:{completed:number;total:number;provider:'gemini'|'openrouter'|'compatible';model:string};status?:'queued'|'running'|'completed'|'failed'|'cancelled';owner: string; config: Config; sourceLanguage?:string; expires: number; metadata: AIMetadata; load: () => Promise<string>; pending?: Promise<AIArtifact>; result?: AIArtifact; error?: string };
export interface AIHTTPOptions {
  service?: AITranslationService;
  fetch?: typeof fetch;
  cacheDir?: string;
  /** Re-read installation configuration so revocation takes effect. */
  resolve: (owner: string) => Config | null;
  dailyLimit?: number;
  stateDir?:string;
  metadata?: LibraryMetadata;
  /** Metadata for the anonymous website routes (title pages, trending, latest); defaults to its own instance so browsing
   *  never queues playback lookups (an injected `metadata` is used for both). */
  browseMetadata?: LibraryMetadata;
  wyzieFallback?:WyzieFallback;
  /** How long a player's pick waits for the file before getting the "translating" line instead (default 6 s). */
  selectionWaitMs?:number;
}
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
/** One full-length cue in the install's result language, shown while the translation runs. */
const translatingSubtitle=(locale:string|undefined)=>'1\n00:00:00,000 --> 04:00:00,000\n'+(locale==='ar'
  ?'جارٍ الترجمة بالذكاء الاصطناعي…\nأعد اختيار هذه الترجمة بعد دقيقة.'
  :'AI translation in progress…\nPick this subtitle again in a minute.')+'\n';
/** The lines translated so far, then one cue from a second after the last until the end saying more is coming. */
export function partialSubtitle(srt:string,locale:string|undefined):string{
  let cues;try{cues=parseAISubtitles(srt);}catch{return translatingSubtitle(locale);}
  const last=cues.at(-1);if(!last)return translatingSubtitle(locale);
  const clock=(ms:number)=>[Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');
  const start=Math.max(last.end+1000,0);
  return srt.trimEnd()+'\n\n'+(cues.length+1)+'\n'+clock(start)+' --> '+clock(Math.max(start+1000,4*3600000))+'\n'+(locale==='ar'
    ?'باقي الترجمة قيد التنفيذ…\nأعد اختيار هذه الترجمة للمزيد.'
    :'The rest is still translating…\nPick this subtitle again for more.')+'\n';
}
/** The admin's daily AI limit also caps the built-in key; while that limit is unlimited (0), BUILTIN_AI_DAILY_LIMIT (default 3) applies. */
const builtinDailyLimit=()=>{const admin=effectiveDailyLimit('aiDailyLimit');if(admin>0)return admin;const value=Number(process.env.BUILTIN_AI_DAILY_LIMIT?.trim()||3);return Number.isInteger(value)&&value>=1?Math.min(value,1000):3;};
/** All translations on the built-in key per day, across every install and address (BUILTIN_AI_TOTAL_DAILY_LIMIT).
 *  Unset or 0 = no shared cap (owner, 2026-12-31): each install and address has its own allowance. */
const builtinTotalLimit=()=>{const value=Number(process.env.BUILTIN_AI_TOTAL_DAILY_LIMIT?.trim()||0);return Number.isInteger(value)&&value>=1?value:0;};
/** Concurrent AI generations overall and per installation. */
export const AI_SLOTS = 2, AI_SLOTS_PER_OWNER = 1;
/** A job may wait this long for a slot; its run time starts only on admission. */
const QUEUE_WAIT_MS = 6 * 3600000, JOB_RUN_MS = 20 * 60000;
/** The last fifth of the server-wide queue is kept for interactive jobs (a player's pick, an upload): bulk queue targets
 *  stop at this share, so batches from a few installs never lock everyone else out. */
export const BULK_QUEUE_SHARE = 0.8;
/** Active jobs one client address (IPv4 address or IPv6 /64) may hold across all its installs: a few installs on one
 *  address cannot fill the server queue. */
export const addressQueueLimit = () => Math.min(globalQueueLimit(), 2 * queueLimit());
const clientOf = (ip: string) => digest('ip:' + rateSubject(ip));
/** Failed jobs back off exponentially and stop restarting after a few attempts. */
/** What really broke behind the generic "Translation failed" line, safe to log: no URLs, query values or tokens. */
export function failureCause(err:unknown):string {
  const name=err instanceof Error?err.name:typeof err;
  const message=err instanceof Error?err.message:String(err);
  const code=(err as {code?:unknown})?.code,inner=(err as {cause?:{code?:unknown;message?:unknown}})?.cause;
  const text=[name!=='Error'?name:'',message,typeof code==='string'?code:'',inner&&typeof inner.code==='string'?inner.code:inner&&typeof inner.message==='string'?inner.message:''].filter(Boolean).join(': ');
  return text.replace(/https?:\/\/\S+/gi,'<url>').replace(/\b[A-Za-z0-9_-]{24,}\b/g,'<token>').replace(/\s+/g,' ').slice(0,200);
}
/** How long a refused key is held back from new jobs. A rejected key or unknown model needs a settings change;
 *  credit can be topped up, so it is tried again sooner. A Retry from the activity page always tries at once. */
const KEY_GATE_MS:Partial<Record<ProviderProblem,number>>={key:6*3600_000,model:6*3600_000,credit:2*3600_000};
/** A first refusal of a key or model holds it back only briefly (one odd 403 must not cost six hours); the second in a row holds it for KEY_GATE_MS. */
const KEY_GATE_FIRST_MS=30*60_000;
/** Embedded text that cannot be read from a video (not indexed, paced reads too slow) is not tried again for six hours. */
const EMBEDDED_FAILURE_MS=6*3600_000;
class KeyGateError extends Error { constructor(readonly gate:{problem:ProviderProblem;until:number;error:string}){super(gate.error);this.name='KeyGateError';} }
/** One install's key + model (never the operator's built-in key); a new key or model starts clean. */
function keyGateId(owner:string,ai:Config['ai']):string|undefined {
  if(!ai||ai.builtin)return undefined;
  return digest(JSON.stringify([owner,ai.provider,ai.apiKey,ai.apiKeys??[],ai.model]));
}
export const MAX_JOB_RESTARTS = 6;
const FAILED_RESTART_AFTER_MS = 24 * 3600_000;
/** Embedded tracks: lines read first so their first batch can translate while the rest is read (one batch plus a margin). */
const EMBEDDED_PREFIX_CUES = 200;
const SOURCE_BUSY_RESTARTS = 2;
const RETRY_BASE_MS = 15000, RETRY_MAX_MS = 3600000;
const MAX_JOBS = 4000, MAX_JOB_BYTES = 32_000_000;
const EMBEDDED_TEXT_MAX_ENTRIES = 20000;
/** How long a title with no external subtitle stays without the AI row. */
const NO_SOURCE_HIDE_MS=3*60*60*1000;
export class RetryLaterError extends Error {
  constructor(readonly retryAt: number) { super('This translation failed recently. Retry after the wait shown.'); this.name = 'RetryLaterError'; }
}
/** Round-robin admission: each owner runs at most `perOwner` jobs, so one queue cannot hold every slot. */
export class FairLimiter {
  private active = 0;
  private running = new Map<string, number>();
  private waiting = new Map<string, Array<{ admit: () => void; priority: boolean }>>();
  private turn: string[] = [];
  private size = 0;
  constructor(private readonly limit: number, private readonly perOwner: number, private readonly queueLimit: number) {
    if (!Number.isInteger(limit) || limit < 1 || !Number.isInteger(perOwner) || perOwner < 1 || queueLimit < 0) throw Error('Invalid work limit');
  }
  get queued() { return this.size; }
  /** `priority` work (a viewer waiting on it) is admitted before queued bulk work, still round-robin and within each owner's cap. */
  async run<T>(owner: string, work: () => Promise<T>, deadline = Infinity, priority = false): Promise<T> {
    if (Date.now() >= deadline) throw new WorkDeadlineError();
    if (this.active >= this.limit || (this.running.get(owner) ?? 0) >= this.perOwner) {
      if (this.size >= this.queueLimit) throw Error('Work queue full');
      await new Promise<void>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const entry = { admit: () => { if (timer) clearTimeout(timer); resolve(); }, priority };
        const list = this.waiting.get(owner) ?? [];
        if (!this.turn.includes(owner)) this.turn.push(owner);
        list.push(entry); this.waiting.set(owner, list); this.size++;
        if (Number.isFinite(deadline)) timer = setTimeout(() => {
          const queue = this.waiting.get(owner), index = queue?.indexOf(entry) ?? -1;
          if (index < 0) return;
          queue!.splice(index, 1); this.size--;
          if (!queue!.length) { this.waiting.delete(owner); this.turn = this.turn.filter(o => o !== owner); }
          reject(new WorkDeadlineError());
        }, Math.max(0, deadline - Date.now()));
      });
    } else this.take(owner);
    try { if (Date.now() >= deadline) throw new WorkDeadlineError(); return await work(); }
    finally { this.release(owner); }
  }
  private take(owner: string) { this.active++; this.running.set(owner, (this.running.get(owner) ?? 0) + 1); }
  private release(owner: string) {
    this.active--; const left = (this.running.get(owner) ?? 1) - 1;
    if (left > 0) this.running.set(owner, left); else this.running.delete(owner);
    while (this.active < this.limit) {
      const eligible = (o: string, urgent: boolean) => (this.running.get(o) ?? 0) < this.perOwner && (this.waiting.get(o) ?? []).some(e => !urgent || e.priority);
      let index = this.turn.findIndex(o => eligible(o, true));
      if (index < 0) index = this.turn.findIndex(o => eligible(o, false));
      if (index < 0) return;
      const next = this.turn[index]!, queue = this.waiting.get(next)!, at = Math.max(0, queue.findIndex(e => e.priority)), entry = queue.splice(at, 1)[0]!;
      this.size--; this.turn.splice(index, 1);
      if (queue.length) this.turn.push(next); else this.waiting.delete(next);
      this.take(next); entry.admit();
    }
  }
}
type EmbeddedTextValue={subtitle:string;language:string;name?:string};
/** Installs (and TorBox accounts) that extracted a text track for one video identity, by text digest. */
type EmbeddedWitness={seen:Array<{text:string;owner:string;account?:string}>};
const EMBEDDED_WITNESSES=16;
type LatestCursor={ai?:string;aiDone?:boolean;wz?:{at:number;id:string};wzDone?:boolean};
/** Composite listing cursor; a plain catalog cursor from older pages still works. */
function decodeLatestCursor(raw:string|null):LatestCursor&{started:boolean}{
  if(!raw)return {started:false};
  if(raw.length>1024)throw Error('Invalid catalog cursor');
  if(!raw.startsWith('m.'))return {ai:raw,started:true,wzDone:true};
  let value:any;try{value=JSON.parse(Buffer.from(raw.slice(2),'base64url').toString());}catch{throw Error('Invalid catalog cursor');}
  const position=(p:any)=>p===undefined?undefined:Number.isFinite(p?.at)&&typeof p?.id==='string'&&p.id.length<=80?{at:Number(p.at),id:String(p.id)}:(()=>{throw Error('Invalid catalog cursor');})();
  if(value.ai!==undefined&&(typeof value.ai!=='string'||value.ai.length>256))throw Error('Invalid catalog cursor');
  return {ai:value.ai,aiDone:value.aiDone===true,wz:position(value.wz),wzDone:value.wzDone===true,started:true};
}
const encodeLatestCursor=(c:LatestCursor)=>'m.'+Buffer.from(JSON.stringify(c)).toString('base64url');

/** Lazy translation tickets keep subtitle discovery and HEAD requests free of AI calls. */
export class AISubtitleHTTP {
  private serviceInstance?: AITranslationService;
  private metadataInstance?: LibraryMetadata;
  private metadata(): LibraryMetadata { return this.metadataInstance ??= this.options.metadata ?? new LibraryMetadata(); }
  /** Website browsing has its own limiter and cache: anonymous lookups with new ids cannot delay or starve playback's. */
  private browseInstance?: LibraryMetadata;
  private browse(): LibraryMetadata { return this.browseInstance ??= this.options.browseMetadata ?? this.options.metadata ?? new LibraryMetadata(); }
  private tvdbInstance?: TVDBMetadata;
  private tvdb(): TVDBMetadata { return this.tvdbInstance ??= new TVDBMetadata(); }
  private jobs = new Map<string, Job>();
  /** "mediaId|target language" whose search found no external subtitle (nor readable video text): the AI row is not
   *  offered again until then, instead of failing every viewer who picks it. Kept in memory only. */
  private noSource = new Map<string, number>();
  /** An install's own key that the provider refused (rejected, no credit, unknown model): new jobs on the same key
   *  and model fail at once with the same explanation instead of calling the provider again for every title. */
  private keyGates = new Map<string, {problem:ProviderProblem;until:number;error:string}>();
  /** Consecutive jobs refused on the same key/model (key or model problem), reset by a success. */
  private keyStrikes = new Map<string, number>();
  /** Videos whose embedded text failed for good (`hash:`/`fp:` id + original language) until a time. */
  private embeddedFailures = new Map<string, number>();
  private jobKeys = new Map<string, string>();
  private work = new FairLimiter(AI_SLOTS, AI_SLOTS_PER_OWNER, 400);
  /** Source search and video extraction never hold an AI slot. Both are owner-fair (one load per install at a time,
   *  round-robin), so one install's bulk queue cannot hold every slot; a viewer's pick goes before queued bulk loads. */
  private searchWork = new FairLimiter(2, 1, 400);
  private extractionWork = new FairLimiter(1, 1, 200);
  private artifactListeners: Array<(artifact:AIArtifact)=>void> = [];
  /** Sharing servers: the hub's reviewed files for a title, read before its rows are listed (ai/share.ts). */
  private shareReadBack?: (mediaId:string,mediaType:'movie'|'series',language:string)=>Promise<number>;
  /** Notified after a job publishes a shared artifact (request-board reconciliation). */
  /** Called for each new public result (cache hits excluded); every listener added is called. */
  setArtifactListener(listener:(artifact:AIArtifact)=>void){this.artifactListeners.push(listener);}
  setShareReadBack(read:(mediaId:string,mediaType:'movie'|'series',language:string)=>Promise<number>){this.shareReadBack=read;}
  /** The cache calls AI sharing needs (ai/share.ts). */
  shareTarget(){const service=()=>this.service();return {lookup:(id:string)=>service().lookup(id),importShared:(...args:Parameters<AITranslationService['importShared']>)=>service().importShared(...args),publicForMedia:(mediaId:string,mediaType:'movie'|'series',language?:string)=>service().publicForMedia(mediaId,mediaType,language)};}
  private budget:DailyBudget;
  /** The server's built-in OpenRouter key: new translations a day per install and per address (see builtinDailyLimit). */
  private builtinBudget:DailyBudget;
  private builtinTotal:DailyBudget;
  private requestCompletion?: (owner:string,id:string,artifact:AIArtifact,allowClosest:boolean)=>void;
  setRequestCompletionHandler(handler:(owner:string,id:string,artifact:AIArtifact,allowClosest:boolean)=>void){this.requestCompletion=handler;}
  attachRequest(url:string,id:string,allowClosest:boolean){const token=/\/ai\/job\/([\w-]{32})\.srt$/.exec(new URL(url).pathname)?.[1];const job=token?this.jobs.get(token):undefined;if(!job)return;job.request={id,allowClosest};this.persist(job);if(job.result)this.completeRequest(job,job.result);else void this.run(job).catch(()=>{});}
  private completeRequest(job:Job,artifact:AIArtifact){if(job.request&&this.requestCompletion&&!artifact.reportHidden&&!(artifact.public&&this.service().reportStatus(artifact.id).hidden)){try{this.requestCompletion(job.owner,job.request.id,artifact,job.request.allowClosest);}catch{console.warn(JSON.stringify({event:'request_completion_deferred'}));}}}
  private sourceTiming?:Pick<VideoTimingService,'prepare'>;
  setSourceTimingService(service:Pick<VideoTimingService,'prepare'>){this.sourceTiming=service;}
  private embeddedSources=new ResponseCache(32,8_000_000);
  /** Extracted text, keyed by video identity and media id. The video hash is forgeable and the fingerprint skips the
   *  middle of the file, so one install's extraction stays scoped to that install (and untrusted). It becomes shared and
   *  trusted only once a second install, on another TorBox account, extracted the same text for the same identity. */
  private embeddedText=new TimingCache<EmbeddedTextValue>(timingCacheDir()?join(timingCacheDir()!,'embedded-text'):undefined,
    (value):value is EmbeddedTextValue=>{const v=value as {subtitle?:unknown;language?:unknown;name?:unknown};return !!v&&typeof v.subtitle==='string'&&v.subtitle.length>0&&Buffer.byteLength(v.subtitle)<=2_000_000&&typeof v.language==='string'&&v.language.length<=16&&(v.name===undefined||(typeof v.name==='string'&&v.name.length<=300));},
    {...EMBEDDED_TEXT_CACHE_POLICY,maxDiskEntries:EMBEDDED_TEXT_MAX_ENTRIES});
  /** owner undefined: shared entry (confirmed by two installs). `id` is the SHA-256 fingerprint or, for the pre-read lookup, the video hash. */
  private embeddedTextKey(kind:'fingerprint'|'hash',id:string,media:{id:string;originalLanguage?:string},owner?:string){return timingKey(['embedded-text-v3',kind,owner===undefined?'shared':digest('owner:'+owner),id.toLowerCase(),media.id,media.originalLanguage??'']);}
  private embeddedWitnesses=new TimingCache<EmbeddedWitness>(timingCacheDir()?join(timingCacheDir()!,'embedded-witness'):undefined,
    (value):value is EmbeddedWitness=>{const seen=(value as {seen?:unknown})?.seen;return Array.isArray(seen)&&seen.length<=EMBEDDED_WITNESSES&&seen.every(s=>!!s&&typeof s.text==='string'&&typeof s.owner==='string'&&(s.account===undefined||typeof s.account==='string'));},
    {...EMBEDDED_TEXT_CACHE_POLICY,maxDiskEntries:EMBEDDED_TEXT_MAX_ENTRIES});
  /** Two-installs rule: record that `owner` extracted `text` for this video and media id; true once another install
   *  (and, when both are known, another TorBox account) extracted the very same text. */
  private witnessEmbedded(fingerprint:string,media:EmbeddedMedia,owner:string,account:string|undefined,text:string):boolean{
    const key=timingKey(['embedded-witness-v1',fingerprint.toLowerCase(),media.id,media.originalLanguage??'']);
    const entry={text:digest('embedded-text:'+text),owner:digest('owner:'+owner),...(account?{account}:{})};
    const seen=(this.embeddedWitnesses.get(key)?.seen??[]).filter(s=>s.owner!==entry.owner);
    const agreed=seen.some(s=>s.text===entry.text&&(!s.account||!entry.account||s.account!==entry.account));
    seen.push(entry);while(seen.length>EMBEDDED_WITNESSES)seen.shift();
    try{this.embeddedWitnesses.set(key,{seen});}catch{/* The record is an optimization; without it text stays owner-scoped. */}
    return agreed;
  }
  private queueResolver?: (config:Config,target:{mediaId:string;type:'movie'|'series';extras?:RequestExtras})=>Promise<QueueSource>;
  /** Finds a Spanish/Portuguese/Russian/Polish subtitle of the title for gender hints (media-workflow.ts); optional. */
  private oracleResolver?: (config:Config,target:{mediaId:string;type:'movie'|'series';extras?:RequestExtras;/** The text being translated: tells which hint files line up. */source?:string})=>Promise<Array<{language:string;subtitle:string}>|{language:string;subtitle:string}|undefined>;
  setOracleResolver(resolver:(config:Config,target:{mediaId:string;type:'movie'|'series';extras?:RequestExtras;/** The text being translated: tells which hint files line up. */source?:string})=>Promise<Array<{language:string;subtitle:string}>|{language:string;subtitle:string}|undefined>){this.oracleResolver=resolver;}
  setQueueResolver(resolver:(config:Config,target:{mediaId:string;type:'movie'|'series';extras?:RequestExtras})=>Promise<QueueSource>){this.queueResolver=resolver;}
  /** Run the search resolver and record whether its subtitle came from a server-side provider. */
  private async resolveQueued(job:Job|undefined,config:Config,target:{mediaId:string;type:'movie'|'series';extras?:RequestExtras}):Promise<string>{
    if(!this.queueResolver)throw Error('Subtitle search is unavailable');
    const found=await this.queueResolver(config,target),text=typeof found==='string'?found:found.subtitle;
    if(job){job.sourceTrusted=typeof found!=='string'&&found.trusted===true;
      // Already aligned to this video: fitSource uses it as it is instead of checking (and maybe failing to check) again.
      if(typeof found!=='string'&&found.timing){job.sourceTiming=found.timing;job.alignedSource=normalizeSubtitle(text);}else job.alignedSource=undefined;
      this.persist(job);}
    return text;
  }
  /** A bulk queue target. `ip` (the requester's address) counts the job toward that address's share of the server queue. */
  enqueueTarget(owner:string,config:Config,metadata:AIMetadata,ip?:string,website=false){const target={mediaId:metadata.mediaId!,type:metadata.mediaType!};let id='';const load=()=>this.resolveQueued(this.jobs.get(id),config,target);id=this.ticket(owner,config,metadata,load,'queue:'+target.mediaId);const job=this.jobs.get(id)!;if(!job.resultId){job.queueTarget=target;if(website)job.website=true;if(ip)job.client=clientOf(ip);job.status='queued';this.persist(job);void this.run(job).catch(()=>{});}return{id,statusUrl:'/ai/job/'+id+'.json'};}
  private records:PrivateRecords<Omit<Job,'load'|'config'|'pending'|'result'>>;
  constructor(private base: Config, private providers: ProviderHub, private options: AIHTTPOptions) {
    const dir=options.stateDir??(process.env.CONFIG_DIR?join(process.env.CONFIG_DIR,'..','activity'):options.cacheDir?join(options.cacheDir,'activity'):undefined);
    this.records=new PrivateRecords(dir?join(dir,'jobs'):undefined);this.budget=new DailyBudget(options.dailyLimit??dailyLimitDefault('aiDailyLimit'),dir?join(dir,'usage'):undefined);this.builtinBudget=new DailyBudget(builtinDailyLimit,dir?join(dir,'builtin-usage'):undefined);this.builtinTotal=new DailyBudget(builtinTotalLimit,dir?join(dir,'builtin-total'):undefined);
    for(const {id,value}of this.records.entries()){
      if(value.expires<Date.now()){this.records.delete(id);continue;}
      let config=options.resolve(value.owner);if(!config?.ai)continue;
      if(value.request)config={...config,ai:{...config.ai,sharePublic:true}};
      config={...config,...(value.playbackVideo?{playbackVideo:value.playbackVideo}:{})};
      const resumedConfig=config,job:Job={...value,id,config,load:async()=>{
        const saved=this.records.get(id);if(!saved)throw Error('Subtitle ticket expired');
        return saved.sourceText??(saved.sourceUrl?this.loadOffered(job,saved.sourceUrl,resumedConfig):saved.embeddedTarget?this.loadPreferredSource(job):saved.queueTarget&&this.queueResolver?this.resolveQueued(job,resumedConfig,saved.queueTarget):Promise.reject(Error('Choose the source again to resume')));
      }};
      if(value.status==='running')job.status='queued';
      if(this.activeCount()>=globalQueueLimit()||[...this.jobs.values()].reduce((n,j)=>n+this.jobBytes(j),0)+this.jobBytes(job)>MAX_JOB_BYTES){job.sourceText=undefined;job.status='failed';job.error='Queue capacity reached after restart. Retry to resume saved input.';}
      this.jobs.set(id,job);if(job.ticketKey)this.jobKeys.set(job.ticketKey,id);
      if(job.configHash!==digest(JSON.stringify(config.ai))&&job.status==='queued'){job.status='failed';job.error='Settings changed. Retry with your saved configuration.';this.persist(job);}
      this.pruneJobs();
    }
    // Jobs that were already started survive restarts; dormant discovery tickets stay free.
    this.pruneJobs();
    const cleanup=setInterval(()=>{try{this.pruneJobs();}catch{console.warn(JSON.stringify({event:'job_cleanup_failed'}));}},60000);cleanup.unref();
    const timer=setTimeout(()=>{for(const job of this.jobs.values())if(job.status==='queued'&&(job.sourceText||job.sourceUrl||job.queueTarget||job.embeddedTarget))void this.run(job).catch(()=>{});},1000);timer.unref();
  }
  private lastDiskPrune=0;
  private queueReservations=new Map<string,number>();
  reserveQueue(owner:string,count:number,limit:number):()=>void{
    if(this.activeCount(owner)+(this.queueReservations.get(owner)??0)+count>limit)throw Error('Finish your queued jobs before adding more');
    this.queueReservations.set(owner,(this.queueReservations.get(owner)??0)+count);let released=false;
    return ()=>{if(released)return;released=true;const remaining=(this.queueReservations.get(owner)??0)-count;if(remaining>0)this.queueReservations.set(owner,remaining);else this.queueReservations.delete(owner);};
  }
  private forgetJob(id:string,job:Job){this.records.delete(id);this.jobs.delete(id);if(job.ticketKey)this.jobKeys.delete(job.ticketKey);}
  private jobBytes(job:Job){return Buffer.byteLength(job.sourceText??'')+Buffer.byteLength(job.result?.srt??'');}
  private pruneJobs(reserve=0,extraBytes=0){
    if(Date.now()-this.lastDiskPrune>=60000){this.lastDiskPrune=Date.now();for(const {id,value} of this.records.entries())if(value.expires<=Date.now()&&!this.jobs.get(id)?.pending)this.forgetJob(id,this.jobs.get(id)??value as Job);}
    for(const [id,job]of this.jobs)if(job.expires<=Date.now()&&!job.pending)this.forgetJob(id,job);
    let bytes=[...this.jobs.values()].reduce((n,j)=>n+this.jobBytes(j),0);
    const full=()=>this.jobs.size+reserve>MAX_JOBS||bytes+extraBytes>MAX_JOB_BYTES;
    // Dormant discovery tickets (never started, memory only) go first, so a burst
    // of Stremio list requests cannot evict other installations' job history.
    for(const pass of [true,false])for(const [id,job]of this.jobs){if(!full())break;if(job.pending||job.status==='queued'||job.status==='running'||(pass&&job.status!==undefined))continue;bytes-=this.jobBytes(job);this.forgetJob(id,job);}
    if(reserve&&full())throw Error('Translation queue is full. Retry shortly.');
  }
  /** Discovery tickets stay in memory until started; only started jobs reach disk. */
  private persist(job:Job){if(!job.id||job.status===undefined)return;const {load:_load,config:_config,pending:_pending,result:_result,partial:_partial,alignedSource:_aligned,...value}=job;this.records.put(job.id,value);}
  /** The app budget follows the key; a keyless OpenAI-compatible install counts on its own (never one shared budget). */
  private identity(config:Config,owner=''){return config.ai?digest(config.ai.provider+':'+(config.ai.apiKey||'keyless:'+(config.ai.baseUrl??'')+':'+owner)):'';}
  usage(owner:string,config:Config){const status=this.budget.status(this.identity(config,owner)||owner);return{...status,...(bypassAppLimits(owner)?{enforced:false}:{}),enabled:!!config.ai&&!config.ai.builtin,...(!config.ai||config.ai.builtin?{remaining:0}:{}),providerLimits:'Separate provider limits may also apply'};}
  /** Only the owner's own OpenRouter key: the server's built-in key's balance is the operator's business. */
  async providerUsage(config:Config){const candidate=config.ai?.provider==='openrouter'&&!config.ai.builtin?config.ai:undefined;if(!candidate)return undefined;try{return projectAllowance((await openRouterAccount(candidate.apiKey,this.options.fetch??fetch)).data);}catch{return{available:false,provider:'openrouter'};}}
  activeCount(owner?:string){return [...this.jobs.values()].filter(j=>(owner===undefined||j.owner===owner)&&!j.cancelled&&(!!j.pending||j.status==='queued'||j.status==='running')).length;}
  activity(owner:string){return [...this.jobs.values()].filter(j=>j.owner===owner&&j.status).sort((a,b)=>(b.createdAt??0)-(a.createdAt??0)).slice(0,ACTIVITY_PAGE_LIMIT).map(j=>({id:j.id,title:j.metadata.title,mediaId:j.metadata.mediaId,mediaType:j.metadata.mediaType,release:j.metadata.release,createdAt:j.createdAt,status:j.status,startedAt:j.startedAt,completedAt:j.completedAt,sourceKind:j.sourceKind,sourceTiming:j.sourceTiming,error:j.error,progress:j.progress,retryAt:j.retryAt,...(j.resultId||j.result?{downloadUrl:'/ai/download/'+(j.resultId||j.result!.id)+'.srt'}:{})}));}
  async localizedActivity(owner:string,locale:'en'|'ar'){return Promise.all(this.activity(owner).map(async job=>{const media=await this.browse().resolve(job.mediaId?{mediaId:baseMediaId(job.mediaId),mediaType:job.mediaType}:{mediaType:job.mediaType,title:job.title,release:job.release},locale).catch(()=>null);return {...job,title:media?.title??job.title};}));}
  /** User-supplied text (uploads, pasted-link extraction) always stays private. */
  enqueue(owner:string,config:Config,subtitle:string,metadata:AIMetadata,sourceLanguage?:string,ip?:string,website=false){const text=normalizeSubtitle(subtitle);parseAISubtitles(text);const id=this.ticket(owner,config,metadata,async()=>text,digest(text),sourceLanguage,text);const job=this.jobs.get(id)!;job.sourceTrusted=false;if(website)job.website=true;if(ip)job.client=clientOf(ip);job.status='queued';this.persist(job);void this.run(job).catch(()=>{});return{status:'pending',id,statusUrl:'/ai/job/'+id+'.json'};}
  reportArtifact(owner:string,id:string){return this.service().report(id,this.scope(owner));}
  /** Admin dismissal of reports restores a hidden public file. */
  adminClearReports(id:string){return this.service().clearReports(id);}
  adminPublishArtifact(id:string){return this.service().publishArtifact(id);}
  adminReportStatus(id:string){return this.service().reportStatus(id);}

  async adminDeleteArtifact(id:string){
    const removed=await this.service().deleteArtifact(id);
    if(removed)for(const job of this.jobs.values())if(job.resultId===id||job.result?.id===id){
      job.result=undefined;job.resultId=undefined;job.cancelled=true;job.status='cancelled';job.error='Removed from cache by administrator';
      if(job.ticketKey)this.jobKeys.delete(job.ticketKey);this.persist(job);
    }
    return removed;
  }
  adminJobAction(id:string,action:string){const job=this.jobs.get(id);if(!job)throw Error('Job not found');
    if(action==='cancel'){if(job.resultId||job.result)throw Error('Job already completed');job.cancelled=true;job.status='cancelled';this.persist(job);}
    else if(action==='retry'){if(job.pending||job.resultId)throw Error('Job is already running or completed');const config=this.options.resolve(job.owner);if(!config?.ai)throw Error('Installation or AI connection is unavailable');job.cancelled=false;job.failures=0;job.retryAt=undefined;job.config=config;job.configHash=digest(JSON.stringify(config.ai));void this.run(job,true).catch(()=>{});}
    else throw Error('Unknown job action');return true;
  }
  private service(): AITranslationService {
    return this.serviceInstance ??= this.options.service ?? new AITranslationService({ cacheDir: this.options.cacheDir ?? process.env.AI_CACHE_DIR ?? './data/ai-subtitles', titleIds: titleIdLookup() });
  }
  private scope(owner: string): string { return digest('subsyncer-install:' + owner); }
  publicRevision(): number { return this.service().publicRevision(); }
  mediaMetadata(media:{id:string;type:string},locale='en') { return this.metadata().resolve({mediaId:baseMediaId(media.id),mediaType:media.type==='series'?'series':'movie'},locale); }
  async sourceContent(url:string,config:Config) { return this.loadSource(url,config); }
  async shared(config: Config, media: { id: string; type: string }, owner?: string): Promise<{ subtitles: RawSubtitle[]; localSubtitles: Map<string, string> }> {
    const subtitles: RawSubtitle[] = [], localSubtitles = new Map<string, string>();
    if (!config.publicUrl || !['movie', 'series'].includes(media.type)) return { subtitles, localSubtitles };
    const type = media.type as 'movie' | 'series';
    // AI files in the install's subtitle language only.
    const language = canonicalLanguage(config.ai?.targetLanguage ?? config.langPref[0] ?? 'ar'), lang = stremioLanguage(language);
    // The owner's private uploads come first and only ever reach this one installation.
    const own = owner ? await this.service().ownForMedia(this.scope(owner), media.id, type, language) : [];
    for (const item of own) {
      const url = config.publicUrl + '/ai/download/' + item.id + '.srt';
      subtitles.push({ id: 'own-ai:' + item.id, url, lang, releaseName: item.metadata.release || item.metadata.title || media.id,
        source: 'SubSyncer AI', origin: 'builtin', machineTranslated: true, sharedAi: true, aiProvider: item.provider });
      localSubtitles.set(url, item.srt);
    }
    // A sharing server first asks the hub for this title (at most 1.5 s here; a slower answer shows on the next request).
    if (this.shareReadBack) await Promise.race([this.shareReadBack(media.id, type, language).catch(() => 0), new Promise(resolve => setTimeout(resolve, 1500).unref?.())]);
    const items = (await this.service().publicForMedia(media.id, type, language)).filter(item => !own.some(o => o.contentHash === item.contentHash));
    const missingRelease = items.some(item => !item.metadata.release);
    const title = missingRelease ? (await this.metadata().resolve({ mediaId: baseMediaId(media.id), mediaType: media.type as 'movie' | 'series' }, config.resultLocale ?? 'en').catch(() => null))?.title : undefined;
    for (const item of items) {
      const url = config.publicUrl + '/ai/download/' + item.id + '.srt';
      subtitles.push({ id: 'shared-ai:' + item.id, url, lang, releaseName: item.metadata.release || title || item.metadata.title || media.id,
        source: 'SubSyncer AI', origin: 'builtin', machineTranslated: true, sharedAi: true, aiProvider: item.provider });
      localSubtitles.set(url, item.srt);
    }
    return { subtitles, localSubtitles };
  }
  private valid(job: Job): boolean {
    const current = this.options.resolve(job.owner);
    return !!current?.ai && !!job.config.ai && !job.cancelled && digest(JSON.stringify(job.request?{...current.ai,sharePublic:true}:current.ai)) === (job.configHash??digest(JSON.stringify(job.config.ai)));
  }
  private spend(config: Config, owner:string, viewer?:string): void {
    if(!config.ai?.builtin){this.budget.reserve(this.identity(config,owner),Date.now(),bypassAppLimits(owner));return;}
    if(bypassAppLimits(owner))return;
    // Both the install and the viewer's address must have allowance left; a new install on the same address shares it.
    const keys=['install:'+owner,...(viewer?['viewer:'+viewer]:[])];
    for(const key of keys){const status=this.builtinBudget.status(key);if(!status.remaining)throw new DailyLimitError(status.resetAt);}
    const total=this.builtinTotal.status('all');if(!total.remaining)throw new DailyLimitError(total.resetAt);
    for(const key of keys)this.builtinBudget.reserve(key);
    this.builtinTotal.reserve('all');
  }
  private ticket(owner: string, config: Config, metadata: AIMetadata, load: () => Promise<string>, identity?: string,sourceLanguage?:string,sourceText?:string): string {
    metadata = {...metadata,removeCredits:config.removeCredits !== false};
    const key = digest(JSON.stringify([owner, config.ai, metadata, identity, AI_PROMPT_VERSION]));
    const prior = this.jobKeys.get(key);
    if (prior && this.jobs.get(prior)?.expires! > Date.now()) return prior;
    this.pruneJobs(1,Buffer.byteLength(sourceText??''));
    const id = randomBytes(24).toString('base64url');
    const sourceUrl=identity?.startsWith('http')?identity:undefined;
    const job:Job={id,ticketKey:key,owner,config,configHash:digest(JSON.stringify(config.ai)),metadata,load,sourceLanguage,sourceText,sourceUrl,...(sourceUrl?{sourceTrusted:this.trustedSourceUrl(sourceUrl,config)}:{}),createdAt:Date.now(),updatedAt:Date.now(),expires:Date.now()+7*86400000};this.jobs.set(id,job);this.persist(job);
    this.jobKeys.set(key, id);
    return id;
  }
  private async loadEmbedded(owner:string,config:Config,hint:RequestExtras,media:EmbeddedMedia,onPrefix?:(subtitle:string,language:string)=>void):Promise<EmbeddedTextValue&{videoHash:string;trusted:boolean}>{
    // One budget for discovery, fingerprinting and extraction; paced range reads need minutes on long episodes.
    const deadline=Date.now()+480000;let lastError:unknown;
    // Per install: one install's failure (on a file it chose) never makes another install skip its own read.
    const failedKey=(id:string)=>digest('owner:'+owner)+':'+id.toLowerCase()+':'+media.id+':'+(media.originalLanguage??'');
    const failedRecently=(id:string)=>{const until=this.embeddedFailures.get(failedKey(id));if(until&&until<=Date.now())this.embeddedFailures.delete(failedKey(id));return !!until&&until>Date.now();};
    const skipped=()=>{console.log(JSON.stringify({event:'ai_embedded_extraction_skipped',mediaId:media.id,reason:'failed_recently'}));return new TimingError('Embedded subtitles could not be read from this video recently','sample_budget',false);};
    const completed=(saved:EmbeddedTextValue,extra:Record<string,unknown>)=>console.log(JSON.stringify({event:'ai_embedded_extraction_completed',mediaId:media.id,language:saved.language,cues:parseAISubtitles(saved.subtitle).length,...extra}));
    // A known exact file whose text was already extracted needs no video request at all.
    if(hint.videoHash&&/^[a-f0-9]{16}$/i.test(hint.videoHash)){
      for(const scope of [undefined,owner]){
        const saved=this.embeddedText.get(this.embeddedTextKey('hash',hint.videoHash,media,scope));
        if(saved){completed(saved,{bytes:0,requests:0,cached:true,shared:scope===undefined});return {...saved,videoHash:hint.videoHash.toLowerCase(),trusted:scope===undefined};}
      }
      if(failedRecently('hash:'+hint.videoHash))throw skipped();
    }
    const files=await beforeDeadline(findVideoFiles(config,hint,media.type,media.id),deadline,()=>[]);
    const basename=(name:string)=>name.replace(/\\/g,'/').split('/').at(-1)?.toLowerCase();
    for(const file of files){
      if(Date.now()>=deadline)break;
      if(!hint.videoHash&&(!hint.filename||basename(file.name)!==basename(hint.filename)||(hint.videoSize&&file.size&&file.size!==hint.videoSize)))continue;
      // Only TorBox files can ever be confirmed into the shared entry; the account is the requesting install's own.
      const torbox=file.source==='torbox',account=torbox&&config.torboxApiKey?digest('torbox:'+config.torboxApiKey):undefined;
      const reader=webdavReader(file,new VideoReader(file.url,(config.streamAddons??[]).map(url=>new URL(url).origin),32*1024*1024,Math.max(1,deadline-Date.now()),file.source==='torbox'||file.source==='premiumize'||file.source==='realdebrid'||file.source==='alldebrid'?[new URL(file.url).origin]:[],undefined,[],(file.source==='realdebrid'||file.source==='alldebrid')&&homeServer()));
      let stage='fingerprint',hash='',fingerprint='';
      try{
        const head=await reader.read(0,65535),tail=await reader.read(head.size-65536,head.size-1,head.url);
        hash=videoHash(head.size,head.bytes,tail.bytes);
        if(hint.videoHash&&hash!==hint.videoHash.toLowerCase())continue;
        if(!hint.videoHash&&hint.videoSize&&head.size!==hint.videoSize)continue;
        // The OpenSubtitles hash is a forgeable checksum; cache identity uses SHA-256 of the same bytes.
        fingerprint=videoFingerprint(head.size,head.bytes,tail.bytes);
        stage='text';
        for(const lookup of [undefined,owner]){
          const saved=this.embeddedText.get(this.embeddedTextKey('fingerprint',fingerprint,media,lookup));
          if(saved){completed(saved,{bytes:reader.bytesRead,requests:reader.requestCount,cached:true,shared:lookup===undefined});return {...saved,videoHash:hash,trusted:lookup===undefined};}
        }
        if(failedRecently('fp:'+fingerprint))throw skipped();
        const cached=await this.embeddedSources.getOrLoad(digest('owner:'+owner)+':'+fingerprint+':'+media.id+':'+(media.originalLanguage??''),()=>this.extractionWork.run(owner,async()=>{
          const result=await beforeDeadline(embeddedText(reader,head.url,head.size,{originalLanguage:media.originalLanguage,deadlineAt:deadline,...(onPrefix?{prefixCues:EMBEDDED_PREFIX_CUES,onPrefix}:{}),onDiagnostic:event=>console.log(JSON.stringify({event:'ai_embedded_extraction',mediaId:media.id,...event,bytes:reader.bytesRead}))}),deadline,()=>{throw new TimingError('Embedded subtitle extraction timed out','timeout',true);});
          return {body:JSON.stringify(result),ttlMs:3600000};
        },deadline));
        const result=JSON.parse(cached),value:EmbeddedTextValue={subtitle:result.subtitle,language:result.language,...(result.name?{name:result.name}:{})};
        const trusted=torbox&&this.witnessEmbedded(fingerprint,media,owner,account,value.subtitle);
        try{
          for(const scope of trusted?[undefined,owner]:[owner]){
            this.embeddedText.set(this.embeddedTextKey('fingerprint',fingerprint,media,scope),value);
            this.embeddedText.set(this.embeddedTextKey('hash',hash,media,scope),value);
          }
        }catch{/* The cache is an optimization. */}
        completed(value,{bytes:reader.bytesRead,requests:reader.requestCount,batched:reader.supportsMultipart,shared:trusted});
        return {...value,videoHash:hash,trusted};
      }catch(error){lastError=error;console.warn(JSON.stringify({event:'ai_embedded_extraction_failed',mediaId:media.id,stage,bytes:reader.bytesRead,requests:reader.requestCount,...timingFailure(error)}));
        // A failure that retrying cannot fix (no index for the text track, paced reads too slow): remember it for this file.
        if(stage==='text'&&error instanceof TimingError&&!error.retryable){for(const id of ['hash:'+hash,'fp:'+fingerprint])this.embeddedFailures.set(failedKey(id),Date.now()+EMBEDDED_FAILURE_MS);while(this.embeddedFailures.size>5000)this.embeddedFailures.delete(this.embeddedFailures.keys().next().value!);}
      }finally{reader.close();}
    }
    if(lastError)throw lastError;
    throw new TimingError('No usable embedded text subtitle was found in the matching video','no_candidates',true);
  }
  /** Align an outside source to the video before translating. A source from a different film or cut (or a video
   *  file whose name says another year) is never translated: the video's own text track is used instead, or the job stops. */
  private async fitSource(job:Job,source:string):Promise<string>{
    const target=job.externalTarget??job.embeddedTarget;
    if(job.sourceKind==='embedded'||!target)return source;
    if(target.media.type==='movie'&&target.hint.filename){
      const meta=await beforeDeadline(this.mediaMetadata(target.media).catch(()=>null),Date.now()+3000,()=>null);const fileYear=filenameYearConflict(target.hint.filename,meta?.year,meta?.title);
      if(fileYear){console.log(JSON.stringify({event:'ai_source_rejected',mediaId:target.media.id,reason:'video_year',fileYear}));throw new SourceMismatchError(fileYear);}
    }
    if(job.alignedSource!==undefined&&job.alignedSource===source&&job.sourceTiming){
      job.alignedSource=undefined;
      console.log(JSON.stringify({event:'ai_source_timing',mediaId:target.media.id,...job.sourceTiming,prechecked:true}));
      return source;
    }
    if(!job.config.verify||!job.config.autoShift||!(target.hint.videoHash||target.hint.filename||job.config.playbackVideo))return source;
    let aligned:{body:string;status:string;agreement?:number;offset:number;rate:number;misplaced?:Array<{start:number;cues:number}>};
    try{
      const timing=this.sourceTiming??=new VideoTimingService({waitMs:10000});
      const prepared=await beforeDeadline(timing.prepare({...job.config,playbackDeadlineAt:undefined},target.hint,target.media.type,target.media.id),Date.now()+10000,()=>null);
      aligned=await checkAISource(source,prepared?.reference??null);
    }catch{aligned={body:source,status:'unconfirmed',offset:0,rate:1};}
    job.sourceTiming={status:aligned.status,agreement:aligned.agreement,offset:aligned.offset,rate:aligned.rate};
    console.log(JSON.stringify({event:'ai_source_timing',mediaId:target.media.id,...job.sourceTiming}));
    if(aligned.misplaced?.length){
      // Part of the source sits elsewhere in this video: the video's own text track has native timing, so prefer it.
      console.log(JSON.stringify({event:'ai_source_misplaced',mediaId:target.media.id,sections:aligned.misplaced.slice(0,5)}));
      job.embeddedTarget??={hint:{...target.hint},media:{...target.media}};
      try{return await this.useEmbedded(job,'source_misplaced');}catch{return aligned.body;}
    }
    if(aligned.status!=='mismatch')return aligned.body;
    console.log(JSON.stringify({event:'ai_source_rejected',mediaId:target.media.id,reason:'timing_mismatch'}));
    job.embeddedTarget??={hint:{...target.hint},media:{...target.media}};
    try{return await this.useEmbedded(job,'source_mismatch');}
    catch{throw new SourceMismatchError();}
  }
  /** Use the matching video's own text subtitle; its timing is native to the file. */
  private async useEmbedded(job:Job,reason:string):Promise<string>{
    const target=job.embeddedTarget!;
    // Own keys only: the built-in key's allowance is charged when the full translation starts.
    const onPrefix=job.config.ai&&!job.config.ai.builtin?(srt:string,language:string)=>{
      console.log(JSON.stringify({event:'ai_embedded_prefix',mediaId:target.media.id,cues:parseAISubtitles(srt).length,language}));
      const subtitle=job.config.removeCredits===false?srt:stripAds(srt).content;
      castGenders(job.metadata.mediaId,job.metadata.mediaType).then(characters=>this.service().preview(subtitle,{...job.config.ai!,sourceLanguage:language==='und'?'auto':language},{scope:this.scope(job.owner),title:job.metadata.title,characters}))
        .then(partial=>{if(partial&&!job.result&&!job.resultId&&!job.partial){job.partial=partial;console.log(JSON.stringify({event:'ai_preview_ready',mediaId:target.media.id}));}})
        .catch(error=>console.warn(JSON.stringify({event:'ai_preview_failed',mediaId:target.media.id,error:error instanceof Error?error.message:'unknown'})));
    }:undefined;
    const result=await this.loadEmbedded(job.owner,job.config,target.hint,target.media,onPrefix);
    job.sourceKind='embedded';job.sourceTrusted=result.trusted;job.sourceLanguage=result.language==='und'?'auto':result.language;
    target.hint={...target.hint,videoHash:result.videoHash};
    job.metadata.source=digest('embedded:'+result.videoHash+':'+result.language);
    job.metadata.release=target.hint.filename||target.media.title||target.media.id;
    this.persist(job);
    console.log(JSON.stringify({event:'ai_source_selected',mediaId:target.media.id,source:'embedded',reason,language:job.sourceLanguage}));
    return result.subtitle;
  }
  /** External subtitles first (synced in run() when correctable); embedded text only when none loads. */
  private async loadPreferredSource(job:Job):Promise<string>{
    const target=job.embeddedTarget!;
    if(!this.valid(job))throw Error('Installation revoked or AI configuration changed');
    // AI_SOURCE=embedded (testing): translate only the video's own text track, never an external file.
    if(process.env.AI_SOURCE?.trim()==='embedded')return this.useEmbedded(job,'embedded_only');
    try{
      if(!this.queueResolver)throw Error('External subtitle search is unavailable');
      const subtitle=await this.resolveQueued(job,job.config,{mediaId:target.media.id,type:target.media.type==='series'?'series':'movie',extras:{...target.hint}});
      job.sourceKind='external';job.sourceLanguage='auto';job.metadata.source=digest('external-auto:'+target.media.id);
      job.metadata.release=target.hint.filename||target.media.title||target.media.id;
      this.persist(job);
      console.log(JSON.stringify({event:'ai_source_selected',mediaId:target.media.id,source:'external',language:'auto'}));
      return subtitle;
    }catch(error){
      try{return await this.useEmbedded(job,'no_external');}
      catch(embeddedError){console.warn(JSON.stringify({event:'ai_embedded_unavailable',mediaId:target.media.id,reason:'no_external',...timingFailure(embeddedError)}));
        // No external source and a video whose text cannot be read: automatic restarts would only repeat both.
        const noSource=error instanceof Error&&isNoSourceMessage(error.message);
        // A source that did not answer, or a passing fault of the video's host (TorBox HTTP 500, a timeout): run() tries again
        // shortly, and the row stays in the list. Prod 2026-12-20/21: 54 jobs ended here, many of them for good.
        const down=timingFailure(embeddedError),embeddedBusy=down.retryable&&['http_error','rate_limited','network_error','timeout','queue_full'].includes(down.code);
        if(noSource&&(job.failures??0)<SOURCE_BUSY_RESTARTS&&(embeddedBusy||isSourceBusy(error)))throw markSourceBusy(error);
        if(noSource){this.noSource.set(target.media.id+'|'+(job.config.ai?.targetLanguage??''),Date.now()+NO_SOURCE_HIDE_MS);while(this.noSource.size>5000)this.noSource.delete(this.noSource.keys().next().value!);}
        if(embeddedError instanceof TimingError&&!embeddedError.retryable&&(error instanceof SourceMismatchError||noSource))Object.assign(error,{sourceExhausted:true});
        throw error;}
    }
  }
  offerExternalPreferred(owner:string,config:Config,hint:RequestExtras,media:EmbeddedMedia):RawSubtitle[]{
    if(!config.ai||!config.publicUrl||!hasVideoConnection(config)||(!config.playbackVideo&&!hint.filename&&(!hint.videoHash||!/^([a-f0-9]{16})$/i.test(hint.videoHash))))return[];
    const hidden=media.id+'|'+config.ai.targetLanguage;
    if((this.noSource.get(hidden)??0)>Date.now())return[];
    this.noSource.delete(hidden);
    const release=hint.filename||media.title||media.id,sid=media.id.split(':'),metadata:AIMetadata={mediaId:media.id,mediaType:media.type==='series'?'series':'movie',title:media.title||release,release,source:digest('external-preferred:'+JSON.stringify(hint)),...(sid.length===3?{season:Number(sid[1]),episode:Number(sid[2])}:{})};
    const id=this.ticket(owner,config,metadata,async()=>this.loadPreferredSource(this.jobs.get(id)!), 'external-preferred:'+media.id+':'+JSON.stringify(hint)+':'+(media.originalLanguage??'')),job=this.jobs.get(id)!;
    // Retain the persisted field name so older unfinished tickets remain readable.
    job.embeddedTarget={hint:{...hint},media:{...media}};job.playbackVideo=config.playbackVideo;this.persist(job);
    const label=buildAIResultLabel(config.ai.provider,release,config.resultLocale??'en',config.resultRankStart??0,config.resultRankTotal??2,[],config.resultFormat,stremioLanguage(config.ai.targetLanguage));
    return[{id:config.relabel?label:'external-ai:'+id,url:config.publicUrl+'/ai/job/'+id+'.srt',lang:stremioLanguage(config.ai.targetLanguage),label,releaseName:release,machineTranslated:true,origin:'builtin'}];
  }
  /**
   * Shared-catalog eligibility: our own provider tickets, shift wrappers around them, or the
   * operator's upstream addons. A user's own addon rows are owner-only.
   */
  private trustedSourceUrl(raw:string,config:Config,depth=0):boolean{
    if(depth>2)return false;
    let url:URL;try{url=new URL(raw);}catch{return false;}
    const publicUrl=config.publicUrl??this.base.publicUrl;
    if(publicUrl&&url.origin===new URL(publicUrl).origin){
      if(/^\/file\/[A-Za-z0-9_-]{32}\.srt$/.test(url.pathname))return true;
      const shift=parseShiftPath(url.pathname);
      return !!shift&&this.trustedSourceUrl(shift.url,config,depth+1);
    }
    return this.base.upstreamBases.some(base=>{try{return new URL(base).origin===url.origin;}catch{return false;}});
  }
  isTrustedSourceUrl(url:string,config:Config){return this.trustedSourceUrl(url,config);}
  private async loadSource(raw: string, config: Config, depth = 0): Promise<string> {
    if (depth > 2) throw Error('Nested subtitle source');
    const url = new URL(raw);
    if (config.publicUrl && url.origin === new URL(config.publicUrl).origin) {
      const file = /^\/file\/([A-Za-z0-9_-]{32})\.srt$/.exec(url.pathname);
      if (file) { const body = await this.providers.download(file[1]!); if (body === null) throw Error('Subtitle ticket expired'); return body; }
      const shift = parseShiftPath(url.pathname);
      if (shift) {
        // the same cleanup and timing fix the shift route serves (one implementation: rewriteSubtitle)
        // speaker labels stay in the AI's input: who speaks (and to whom) picks the gender forms
        return rewriteSubtitle(await this.loadSource(shift.url, config, depth + 1), shift, { keepSpeakerLabels: true });
      }
      throw Error('Unsupported local source');
    }
    const response = await (this.options.fetch ?? publicFetch)(raw, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) { await response.body?.cancel().catch(() => {}); throw [401, 403, 404, 410].includes(response.status) ? new ProviderError(response.status) : Error('Source subtitle unavailable'); }
    const bytes = await readBoundedBody(response,1_000_000);
    if (bytes.byteLength > 1_000_000) throw Error('Source subtitle too large');
    return decodeSubtitle(Buffer.from(bytes), config.ai?.sourceLanguage).text;
  }
  /** A picked subtitle's file; when the site refuses it (or it is gone), the best other source for the same video. */
  private async loadOffered(job:Job|undefined,url:string,config:Config):Promise<string>{
    try{return await this.loadSource(url,config);}
    catch(error){
      const target=job?.externalTarget;
      if(!job||!target||!this.queueResolver)throw error;
      console.log(JSON.stringify({event:'ai_source_fallback',mediaId:target.media.id,reason:error instanceof ProviderError?'http_'+error.status:'load_failed'}));
      try{const text=await this.resolveQueued(job,job.config,{mediaId:target.media.id,type:target.media.type==='series'?'series':'movie',extras:{...target.hint}});job.sourceLanguage='auto';this.persist(job);return text;}
      catch{throw error;}
    }
  }
  offer(owner: string, config: Config, subtitles: Array<{ id: string; url: string; label?: string }>, sources: RawSubtitle[], media: { id: string; type: string; title?:string },hint:RequestExtras={}): RawSubtitle[] {
    if (!config.ai || !config.publicUrl) return [];
    const accepted: RawSubtitle[] = [];
    for (const row of subtitles.slice(0, 2)) {
      const source = sources.find(s => s.id === row.id);
      if (!source) continue;
      const release = String(source.releaseName ?? source.fileName ?? source.title ?? '').slice(0, 240);
      const sid = /^(tt\d+):(\d+):(\d+)$/.exec(media.id);
      const metadata: AIMetadata = { title: String(source.title ?? release ?? media.id).slice(0, 240) || media.id, mediaId: media.id, mediaType: media.type === 'series' ? 'series' : 'movie', release, source: digest(JSON.stringify([source.id,hint])), ...(sid ? { season: Number(sid[2]), episode: Number(sid[3]) } : {}) };
      const token: string = this.ticket(owner, config, metadata, () => this.loadOffered(this.jobs.get(token), row.url, config), row.url,canonicalLanguage(source.lang));
      // Provenance comes from the row itself (set only by our own adapters); its URL may already be a selection or repair link.
      const job=this.jobs.get(token)!;job.externalTarget={hint:{...hint},media:{...media}};job.sourceTrusted=isTrustedSubtitleOrigin(source)||job.sourceTrusted===true;this.persist(job);
      const label = buildAIResultLabel(config.ai.provider,release||media.title||media.id,config.resultLocale??'en',(config.resultRankStart??0)+accepted.length,config.resultRankTotal??2,[],config.resultFormat,stremioLanguage(config.ai.targetLanguage));
      const id = config.relabel ? label : 'ai:' + token;
      accepted.push({ id, url: config.publicUrl + '/ai/job/' + token + '.srt', lang: stremioLanguage(config.ai.targetLanguage), label, releaseName: release, origin: 'builtin' });
    }
    return accepted;
  }
  /** An offered row the website's Translate page started (offer() makes the job; it runs when its link is opened). */
  markWebsite(url:string){const token=/\/ai\/job\/([\w-]+)\.srt$/.exec(url)?.[1],job=token?this.jobs.get(token):undefined;if(job&&!job.resultId&&!job.request){job.website=true;this.persist(job);}}
  startTitleBackfill(everyMs?:number){return this.service().startTitleBackfill(everyMs);}
  private making=new MakingList();
  /** A finished file of this title by the same model, the install's own or a shared one, when it fits this job's source. */
  private async readyMade(job:Job,source:string):Promise<AIArtifact|undefined>{
    const ai=job.config.ai!,{mediaId,mediaType}=job.metadata,scope=this.scope(job.owner);
    const files=[...await this.service().ownForMedia(scope,mediaId!,mediaType!,ai.targetLanguage),...await this.service().publicForMedia(mediaId!,mediaType!,ai.targetLanguage)]
      .filter(a=>a.provider===ai.provider&&a.model===ai.model&&a.metadata.source!=='upload');
    for(const file of files.slice(0,8)){
      const fit=await fitToSource(file.srt,source).catch(()=>null);
      if(fit)return fit.moved?this.service().keepRetimed(file,fit.body,scope,job.metadata):{...file,cacheHit:true};
    }
    return undefined;
  }
  /**
   * The built-in key pays once for an episode: a job takes a finished file that fits its video, or waits for a fitting one
   * that is being made (the same episode picked from two releases), before it translates itself. 2026-12-31: one viewer's
   * three releases of one episode were a third of the day's cost. An install's own key keeps translating what it is told.
   */
  private async readyOrMine(job:Job,source:string):Promise<{ready:AIArtifact}|{mine?:Making;waited?:boolean}>{
    const ai=job.config.ai!,{mediaId,mediaType}=job.metadata;
    if(!ai.builtin||ai.dialect||job.website||job.request||!mediaType||!/^tt\d+(?::\d+:\d+)?$/.test(mediaId??''))return {};
    const key=JSON.stringify([mediaType,mediaId,ai.targetLanguage,ai.model]),asked=new Set<Making>();let waited=false;
    for(;;){
      const ready=await this.readyMade(job,source).catch(()=>undefined);
      if(ready){console.log(JSON.stringify({event:'ai_translation_reused',mediaId,waited}));return {ready};}
      const run=this.making.next(key,job.owner,asked);
      if(!run)break; // nothing is awaited from here until this job is in the list
      asked.add(run);
      const fit=await fitToSource(run.source,source).catch(()=>null);
      if(!fit)continue;
      waited=true;console.log(JSON.stringify({event:'ai_translation_waits',mediaId}));
      // Lines so far are shown only when they need no move to sit on this video.
      const show=(part:string)=>{job.partial=part;};
      if(!fit.moved){if(run.part)show(run.part);run.watchers.add(show);}
      await run.ended;run.watchers.delete(show);job.partial=undefined;
      if(!this.valid(job))throw Error('Installation revoked or AI configuration changed');
    }
    return {mine:this.making.start(key,job.owner,ai.sharePublic===true&&job.sourceTrusted===true,source),waited};
  }
  /** Start or join a job. Automatic starts respect the backoff and MAX_JOB_RESTARTS; explicit retries only the backoff. */
  private async run(job: Job, explicit = false): Promise<AIArtifact> {
    if (job.result) {this.completeRequest(job,job.result);return job.result;}
    if(job.resultId){const result=await this.service().lookup(job.resultId);if(result){this.completeRequest(job,result);return result;}}
    if (job.pending) return job.pending;
    if (!this.valid(job)){if(!job.cancelled){job.status='failed';job.error='Installation revoked or AI configuration changed';this.persist(job);}throw Error('Installation revoked or AI configuration changed');}
    if(job.status==='failed'&&job.retryAt&&job.retryAt>Date.now())throw new RetryLaterError(job.retryAt);
    // A key the provider refused is held back from new provider calls (an explicit Retry always tries). The service asks
    // only once no cached translation answers, so a held-back key never hides a finished file.
    const gateKey=keyGateId(job.owner,job.config.ai);
    const keyGate=()=>{const gate=gateKey?this.keyGates.get(gateKey):undefined;if(!gate)return;if(gate.until<=Date.now()){this.keyGates.delete(gateKey!);return;}if(!explicit)throw new KeyGateError(gate);};
    // after MAX_JOB_RESTARTS failures only the activity page's Retry starts it again — until a day has passed (a used-up
    // daily quota is back by then), when picking it in the player tries once more
    // The server's built-in key is charged once per job, so its retries (even the explicit Retry) share the same cap:
    // otherwise a batch that keeps failing would be re-sent, at the operator's cost, without limit.
    if((!explicit||job.config.ai?.builtin===true)&&job.status==='failed'&&(job.failures??0)>=MAX_JOB_RESTARTS){
      if(Date.now()-(job.failedAt??0)<FAILED_RESTART_AFTER_MS)throw Error(job.error??'Translation failed. Retry from your activity page.');
      job.failures=MAX_JOB_RESTARTS-1;
    }
    // queueLimit is per installation and addressQueueLimit per client address; bulk queue targets stop at BULK_QUEUE_SHARE
    // of globalQueueLimit, so the rest stays free for viewers' picks and uploads whatever a few installs have queued.
    const others=[...this.jobs.values()].filter(j=>j!==job&&!j.cancelled&&(!!j.pending||j.status==='queued'||j.status==='running'));
    const bulk=job.queueTarget!==undefined,global=globalQueueLimit();
    const full=others.length>=global||(bulk&&others.length>=Math.floor(global*BULK_QUEUE_SHARE))?'Translation queue is full. Retry shortly.'
      :job.client&&others.filter(j=>j.client===job.client).length>=addressQueueLimit()?'Too many translations are queued from your network. Wait for a job to finish.'
      :others.filter(j=>j.owner===job.owner).length>=queueLimit()?'Your translation queue is full. Wait for a job to finish.':'';
    if(!bypassAppLimits(job.owner)&&full){job.status='failed';job.error=full;this.persist(job);throw Error(job.error);}
    const started = Date.now();job.startedAt=started;job.completedAt=undefined;job.retryAt=undefined;job.problem=undefined;job.status='queued';job.error=undefined;job.mismatchYear=undefined;this.persist(job);
    // Searching for or extracting the source never holds one of the AI slots.
    const loaded=job.sourceText!==undefined?Promise.resolve(job.sourceText):this.searchWork.run(job.owner,()=>withLogInstall(job.owner,()=>job.load()),started+QUEUE_WAIT_MS,!bulk);
    // The fit check (and an embedded fallback) runs before an AI slot is taken: reading the video can take minutes.
    job.pending = loaded.then(text=>withLogInstall(job.owner,()=>this.fitSource(job,normalizeSubtitle(text)))).then(async text=>{job.sourceText=text;this.persist(job);
      const turn=await withLogInstall(job.owner,()=>this.readyOrMine(job,text));
      const finish=(result:AIArtifact)=>{
      job.result=undefined;job.partial=undefined;if(gateKey){this.keyGates.delete(gateKey);this.keyStrikes.delete(gateKey);}job.resultId=result.id;job.status='completed';job.failures=0;job.completedAt=Date.now();job.updatedAt=job.completedAt;console.log(JSON.stringify({event:'ai_translation_completed',mediaId:job.metadata.mediaId,source:job.sourceKind??'external',elapsedMs:job.completedAt-started,cacheHit:result.cacheHit,public:result.public}));job.sourceText=undefined;job.sourceUrl=undefined;job.error = undefined;this.persist(job);
      // Do not retain uploaded source text after a completed translation.
      const resultId=result.id;job.load=async()=>{const saved=await this.service().lookup(resultId);if(!saved)throw Error('Subtitle no longer available');return saved.srt;};
      this.completeRequest(job,result);
      if(result.public&&!result.cacheHit)for(const listener of this.artifactListeners)try{listener(result);}catch{/* Listeners are best effort. */}
      return result;
      };
      if('ready' in turn){if(!this.valid(job))throw Error('Installation revoked or AI configuration changed');return withLogInstall(job.owner,async()=>finish(turn.ready));}
      return this.work.run(job.owner,()=>withLogInstall(job.owner,async () => {
      // The run budget starts at admission, not while waiting behind other owners.
      const deadline=Date.now()+JOB_RUN_MS;
      if (!this.valid(job)) throw Error('Installation revoked or AI configuration changed');
      job.status='running';this.persist(job);const source = job.sourceText!;
      job.sourceUrl=undefined;this.persist(job);
      const subtitle = job.config.removeCredits === false ? source : stripAds(source).content;
      // Only provider- or TorBox-sourced text may enter the shared catalog; uploads stay private.
      const sharePublic=job.config.ai!.sharePublic===true&&job.sourceTrusted===true;
      const website=job.website===true&&!job.request;if(website)job.metadata={...job.metadata,source:'upload'};
      // The cast list with genders (TMDB), for names in the dialogue; a slow or missing list never holds the job up.
      // Arabic jobs also look up the genres (term packs) and a second-language subtitle for gender hints; both optional.
      const arabicJob=/^ar(?:-|$)/i.test(job.config.ai!.targetLanguage),mediaType=job.metadata.mediaType;
      // The played video's details: offered rows keep them as externalTarget, the preferred source (the main path when the
      // install reads its videos) as embeddedTarget. Both count.
      const playedHint=(job.externalTarget??job.embeddedTarget)?.hint;
      const oracleTask=arabicJob&&this.oracleResolver&&mediaType&&/^tt\d+(?::\d+:\d+)?$/.test(job.metadata.mediaId??'')
        ?beforeDeadline(this.oracleResolver(job.config,{mediaId:job.metadata.mediaId!,type:mediaType,extras:playedHint,source:subtitle}).catch(()=>undefined),Math.min(deadline,Date.now()+25000),()=>undefined):Promise.resolve(undefined);
      const [characters,facts,oracle]=await Promise.all([beforeDeadline(castGenders(job.metadata.mediaId,job.metadata.mediaType),Math.min(deadline,Date.now()+6000),()=>undefined),
        arabicJob?beforeDeadline(titleFacts(job.metadata.mediaId,job.metadata.mediaType),Math.min(deadline,Date.now()+6000),()=>undefined):Promise.resolve(undefined),oracleTask]);
      console.log(JSON.stringify({event:'ai_cast_list',mediaId:job.metadata.mediaId,characters:characters?characters.split(', ').length:0}));
      const result = await this.service().translate({deadlineAt:deadline, subtitle, characters, ...(facts?{titleFacts:facts}:{}), ...(oracle?{oracle}:{}), config: {...job.config.ai!,sourceLanguage:job.sourceLanguage??job.config.ai!.sourceLanguage}, scope: this.scope(job.owner), metadata: job.metadata, sharePublic, ...(website?{keepPrivate:true}:{}), beforeProvider:keyGate, beforeGenerate: () => { if (!this.valid(job)) throw Error('Installation revoked or AI configuration changed'); this.spend(job.config,job.owner,job.viewer); },onProgress:progress=>{job.progress=progress;job.updatedAt=Date.now();this.persist(job);},onPartial:srt=>{job.partial=srt;if(turn.mine){turn.mine.part=srt;for(const show of turn.mine.watchers)show(srt);}},shouldCancel:()=>!this.valid(job) });
      return finish(result);
    }),(turn.waited?Date.now():started)+QUEUE_WAIT_MS).finally(()=>turn.mine?.over());}).catch(err => {
      if(err instanceof KeyGateError){
        const gate=err.gate;job.partial=undefined;job.status=job.cancelled?'cancelled':'failed';job.problem=gate.problem;job.error=gate.error;job.retryAt=gate.until;job.failedAt=Date.now();job.mismatchYear=undefined;this.persist(job);
        console.log(JSON.stringify({event:'ai_key_blocked',provider:job.config.ai?.provider,model:job.config.ai?.model,problem:gate.problem,until:new Date(gate.until).toISOString()}));
        throw Error(job.error);
      }
      job.partial=undefined;job.status=job.cancelled?'cancelled':'failed';job.failures=(job.failures??0)+1;job.failedAt=Date.now();
      // Retrying cannot make another film's subtitle fit; only an explicit Retry (or a day later) tries again.
      if(err instanceof SourceMismatchError){job.failures=Math.max(job.failures,MAX_JOB_RESTARTS);job.mismatchYear=err.fileYear??0;}
      // The site refused or no longer has the picked file (and no other source loaded), or neither an external source nor
      // the video's own text track can be had: restarting would fail the same way.
      const refused=err instanceof ProviderError&&[401,403,404,410].includes(err.status);
      if(refused||(err as {sourceExhausted?:unknown})?.sourceExhausted===true)job.failures=Math.max(job.failures,MAX_JOB_RESTARTS);
      const backoff=Date.now()+Math.min(RETRY_MAX_MS,RETRY_BASE_MS*2**(job.failures-1));
      job.problem=err instanceof AIProviderError?problemOf(err.status,err.daily,err.kind):err instanceof DailyLimitError&&job.config.ai?.builtin?'builtin-day':undefined;
      // A Gemini per-day quota resets at midnight Pacific time: no retries before then (they would only fail again).
      const quotaReset=job.problem==='quota-day'&&job.config.ai?.provider==='gemini'?nextPacificMidnight():undefined;
      const providerRetry=quotaReset??(err instanceof AIProviderError?err.retryAt:err instanceof DailyLimitError?Date.parse(err.resetAt):undefined);
      job.retryAt=job.cancelled?undefined:Math.max(backoff,Number.isFinite(providerRetry)?providerRetry!:0);
      let hold=job.problem?KEY_GATE_MS[job.problem]:undefined;
      if(gateKey&&hold&&!job.cancelled&&(job.problem==='key'||job.problem==='model')){
        const strikes=(this.keyStrikes.get(gateKey)??0)+1;this.keyStrikes.delete(gateKey);this.keyStrikes.set(gateKey,strikes);
        while(this.keyStrikes.size>5000)this.keyStrikes.delete(this.keyStrikes.keys().next().value!);
        if(strikes<2)hold=KEY_GATE_FIRST_MS;
      }
      if(gateKey&&hold&&!job.cancelled){job.retryAt=Math.max(job.retryAt??0,Date.now()+hold);this.keyGates.set(gateKey,{problem:job.problem!,until:job.retryAt,error:(err as Error).message});
        while(this.keyGates.size>5000)this.keyGates.delete(this.keyGates.keys().next().value!);}
      job.error = refused ? 'The subtitle site refused the download; pick another subtitle.' : err instanceof AIProviderError||err instanceof SourceMismatchError ? err.message : err instanceof WorkDeadlineError ? 'Translation waited too long in the queue. Retry to resume saved progress.' : err instanceof Error && err.message==='Work queue full' ? 'Translation queue is full. Retry shortly.' : err instanceof Error && /Daily AI|revoked|No usable (embedded|source)|No external subtitle found|too much dialogue/.test(err.message) ? err.message : 'Translation failed. Check the source, provider key, model and quota, then retry.';
      // The viewer gets a generic line for unexpected errors; the log keeps what actually broke (keys and links masked).
      const cause=job.error.startsWith('Translation failed.')?failureCause(err):undefined;
      console.warn(JSON.stringify({ event: 'ai_translation_failed', provider: job.config.ai?.provider, model: job.config.ai?.model, error: job.error, ...(cause?{cause}:{}), ...(job.problem?{problem:job.problem}:{}), failures: job.failures, elapsedMs: Date.now() - started }));
      this.persist(job);
      // A busy provider or a per-minute limit passes on its own: resume from the saved batches at retryAt instead of
      // waiting for the viewer to pick the subtitle again (still bounded by MAX_JOB_RESTARTS).
      // No source found while something was down gets SOURCE_BUSY_RESTARTS more tries the same way.
      const sourceBusy=isSourceBusy(err)&&job.failures<=SOURCE_BUSY_RESTARTS;
      if((job.problem==='busy'||job.problem==='quota'||sourceBusy)&&!job.cancelled&&job.retryAt&&job.failures<MAX_JOB_RESTARTS){
        const restart=setTimeout(()=>{if(this.jobs.get(job.id!)===job&&job.status==='failed'&&!job.pending&&!job.cancelled)void this.run(job).catch(()=>{});},Math.max(1000,job.retryAt-Date.now()+50));restart.unref();
      }
      throw Error(job.error);
    }).finally(() => { job.pending = undefined; });
    return job.pending;
  }
  private send(req: IncomingMessage, res: ServerResponse, status: number, payload: unknown, type = 'application/json'): void {
    res.writeHead(status, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' });
    res.end(req.method === 'HEAD' ? undefined : typeof payload === 'string' ? (type === 'application/x-subrip' ? arabicRtl(payload) : payload) : JSON.stringify(payload));
  }
  private file(req: IncomingMessage, res: ServerResponse, item: AIArtifact, attachment: boolean, removeCredits = item.metadata.removeCredits !== false, latin = false): void {
    const title = (item.metadata.title || 'SubSyncer').replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 100);
    res.setHeader('Content-Disposition', (attachment ? 'attachment' : 'inline') + '; filename="' + title + '.' + item.targetLanguage + '.srt"');
    const body=removeCredits ? stripAds(item.srt).content : item.srt;
    this.send(req,res,200,item.targetLanguage==='ar'?formatArabic(body,{diacritics:true,genderMarks:true,...(latin?{latinDigits:true}:{numerals:true})}):body,'application/x-subrip');
  }
  requestInfo(token:string){const job=this.jobs.get(token);return job&&job.expires>Date.now()?{owner:job.owner,startsAI:!job.pending&&!job.result&&!job.resultId}:undefined;}
  async handle(req: IncomingMessage, res: ServerResponse, url: URL, ip?: string): Promise<boolean> {
    const path = url.pathname;
    const download = /^\/ai\/download\/([A-Za-z0-9_-]{32})\.srt$/.exec(path);
    const jobRoute = /^\/ai\/job\/([A-Za-z0-9_-]{32})\.(srt|json)$/.exec(path);
    const privateRoute = /^\/u\/([A-Za-z0-9_-]{32})(\/latest\/?|\/requests\/?|\/translate\/?|\/api\/subtitles\/latest|\/api\/ai\/(?:translate|activity|job-action))$/.exec(path);
    const publicRoute = ['/latest','/latest/','/requests','/requests/','/translate','/translate/','/api/subtitles/latest','/api/subtitles/trending','/api/subtitles/media'].includes(path);
    if (!download && !jobRoute && !privateRoute && !publicRoute) return false;
    if (req.method !== 'GET' && req.method !== 'HEAD' && !(['/api/ai/translate','/api/ai/job-action'].includes(privateRoute?.[2]??'') && req.method === 'POST')) { this.send(req, res, 405, { err: 'Method not allowed' }); return true; }
    try {
      if (download) {
        const item = await this.service().lookup(download[1]!);
        if (!item) this.send(req, res, 404, { err: 'Subtitle not found' });
        else this.file(req, res, item, true);
        return true;
      }
      if (jobRoute) {
        const job = this.jobs.get(jobRoute[1]!);
        if (!job || job.expires < Date.now() || !this.valid(job)) { this.send(req, res, 404, { err: 'Subtitle ticket expired. Refresh the subtitle list.' }); return true; }
        if(req.method==='HEAD'&&jobRoute[2]==='srt'){this.send(req,res,200,'','application/x-subrip');return true;}
        if (jobRoute[2] === 'json') {
          this.send(req, res, 200, (job.result||job.resultId) ? { status: 'completed', downloadUrl: '/ai/download/' + (job.result?.id||job.resultId) + '.srt' } : job.error ? { status: 'failed', err: job.error } : { status: job.pending ? 'in-progress' : 'pending',progress:job.progress,startedAt:job.startedAt,sourceKind:job.sourceKind,message:job.pending?'Translation is still processing. You can retry the same subtitle after it finishes.':'Select the AI subtitle to start translation.' });
        } else {
          res.setHeader('X-SubSyncer-Status-Url',path.replace('.srt','.json'));
          if(job.config.ai?.builtin&&ip&&!job.pending&&!job.result&&!job.resultId)job.viewer=clientOf(ip);    // an IPv6 /64 is one viewer
          // The address that starts a player's pick holds it in its share of the server queue (a bulk target keeps its requester).
          if(ip&&!job.queueTarget&&!job.pending&&!job.result&&!job.resultId)job.client=clientOf(ip);
          if(typeof res.once==='function')res.once('close',()=>{if(!res.writableEnded&&job.pending)console.log(JSON.stringify({event:'ai_client_disconnected',mediaId:job.metadata.mediaId,status:'processing'}));});
          // Players give up on slow subtitles, so answer within a few seconds: the file when it is
          // ready (or cached), otherwise one line asking to pick it again while the job keeps running.
          try {
            const work=this.run(job);let timer:NodeJS.Timeout|undefined;
            const ready=await Promise.race([work,new Promise<undefined>(resolve=>{timer=setTimeout(()=>resolve(undefined),this.options.selectionWaitMs??6000);})]).finally(()=>clearTimeout(timer));
            if(ready)this.file(req, res, ready, true, job.config.removeCredits !== false, job.config.digits==='latin');
            else{work.catch(()=>{});
              const removeCredits=job.config.removeCredits!==false,stripped=job.partial&&(removeCredits?stripAds(job.partial,{partial:true}).content:job.partial);
              const partial=stripped&&job.config.ai?.targetLanguage==='ar'?formatArabic(stripped,{diacritics:true,genderMarks:true,...(job.config.digits==='latin'?{latinDigits:true}:{numerals:true})}):stripped;
              this.send(req,res,200,partial?partialSubtitle(partial,job.config.resultLocale):translatingSubtitle(job.config.resultLocale),'application/x-subrip');}
          }
          catch(error) {
            if(job.mismatchYear!==undefined)this.send(req,res,200,mismatchSubtitle(job.config.resultLocale,job.mismatchYear||undefined),'application/x-subrip');
            // the key's own problem (quota, busy servers, no credit, rejected) as the subtitle, not an empty track
            else if(job.problem)this.send(req,res,200,providerProblemSubtitle(job.config.resultLocale,job.problem,job.config.ai?.provider,job.retryAt),'application/x-subrip');
            else if(isNoSourceMessage(job.error))this.send(req,res,200,noSourceSubtitle(job.config.resultLocale),'application/x-subrip');
            else if(error instanceof RetryLaterError){res.setHeader('Retry-After',String(Math.max(1,Math.ceil((error.retryAt-Date.now())/1000))));this.send(req,res,429,{err:job.error??error.message,retryAt:new Date(error.retryAt).toISOString()});}
            else this.send(req, res, 502, { err: job.error ?? 'Translation unavailable' });
          }
        }
        return true;
      }
      const owner = privateRoute?.[1];
      const config = owner ? this.options.resolve(owner) : undefined;
      if (owner && !config) { this.send(req, res, 404, { err: 'Configuration not found' }); return true; }
      if(privateRoute?.[2]==='/api/ai/activity'){const locale=url.searchParams.get('locale')==='ar'?'ar':'en';this.send(req,res,200,{items:await this.localizedActivity(owner!,locale),usage:this.usage(owner!,config!)});return true;}
      if(['/api/ai/job-action'].includes(privateRoute?.[2]??'')){
        if(req.method!=='POST'){this.send(req,res,405,{err:'Use POST'});return true;}
        if(req.headers.origin&&![this.base.publicUrl,'http://'+req.headers.host,'https://'+req.headers.host].includes(req.headers.origin)){this.send(req,res,403,{err:'Invalid origin'});return true;}
        if(this.base.trustAuthProxy&&!req.headers['remote-user']){this.send(req,res,401,{err:'Sign in first'});return true;}
        const data=await readRequestBody(req,1_100_000);const raw=JSON.parse(data);

        const job=this.jobs.get(raw.id);if(!job||job.owner!==owner)throw Error('Job not found');
        if(raw.action==='cancel'){if(job.status==='completed')throw Error('Job already completed');job.cancelled=true;job.status='cancelled';this.persist(job);}
        else if(raw.action==='retry'){if(job.pending)throw Error('Job is already running');if(job.resultId)throw Error('Job already completed');job.cancelled=false;job.config=config!;job.configHash=digest(JSON.stringify(config!.ai));if(job.retryAt&&job.retryAt>Date.now())throw new RetryLaterError(job.retryAt);void this.run(job,true).catch(()=>{});}
        else throw Error('Unknown job action');this.send(req,res,200,{items:this.activity(owner!)});return true;
      }
      if (privateRoute?.[2] === '/api/ai/translate') {
        if (req.method !== 'POST') { this.send(req, res, 405, { err: 'Use POST to translate' }); return true; }
        if (!config?.ai || config.ai.builtin) { this.send(req, res, 400, { err: 'Enable AI translation in your configuration first' }); return true; }
        const origin = req.headers.origin;
        if (origin && origin !== this.base.publicUrl && origin !== 'http://' + req.headers.host && origin !== 'https://' + req.headers.host) { this.send(req, res, 403, { err: 'Invalid origin' }); return true; }
        if (this.base.trustAuthProxy && !req.headers['remote-user']) { this.send(req, res, 401, { err: 'Sign in to upload subtitles' }); return true; }
        const client = ip ? clientOf(ip) : undefined;
        if (!bypassAppLimits(owner) && (this.activeCount(owner) >= queueLimit() || this.activeCount() >= globalQueueLimit() || (client && [...this.jobs.values()].filter(j => j.client === client && !j.cancelled && (!!j.pending || j.status === 'queued' || j.status === 'running')).length >= addressQueueLimit()))) { this.send(req, res, 429, { err: 'Translation queue is full. Retry shortly.' }); return true; }
        let body:string;try{body=await readRequestBody(req,1_100_000);}catch(error){if(!(error instanceof RequestBodyLimitError))throw error;this.send(req,res,413,{err:'Subtitle too large'});return true;}
        const raw = JSON.parse(body) as { subtitle?: unknown; title?: unknown; mediaId?:unknown; type?:unknown };
        if (typeof raw.subtitle !== 'string' || !raw.subtitle.trim() || Buffer.byteLength(raw.subtitle) > 1_000_000) { this.send(req, res, 400, { err: 'Upload an SRT or VTT subtitle under 1 MB' }); return true; }
        const subtitle = normalizeSubtitle(raw.subtitle);
        const title = typeof raw.title === 'string' ? raw.title.slice(0, 240) : 'Uploaded subtitle';
        const parsed = await parseRelease(title);
        const mediaId=typeof raw.mediaId==='string'&&/^tt\d+(?::\d+:\d+)?$/.test(raw.mediaId)?raw.mediaId:undefined;
        if(raw.mediaId!==undefined&&!mediaId){this.send(req,res,400,{err:'Invalid movie or episode'});return true;}
        const parts=mediaId?.split(':');
        const mediaType = mediaId ? (parts!.length===3?'series':'movie') : parsed.season !== undefined || /\bS\d{1,2}\b/i.test(title) ? 'series' : 'movie';
        const token = this.ticket(owner!, config, { title, mediaId, mediaType, season:parts?.[1]?Number(parts[1]):parsed.season, episode:parts?.[2]?Number(parts[2]):parsed.episode }, async () => subtitle, digest(subtitle),undefined,subtitle);
        const job = this.jobs.get(token)!;job.metadata.source='upload';if(client)job.client=client;
        void this.run(job).catch(() => {});
        this.send(req, res, 202, { status: 'pending', statusUrl: '/ai/job/' + token + '.json' }); return true;
      }
      const locale = url.searchParams.get('locale') === 'ar' ? 'ar' : 'en';
      if (!path.includes('/api/') && /\/(latest|requests|translate)\/?$/.test(path)) {
        this.send(req, res, 200, /\/translate\/?$/.test(path)?faqPage():subtitleLibraryPage(!!owner,/\/requests\/?$/.test(path)), 'text/html'); return true;
      }
      if (path === '/api/subtitles/trending') {
        const type = url.searchParams.get('type') === 'series' ? 'series' : 'movie';
        if (!this.browse().configured) { this.send(req,res,503,{err:'Trending metadata is unavailable'}); return true; }
        const media = await this.browse().trending(type,locale,url.searchParams.get('limit')==='12'?12:6);
        // Availability comes from completed Arabic files, independently of trending rank.
        const available = await this.service().latest({ language:'ar', mediaType:type, limit:100 });
        const releases = await Promise.all(available.items.map(async item => ({ item, title:releaseTitle((await parseRelease(item.metadata.release || item.metadata.title || '')).title || item.metadata.title || '') })));
        const normalize = (s:string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
        const items = media.map(m => ({...m, subtitles:releases.filter(({item,title}) =>
          (m.id && item.metadata.mediaId?.split(':')[0] === m.id) || [m.title,m.originalTitle].some(name => name && normalize(title) === normalize(name)))
          .map(({item})=>({id:item.id,release:item.metadata.release || item.metadata.title,downloadUrl:'/ai/download/'+item.id+'.srt'}))}));
        this.send(req,res,200,{items}); return true;
      }
      if (path === '/api/subtitles/media') {
        const type = url.searchParams.get('type') === 'series' ? 'series' : 'movie';
        const id = url.searchParams.get('id') || '';
        if (!/^(tt\d+|tmdb:\d+)$/.test(id)) { this.send(req,res,400,{err:'Invalid media ID'}); return true; }
        let media = id.startsWith('tmdb:') ? await this.browse().byTMDB(type,Number(id.slice(5)),locale) : await this.browse().resolve({mediaId:id,mediaType:type},locale);
        // TMDB first; when it has no match, TVDB, with Cinemeta only filling what TVDB lacks.
        if (!media?.tmdbId && id.startsWith('tt')) {
          const tvdb = await this.tvdb().media(id,type,locale).catch(() => null);
          if (tvdb) media = {...(media ?? {}), ...tvdb};
        }
        this.send(req,res,media ? 200 : 404,media || {err:'Metadata unavailable'}); return true;
      }
      const mediaType = url.searchParams.get('type'),grouped=url.searchParams.get('grouped')==='1';
      // One cursor tracks the position in both sources, so nothing is skipped or repeated.
      const cursor=decodeLatestCursor(url.searchParams.get('cursor'));
      const limit=grouped?(url.searchParams.get('limit')==='12'?12:6):24;
      const query={ scope: owner ? this.scope(owner) : undefined, language:'ar', mediaType:mediaType === 'movie' || mediaType === 'series' ? mediaType : undefined, cursor: cursor.ai, limit } as const;
      const page = cursor.aiDone ? {items:[],nextCursor:undefined} : grouped ? await this.service().groupedLatest(query) : await this.service().latest(query);
      const position=(row:{createdAt:number;id:string})=>({at:row.createdAt,id:row.id});
      const newer=(a:{at:number;id:string},b:{at:number;id:string})=>a.at>b.at||(a.at===b.at&&a.id>b.id);
      // Cached Wyzie translations are global: public listings only, and in grouped
      // sections only on the first page.
      const wyzieRows=owner||cursor.wzDone||(grouped&&cursor.started)?[]:(await this.options.wyzieFallback?.latest(mediaType==='movie'||mediaType==='series'?mediaType:undefined,500)??[])
        .filter(row=>!cursor.wz||newer(cursor.wz,position(row))).sort((a,b)=>b.createdAt-a.createdAt||b.id.localeCompare(a.id)).slice(0,limit);
      type Entry={kind:'ai';item:(typeof page.items)[number]}|{kind:'wz';row:(typeof wyzieRows)[number]};
      const merged:Entry[]=[...page.items.map(item=>({kind:'ai' as const,item})),...wyzieRows.map(row=>({kind:'wz' as const,row}))]
        .sort((a,b)=>{const x=a.kind==='ai'?position(a.item):position(a.row),y=b.kind==='ai'?position(b.item):position(b.row);return y.at-x.at||y.id.localeCompare(x.id);});
      let chosen=merged;
      if(grouped){const seen=new Set<string>();chosen=merged.filter(entry=>{const key=entry.kind==='ai'?entry.item.metadata.mediaType+':'+String(entry.item.metadata.mediaId||'').split(':')[0]:entry.row.mediaType+':'+baseMediaId(entry.row.mediaId);if(seen.has(key))return false;seen.add(key);return true;});}
      chosen=chosen.slice(0,limit);
      const items:LatestResult[]=await Promise.all(chosen.map(async entry=>{
        if(entry.kind==='ai'){const item=entry.item,media=await this.browse().resolve(item.metadata,locale);
          return { id:item.id, title:media?.title || item.metadata.title || item.metadata.mediaId || 'Subtitle',
            release:item.metadata.release || item.metadata.title || '', mediaId:item.metadata.mediaId,
            mediaType:media?.type || item.metadata.mediaType, season:item.metadata.season, episode:item.metadata.episode,
            targetLanguage:item.targetLanguage, provider:item.provider, model:item.model, createdAt:item.createdAt,versionCount:'versionCount' in item&&typeof item.versionCount==='number'?item.versionCount:undefined,
            media, downloadUrl:'/ai/download/'+item.id+'.srt' };}
        const row=entry.row,parsed=parseMediaId(row.mediaId),media=await this.browse().resolve({mediaId:baseMediaId(row.mediaId),mediaType:row.mediaType},locale).catch(()=>null);
        return{id:'wyzieai:'+row.id,title:media?.title||row.mediaId,release:'Wyzie AI · Cached',mediaId:row.mediaId,mediaType:row.mediaType,season:parsed?.season===undefined?undefined:Number(parsed.season),episode:parsed?.episode===undefined?undefined:Number(parsed.episode),targetLanguage:'ar',provider:'wyzie',model:'AI',createdAt:row.createdAt,versionCount:1,media,downloadUrl:''};
      }));
      const lastAi=[...chosen].reverse().find(entry=>entry.kind==='ai'),lastWz=[...chosen].reverse().find(entry=>entry.kind==='wz');
      const aiShown=chosen.filter(entry=>entry.kind==='ai').length,wzShown=chosen.filter(entry=>entry.kind==='wz').length;
      const next={
        ai:lastAi?.kind==='ai'?(aiShown===page.items.length&&page.nextCursor?page.nextCursor:Buffer.from(JSON.stringify(position(lastAi.item))).toString('base64url')):cursor.ai,
        aiDone:cursor.aiDone||(aiShown===page.items.length&&!page.nextCursor),
        wz:lastWz?.kind==='wz'?position(lastWz.row):cursor.wz,
        wzDone:cursor.wzDone||!!owner||grouped||wzShown===wyzieRows.length,
      };
      const more=!next.aiDone||!next.wzDone;
      this.send(req,res,200,{items,...(more?{nextCursor:encodeLatestCursor(next)}:{})}); return true;
    } catch { this.send(req, res, 400, { err: 'Invalid subtitle request' }); return true; }
  }
}
