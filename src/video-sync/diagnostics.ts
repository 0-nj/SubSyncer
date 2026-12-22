import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {PrivateRecords} from '../private-records.js';
import {readBoundedBody} from '../bounded-body.js';

export type TimingFailureCode='http_error'|'rate_limited'|'connection_rejected'|'network_error'|'timeout'|'invalid_response'|'range_refused'|'range_interrupted'|'read_budget'|'unsafe_address'|'not_torbox'|'hash_mismatch'|'no_candidates'|'no_usable_tracks'|'sample_budget'|'queue_full'|'audio_pending'|'unexpected';
export interface TimingFailure {code:TimingFailureCode;retryable:boolean;status?:number;retryAfterMs?:number;host?:string;
 /** 'unexpected': the error's name, code and message; 'http_error'/'connection_rejected': what the service said. Links, keys and long tokens removed. */
 detail?:string}
export type TimingStage='discovery'|'fingerprint'|'head'|'tail'|'index'|'sample'|'audio'|'probe';
export interface TimingDiagnostic extends Partial<TimingFailure> {
 event:'video_timing_failure'|'video_timing_retry'|'video_timing_ready'|'video_timing_discovery'|'video_timing_guess';
 stage:TimingStage;source?:'torbox'|'premiumize'|'realdebrid'|'alldebrid'|'stream-addon'|'aiostreams-usenet'|'aiostreams-debrid'|'aiostreams-webdav';operation?:string;mediaId?:string;
 attempt?:number;elapsedMs?:number;bytes?:number;cues?:number;received?:number;candidates?:number;
 /** Cache-filling read that runs after the playback response. */
 background?:boolean;
 /** Audio sync: windows started, windows that gave audio, voices found. */tried?:number;heard?:number;voices?:number;
 identityRejected?:number;unsupportedRejected?:number;invalidRejected?:number;usenetAmbiguous?:number;bySize?:number;
 /** How a file the app did not name was picked from TorBox (guess.ts). */
 guess?:'size'|'recent'|'only'|'log';
}
export class TimingError extends Error implements TimingFailure {
 constructor(message:string,readonly code:TimingFailureCode,readonly retryable:boolean,readonly status?:number,readonly retryAfterMs?:number,readonly host?:string,readonly detail?:string){super(message);this.name='TimingError';}
}
/** Never retain arbitrary exception messages: upstream errors can embed signed URLs. */
export function timingFailure(error:unknown):TimingFailure {
 if(error instanceof TimingError)return {code:error.code,retryable:error.retryable,...(error.status!==undefined?{status:error.status}:{}),...(error.retryAfterMs!==undefined?{retryAfterMs:error.retryAfterMs}:{}),...(error.host?{host:error.host}:{}),...(error.detail?{detail:error.detail}:{})};
 const e=error as {name?:string;code?:string;cause?:{code?:string};message?:string}|undefined;
 if(e?.name==='TimeoutError'||e?.name==='AbortError'||e?.code==='ETIMEDOUT')return {code:'timeout',retryable:true};
 if(['ECONNRESET','ECONNREFUSED','EPIPE','EAI_AGAIN','ENETUNREACH','EHOSTUNREACH','UND_ERR_CONNECT_TIMEOUT','UND_ERR_SOCKET'].includes(e?.code??e?.cause?.code??''))return {code:'network_error',retryable:true};
 if(e?.message==='Work queue full')return {code:'queue_full',retryable:true};
 return {code:'unexpected',retryable:false,detail:errorDetail(error)};
}
/** A short, private-safe description of an unknown failure: links, Bearer keys and long tokens are cut out. */
export function errorDetail(error:unknown):string {
 const e=error as {name?:unknown;code?:unknown;message?:unknown;cause?:{code?:unknown;message?:unknown}}|undefined;
 const parts=[e?.name,e?.code??e?.cause?.code,e?.message??String(error),e?.cause?.message].filter(x=>typeof x==='string'&&x.length>0) as string[];
 return [...new Set(parts)].join(': ').replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi,'<url>').replace(/bearer\s+\S+/gi,'Bearer <key>').replace(/[A-Za-z0-9_\-]{24,}/g,'<token>').replace(/\s+/g,' ').slice(0,160);
}
/** Retry only temporary failures, once; 429 waits are enforced by the failure cache. */
export async function retryTiming<T>(run:()=>Promise<T>,onRetry:(failure:TimingFailure)=>void):Promise<T>{
 try{return await run();}catch(error){
  const failure=timingFailure(error);
  if(!failure.retryable||failure.status===429||(failure.retryAfterMs??0)>1000)throw error;
  onRetry(failure);await new Promise(resolve=>setTimeout(resolve,150));return run();
 }
}
export function retryAfterMs(value:string|null):number|undefined {
 if(!value)return;
 const seconds=Number(value),ms=Number.isFinite(seconds)?seconds*1000:Date.parse(value)-Date.now();
 return Number.isFinite(ms)&&ms>=0?Math.min(ms,86400000):undefined;
}

