import {join} from 'node:path';
import type {Config} from './config.js';
import type {RequestExtras,Verification} from './types.js';
import {TimingCache,timingKey,timingCacheDir,SUBTITLE_RESULT_CACHE_POLICY} from './video-sync/cache.js';
import {timingReady} from './label/timing.js';
/** Positive evidence is bound to exact subtitle bytes and video hash, never an episode or filename alone. */
export class VerifiedSubtitleTiming {
 private cache:TimingCache<Verification>;
 constructor(dir=timingCacheDir()?join(timingCacheDir()!,'verified-subtitles'):undefined){
  this.cache=new TimingCache(dir,(v:unknown):v is Verification=>!!v&&timingReady(v as Verification,true)&&(v as Verification).timingSource==='embedded',SUBTITLE_RESULT_CACHE_POLICY);
 }
 private key(body:string,extras:RequestExtras,config:Config){
  if(!extras.videoHash||!/^[a-f0-9]{16}$/i.test(extras.videoHash))return;
  return timingKey(['wyzie-timing-v2',extras.videoHash.toLowerCase(),timingKey(body),config.autoShift,config.removeCredits!==false,config.removeHearingImpaired,config.fixUppercase,config.fixOcr,config.fixOverlaps]);
 }
 get(body:string,extras:RequestExtras,config:Config){const key=this.key(body,extras,config);return config.verify&&key?this.cache.get(key):undefined;}
 /** Shared by every install: only a measurement against a TorBox-read (trusted) embedded track may be stored.
  * v2 key: v1 entries could come from an install's own stream addon or English reference. */
 remember(body:string,extras:RequestExtras,config:Config,v:Verification,trustedReference:boolean){
  const key=this.key(body,extras,config);if(!config.verify||!key||!trustedReference)return;
  if(v.timingAnchored&&v.differentCut===true){this.cache.delete(key);return;}
  if(timingReady(v,config.autoShift)&&v.timingSource==='embedded')this.cache.set(key,v);
 }
}
