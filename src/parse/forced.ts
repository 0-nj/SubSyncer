/**
 * Forced-subtitle detection (signs and foreign dialogue only). Uses two signals since neither is
 * reliable alone: the name, and a cue count too low for a full track.
 */
import type { Verification } from '../types.js';

const FORCED_NAME = /\b(forced|forcedn?arrative)\b/i;
const SIGNS_SONGS = /\b(signs?[\s._-]?(?:and|&)?[\s._-]?songs?)\b/gi;
/** Quality, source or codec tags: release tags follow them, episode titles precede them. */
const TECHNICAL = /\b(?:\d{3,4}p|[48]k|uhd|web-?dl|webrip|web|bluray|blu-ray|bdrip|brrip|hdtv|dvdrip|remux|x26[45]|h\.?26[45]|hevc|avc|aac|ac3|ddp?5\.1)\b/i;
/** "Signs & Songs" marks a forced track only as a release tag, not inside an episode title. */
function signsTag(text: string): boolean {
  for (const m of text.matchAll(SIGNS_SONGS)) {
    const before = text.slice(0, m.index), after = text.slice(m.index! + m[0].length);
    const bracketed = /[[(][^\])]*$/.test(before) && /^[^[(]*[\])]/.test(after);
    if (bracketed || TECHNICAL.test(before) || /^[\s._-]*(?:\.[a-z0-9]{2,4})?$/i.test(after)) return true;
  }
  return false;
}

/** Fewer cues than this over normal running time means signs, not dialogue. */
const FORCED_CUE_CEILING = 90;

/** Minimum span, in seconds, before a low cue count means anything. */
const MIN_SPAN_SECONDS = 20 * 60;

export interface ForcedSignals {
  /** The release name advertises a forced track. */
  byName: boolean;
  /** The cue density is far too low for full dialogue. */
  byDensity: boolean;
}

export function detectForced(releaseText: string, verification?: Verification): ForcedSignals {
  const byName = FORCED_NAME.test(releaseText) || signsTag(releaseText);

  let byDensity = false;
  const cues = verification?.cueCount;
  const first = verification?.firstCue;
  const last = verification?.lastCue;
  if (cues !== undefined && first !== undefined && last !== undefined) {
    const span = last - first;
    if (span >= MIN_SPAN_SECONDS && cues < FORCED_CUE_CEILING) byDensity = true;
  }

  return { byName, byDensity };
}

/** Forced if the name says so, or if cue density is too low for a dialogue track. */
export function isForced(signals: ForcedSignals): boolean {
  return signals.byName || signals.byDensity;
}
