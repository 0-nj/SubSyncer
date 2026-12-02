/** Absolute ceiling; the normal response leaves room for Nuvio network transit. */
export const PLAYBACK_RESPONSE_MS=9999;
export const PLAYBACK_TARGET_MS=9000;
/** Searching and checking end here; the rest of PLAYBACK_TARGET_MS is labelling, sending and Nuvio transit. */
export const PLAYBACK_WORK_MS=8500;
/** Reserve part of the response budget for shared Wyzie recovery when enabled. */
export const PLAYBACK_SHARED_FALLBACK_RESERVE_MS=500;
export const PLAYBACK_SEARCH_WAIT_MS=9000;
export const PLAYBACK_VERIFY_MS=10000;
export const PLAYBACK_FILE_MS=5000;
/** Wait for an exact-video reference still being read, ending early enough to keep Nuvio's 10 s limit. */
export const PLAYBACK_LATE_TIMING_WAIT_MS=3000;
export const PLAYBACK_LATE_TIMING_MARGIN_MS=500;
export const SELECTION_RESPONSE_MS=15000;
export const SELECTION_TIMING_MS=8000;
export function playbackWorkDeadline(responseDeadline:number,sharedFallback:boolean,now=Date.now()):number {
  return Math.max(now,responseDeadline-(sharedFallback?PLAYBACK_SHARED_FALLBACK_RESERVE_MS:0));
}
/** Once a ready subtitle can defer the alternatives, reserve fewer downloads. */
export function videoTimingDeadline(responseDeadline:number,maxResults:number,now=Date.now(),deferred=false):number {
  const verificationMs=deferred?6000:Math.min(10000,Math.max(4000,2000+Math.ceil(maxResults/4)*2000));
  return Math.max(now,responseDeadline-verificationMs-1500);
}

/** Sources get most of the budget (~6.4 s of 8.5 s): checking files usually takes 1-3 s, a slow source often needs 5-6 s. */
export function playbackSearchDeadline(deadline:number,now=Date.now()):number {
  const reserve=Math.min(10000,Math.max(2000,(deadline-now)/4));
  return Math.max(now,Math.min(deadline-reserve,now+PLAYBACK_SEARCH_WAIT_MS));
}
