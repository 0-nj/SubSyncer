import {randomBytes,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {PrivateRecords,PrivateCipher,privateKey} from './private-records.js';
import type {DatabaseSync} from 'node:sqlite';
import {storageIndex} from './storage-index.js';
import {adminUserId} from './admin-id.js';
import type {SupportSettings} from './support-settings.js';
import type {TrailEntry} from './log-context.js';
import {subtitleFailureReasons,type SubtitleFailureReason} from './subtitle-failure.js';
import {buildRevision} from './build-info.js';

export type SupportEvent='playback'|'selection'|'deadline'|'failure';
export type TimingStatus='ready'|'unavailable'|'timeout'|'confirmed'|'corrected'|'unconfirmed'|'partial'|'mismatch';
export interface DiagnosticInput {
 event:SupportEvent;mediaId?:string;timingStatus:TimingStatus;
 returned?:number;verified?:number;elapsedMs?:number;searchMs?:number;verificationMs?:number;timingWaitMs?:number;timingCached?:boolean;
 hasVideoDetails?:boolean;hasVideoHash?:boolean;fallbackUsed?:boolean;selectionAttempts?:number;
 referenceSource?:'embedded'|'hash'|'release'|'none';
 downloadStatus?:'delivered'|'failed'|'fallback';
 failureReason?:SubtitleFailureReason;providerStatus?:number;
 inspected?:number;timingVerified?:number;downloadFailures?:number;quotaFailures?:number;rateLimitFailures?:number;
}
export interface SupportReport extends DiagnosticInput {supportCode:string;version:string;buildRevision?:string;at:string;app:{name:string;version?:string}}
/** Per-source outcome of the request's subtitle search. `problem` is the user-facing text (e.g. "SubSource rejected the key; check it in setup"). */
export interface SupportSource {name:string;status:'ready'|'error'|'loading';rows?:number;ms?:number;problem?:string}
/** Admin-only extras kept with a code for 24 hours: settings at that moment, sources and logged problems. */
/** A returned row: who supplied it and how its timing was checked. */
export interface SupportResult {rank:number;source:string;language:string;label?:string;timing?:string;offset?:number;agreement?:number;ready?:boolean;ai?:boolean}
/** A subtitle downloaded to check timing that failed: provider, HTTP status and the exact error. */
export interface SupportCheck {source:string;status?:number|null;providerStatus?:number;code?:string;reason?:string;error?:string}
export interface SupportDetails {install:string;client?:string;settings?:SupportSettings;sources?:SupportSource[];trail?:TrailEntry[];providerErrors?:string[];
 results?:SupportResult[];checks?:SupportCheck[];checkedBySource?:Record<string,number>;addons?:{ok:string[];failed:Array<{host:string;error:string}>};
 timing?:{reference?:string;englishReference?:string;cached?:boolean;videoDetails?:string[]};
 selection?:{source?:string;filename?:string;language?:string;error?:string;timingStatus?:string;fallbackUsed?:boolean;attempts?:number}}
export const SUPPORT_CODE_TTL_MS=24*3600000;
const ownerKey=(owner:string)=>createHash('sha256').update('support:'+owner).digest('hex');
const validOwner=(owner:string)=>/^[\w-]{32}$/.test(owner);
/** An explicit allowlist keeps subtitle text, filenames, URLs, tokens and credentials out of exports. */
export class SupportDiagnostics {
 private records:PrivateRecords<SupportReport[]>;
 private db?:DatabaseSync;private cipher?:PrivateCipher;
 private memory=new Map<string,{at:number;owner:string;value:SupportReport&SupportDetails}>();
 readonly version:string;
 constructor(dir=process.env.CONFIG_DIR?join(process.env.CONFIG_DIR,'..','support-diagnostics'):undefined){
  this.records=new PrivateRecords(dir);
  // Every code, looked up by the code alone, for 24 hours (encrypted rows; the code itself is stored hashed).
  if(dir)try{const root=join(dir,'codes');this.cipher=new PrivateCipher(privateKey(root));this.db=storageIndex(root,'codes');
   this.db.exec('CREATE TABLE IF NOT EXISTS codes (code TEXT PRIMARY KEY, owner TEXT NOT NULL, at INTEGER NOT NULL, body BLOB NOT NULL); CREATE INDEX IF NOT EXISTS codes_at ON codes(at); CREATE INDEX IF NOT EXISTS codes_owner ON codes(owner)');
   // Admin install id beside each code, so one install's codes can be listed (rows from before this column are filled from their body).
   const columns=(this.db.prepare('PRAGMA table_info(codes)').all() as Array<{name:string}>).map(c=>c.name);
   if(!columns.includes('install')){this.db.exec('ALTER TABLE codes ADD COLUMN install TEXT');
    const update=this.db.prepare('UPDATE codes SET install = ? WHERE code = ?');
    for(const row of this.db.prepare('SELECT code, body FROM codes').all() as Array<{code:string;body:Uint8Array}>){const v=this.cipher.open<{install?:string}>(row.body);if(v?.install)update.run(v.install,row.code);}}
   this.db.exec('CREATE INDEX IF NOT EXISTS codes_install ON codes(install, at)');
   setInterval(()=>this.prune(),10*60000).unref();this.prune();
  }catch{console.warn(JSON.stringify({event:'support_codes_storage_unavailable'}));this.db=undefined;}
  this.version=(JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')) as {version:string}).version;
 }
 private codeKey(code:string){return createHash('sha256').update('code:'+code.trim().toUpperCase()).digest('hex');}
 prune(now=Date.now()){
  try{this.db?.prepare('DELETE FROM codes WHERE at < ?').run(now-SUPPORT_CODE_TTL_MS);}catch{}
  for(const [k,v] of this.memory)if(v.at<now-SUPPORT_CODE_TTL_MS)this.memory.delete(k);
 }
 /** Admin lookup: the report, the install's settings at that moment and what went wrong. Undefined after 24 hours. */
 lookup(code:string,now=Date.now()):(SupportReport&SupportDetails)|undefined{
  if(!/^SS-[0-9A-F]{16}$/i.test(code.trim()))return;
  const key=this.codeKey(code);
  if(!this.db){const m=this.memory.get(key);return m&&m.at>=now-SUPPORT_CODE_TTL_MS?m.value:undefined;}
  const row=this.db.prepare('SELECT at, body FROM codes WHERE code = ?').get(key) as {at:number;body:Uint8Array}|undefined;
  return row&&row.at>=now-SUPPORT_CODE_TTL_MS?this.cipher!.open<SupportReport&SupportDetails>(row.body):undefined;
 }
 /** Admin: every code of one install from the last 24 hours, newest first (full records; the page shows a summary). */
 listInstall(install:string,now=Date.now(),limit=500):Array<SupportReport&SupportDetails>{
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(install))return [];
  if(!this.db)return [...this.memory.values()].filter(m=>m.value.install===install&&m.at>=now-SUPPORT_CODE_TTL_MS).sort((a,b)=>b.at-a.at).slice(0,limit).map(m=>m.value);
  return (this.db.prepare('SELECT body FROM codes WHERE install = ? AND at >= ? ORDER BY at DESC LIMIT ?').all(install,now-SUPPORT_CODE_TTL_MS,limit) as Array<{body:Uint8Array}>).flatMap(r=>{const v=this.cipher!.open<SupportReport&SupportDetails>(r.body);return v?[v]:[];});
 }
 record(owner:string,input:DiagnosticInput,userAgent='',details?:Omit<SupportDetails,'install'>):SupportReport|undefined {
  if(!validOwner(owner))return;
  const match=/\b(Stremio|Nuvio)[/ ]([0-9]+(?:\.[0-9]+){0,3})\b/i.exec(userAgent);
  const report:SupportReport={supportCode:'SS-'+randomBytes(8).toString('hex').toUpperCase(),version:this.version,at:new Date().toISOString(),event:['playback','selection','deadline','failure'].includes(input.event)?input.event:'failure',timingStatus:['ready','unavailable','timeout','confirmed','corrected','unconfirmed','partial','mismatch'].includes(input.timingStatus)?input.timingStatus:'unavailable',app:match?{name:match[1]!.toLowerCase()==='stremio'?'Stremio':'Nuvio',version:match[2]}:{name:'Unknown'}};
  report.buildRevision=buildRevision;
  if(input.mediaId&&/^(?:tt\d+(?::\d+:\d+)?|kitsu:\d+(?::\d+)?)$/.test(input.mediaId))report.mediaId=input.mediaId;
  for(const key of ['returned','verified','elapsedMs','searchMs','verificationMs','timingWaitMs','selectionAttempts','inspected','timingVerified','downloadFailures','quotaFailures','rateLimitFailures'] as const){const n=input[key];if(typeof n==='number'&&Number.isFinite(n)&&n>=0)report[key]=Math.min(key==='selectionAttempts'?4:86400000,Math.round(n));}
  if(['embedded','hash','release','none'].includes(input.referenceSource??''))report.referenceSource=input.referenceSource;
  if(['delivered','failed','fallback'].includes(input.downloadStatus??''))report.downloadStatus=input.downloadStatus;
  if(subtitleFailureReasons.includes(input.failureReason as SubtitleFailureReason))report.failureReason=input.failureReason;
  if(Number.isInteger(input.providerStatus)&&input.providerStatus!>=400&&input.providerStatus!<=599)report.providerStatus=input.providerStatus;
  for(const key of ['timingCached','hasVideoDetails','hasVideoHash','fallbackUsed'] as const)if(typeof input[key]==='boolean')report[key]=input[key];
  // The install's own list: every report of the last 24 hours (at most 200), and at least the latest 10 of the week.
  const recent=this.list(owner),since=Date.now()-SUPPORT_CODE_TTL_MS;
  this.records.put(ownerKey(owner),[report,...recent].filter((r,i)=>i<10||Date.parse(r.at)>=since).slice(0,200));
  const full={...report,...details,install:adminUserId(owner)},at=Date.parse(report.at),key=this.codeKey(report.supportCode);
  if(this.db)try{this.db.prepare('INSERT OR REPLACE INTO codes (code, owner, at, body, install) VALUES (?, ?, ?, ?, ?)').run(key,ownerKey(owner),at,this.cipher!.seal(full),full.install);}catch{console.warn(JSON.stringify({event:'support_code_write_failed'}));}
  else{this.memory.set(key,{at,owner:ownerKey(owner),value:full});while(this.memory.size>5000)this.memory.delete(this.memory.keys().next().value!);}
  return report;
 }
 forget(owner:string){if(!validOwner(owner))return;const key=ownerKey(owner);this.records.delete(key);
  try{this.db?.prepare('DELETE FROM codes WHERE owner = ?').run(key);}catch{}for(const [k,v] of this.memory)if(v.owner===key)this.memory.delete(k);}
 list(owner:string):SupportReport[]{if(!validOwner(owner))return [];return (this.records.get(ownerKey(owner))??[]).filter(r=>Date.parse(r.at)>Date.now()-7*86400000);}
}