const journalId=createHash('sha256').update('video-timing-diagnostics-v1').digest('hex');
/** A bounded, durable journal survives container replacement; no user tokens or media URLs. */
export class TimingDiagnostics {
 private records:PrivateRecords<Array<TimingDiagnostic&{at:string}>>;
 constructor(dir?:string){this.records=new PrivateRecords(dir?join(dir,'diagnostics'):undefined);}
 record(event:TimingDiagnostic):void{
  const safe:TimingDiagnostic={event:event.event,stage:event.stage};
  if(event.source)safe.source=event.source;
  if(event.guess==='size'||event.guess==='recent'||event.guess==='only')safe.guess=event.guess;
  if(event.background)safe.background=true;
    if(event.host&&/^[a-z0-9.-]{1,253}$/i.test(event.host))safe.host=event.host;
  if(event.code){safe.code=event.code;safe.retryable=event.retryable;}
  if((event.code==='unexpected'||event.code==='http_error'||event.code==='connection_rejected'||event.code==='range_refused')&&typeof event.detail==='string'&&event.detail)safe.detail=errorDetail(event.detail);
  if(event.mediaId&&/^(?:tt\d+(?::\d+:\d+)?|kitsu:\d+(?::\d+)?)$/.test(event.mediaId))safe.mediaId=event.mediaId;
  if(event.operation&&/^(?:list_(?:torrents|usenet|webdl)|download_link|account_lookup|library_lookup|streams|guess|recheck)$/.test(event.operation))safe.operation=event.operation;
  for(const k of ['attempt','elapsedMs','bytes','cues','status','retryAfterMs','received','candidates','identityRejected','unsupportedRejected','invalidRejected','usenetAmbiguous','bySize','tried','heard','voices'] as const){const n=event[k];if(typeof n==='number'&&Number.isFinite(n)&&n>=0)safe[k]=Math.min(k==='bytes'?1e13:86400000,Math.round(n));}
  console.log(JSON.stringify(safe));
  try{const rows=this.records.get(journalId)??[];this.records.put(journalId,[{...safe,at:new Date().toISOString()},...rows].slice(0,200));}catch{/* Logging must not interrupt playback. */}
 }
}

/** The service's own words for a refusal (its `error`/`detail`/`message` field, else the plain text), cleaned like errorDetail. */
export async function refusalDetail(response:Response):Promise<string|undefined>{
 try{
  const text=(await readBoundedBody(response,4096)).toString('utf8').trim();if(!text)return undefined;
  let said:unknown=text;try{const j=JSON.parse(text);said=[j?.error,j?.detail,j?.message].find(x=>typeof x==='string'&&x)??text;}catch{}
  return errorDetail(typeof said==='string'&&!/^\s*</.test(said)?said:'non-text response');
 }catch{return undefined;}
}
