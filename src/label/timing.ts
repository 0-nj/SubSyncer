import type { Verification } from '../types.js';
import { isAmbiguous } from '../verify/cues.js';
import { isShiftSafeToApply } from '../shift/rewrite.js';

/** Only embedded timing or an exact video-hash reference can confirm video timing. */
export function videoBackedTiming(v:Verification|undefined):boolean {
 return !!v && (v.timingSource==='embedded'||v.timingSource==='hash');
}
/** Release/title agreement is useful for ranking, but is not video timing evidence. */
export function reliableTiming(v: Verification | undefined): boolean {
 if(!videoBackedTiming(v) || !v?.ok || v.timingAnchored!==true || !Number.isFinite(v.agreement) || !Number.isFinite(v.offset) || !Number.isFinite(v.rate) || v.rate!<=0)return false;
 return !isAmbiguous({offset:v.offset!,rate:v.rate!,agreement:v.agreement!,runnerUp:v.runnerUp,differentCut:v.differentCut,groupConsistent:v.groupConsistent});
}
export function timingReady(v:Verification|undefined,autoShift=false):boolean {
 // Within a second throughout the video counts as synced even when the exact
 // offset is ambiguous; applying any shift still requires isShiftSafeToApply.
 if(videoBackedTiming(v)&&v!.ok&&v!.timingAnchored===true&&v!.differentCut!==true&&(v!.withinSecond===true||v!.shiftVerified===true))return true;
 // Step-wise drift reads as a different cut to whole-video alignment; the
 // per-stretch retime is what resolves it, and it was verified within a second.
 if(videoBackedTiming(v)&&v!.ok&&v!.timingAnchored===true&&v!.lineRetime===true)return true;
 if(!reliableTiming(v) || v!.agreement!<.6)return false;
 const movement=v!.maxMovement ?? Math.max(Math.abs(v!.offset!),Math.abs((v!.lastCue??0)*(v!.rate!-1)+v!.offset!));
 if(movement<.3)return true;
 return autoShift && isShiftSafeToApply({offset:v!.offset!,rate:v!.rate!},v!.agreement,{offset:v!.offset!,rate:v!.rate!,agreement:v!.agreement!,runnerUp:v!.runnerUp,differentCut:v!.differentCut,groupConsistent:v!.groupConsistent,maxMovement:movement});
}
/** Positive but insufficient timing evidence; this never authorizes a correction. */
export function partialTiming(v:Verification|undefined):boolean {
 return videoBackedTiming(v)&&!!v?.ok&&v.timingAnchored===true&&v.differentCut===false&&Number.isFinite(v.offset)&&Number.isFinite(v.rate)&&v.rate!>0&&
  (v.agreement??0)>=.5&&(v.agreement??0)-(v.runnerUp??0)>=.1&&!timingReady(v,true);
}
/** Confidence tiers for ordering only; partial evidence never permits repair. */
export function timingTier(v:Verification|undefined,autoShift=false):number {
 if(timingReady(v,autoShift))return 3;
 if(partialTiming(v))return 2;
 if(videoBackedTiming(v)&&v?.timingAnchored&&v.differentCut)return 0;
 return 1;
}
export function timingPercent(v:Verification|undefined):string {
 return reliableTiming(v)?Math.round(Math.max(0,Math.min(1,v!.agreement!))*100)+'%':'?%';
}
