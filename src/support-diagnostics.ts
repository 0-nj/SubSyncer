import {randomBytes,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {PrivateRecords} from './private-records.js';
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
const ownerKey=(owner:string)=>createHash('sha256').update('support:'+owner).digest('hex');
const validOwner=(owner:string)=>/^[\w-]{32}$/.test(owner);
/** An explicit allowlist keeps subtitle text, filenames, URLs, tokens and credentials out of exports. */
export class SupportDiagnostics {
 private records:PrivateRecords<SupportReport[]>;
 readonly version:string;
 constructor(dir=process.env.CONFIG_DIR?join(process.env.CONFIG_DIR,'..','support-diagnostics'):undefined){
  this.records=new PrivateRecords(dir);
  this.version=(JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')) as {version:string}).version;
 }
 record(owner:string,input:DiagnosticInput,userAgent=''):SupportReport|undefined {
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
  const recent=this.list(owner);this.records.put(ownerKey(owner),[report,...recent].slice(0,10));return report;
 }
 forget(owner:string){if(validOwner(owner))this.records.delete(ownerKey(owner));}
 list(owner:string):SupportReport[]{if(!validOwner(owner))return [];return (this.records.get(ownerKey(owner))??[]).filter(r=>Date.parse(r.at)>Date.now()-7*86400000);}
}
