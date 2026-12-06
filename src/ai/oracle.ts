import type { AICue } from './subtitles.js';
import { RATE_CANDIDATES } from '../verify/cues.js';

/**
 * Gender and number hints from a second subtitle (Spanish, Portuguese, Russian or Polish), after AMS Localization's
 * dual_source_matcher idea (MIT): those languages mark what English hides ("estás lista" = you, a woman; "ustedes" =
 * you, several). The other file is usually another release, so its timing is first matched to the source's by the
 * offset most cue starts agree on, also at another frame rate (25 / 24 / 23.976 fps, after AMS's sub_align); a file
 * that does not line up gives no hints.
 */
export const ORACLE_LANGUAGES = ['es', 'pt', 'pt-br', 'ru', 'pl'] as const;
export const MAX_HINT = 160;
/** Lines where the hint can decide something: someone is addressed, or the speaker talks about themselves. */
const PERSONAL = /\b(?:you|your|yours|yourself|yourselves|y'all|ya|i|i'm|i've|i'll|i'd|me|my|myself|we|we're|us|our)\b/i;

export type OracleAlignment = { ratio: number; offset: number };

/** The offset most sampled source cues agree on for oracle starts multiplied by `ratio`, and how many sampled cues start within 400 ms of an oracle cue there. */
function vote(source: AICue[], oracle: AICue[], ratio: number, step: number): { offset: number; matched: number; sampled: number } | undefined {
  const votes = new Map<number, number>();
  let j = 0;
  for (let i = 0; i < source.length; i += step) {
    const s = source[i]!.start;
    while (j < oracle.length && oracle[j]!.start * ratio < s - 30000) j++;
    for (let k = j; k < oracle.length && oracle[k]!.start * ratio <= s + 30000; k++) {
      const bucket = Math.round((s - oracle[k]!.start * ratio) / 250) * 250;
      votes.set(bucket, (votes.get(bucket) ?? 0) + 1);
    }
  }
  let best: number | undefined, bestVotes = 0;
  for (const [bucket, count] of votes) { const near = count + (votes.get(bucket - 250) ?? 0) + (votes.get(bucket + 250) ?? 0); if (near > bestVotes) { bestVotes = near; best = bucket; } }
  if (best === undefined) return undefined;
  let matched = 0, sampled = 0; j = 0;
  for (let i = 0; i < source.length; i += step) {
    sampled++;
    const s = source[i]!.start;
    while (j < oracle.length && oracle[j]!.start * ratio + best < s - 400) j++;
    if (j < oracle.length && Math.abs(oracle[j]!.start * ratio + best - s) <= 400) matched++;
  }
  return { offset: best, matched, sampled };
}

/**
 * Speed ratio and offset (milliseconds, as AICue times) that map oracle times onto the source: source ≈ oracle × ratio
 * + offset. Another speed is chosen only when it lines up clearly more cues than the same speed (at least 3 and a tenth
 * of the sampled cues more), as AMS does; undefined when fewer than a quarter of the sampled source cues line up.
 */
export function oracleAlignment(source: AICue[], oracle: AICue[]): OracleAlignment | undefined {
  if (source.length < 10 || oracle.length < 10) return undefined;
  const step = Math.max(1, Math.floor(source.length / 300));
  const same = vote(source, oracle, 1, step);
  let chosen = same && { ratio: 1, ...same };
  // The speeds the sync check also tries (AMS's sub_align FPS_RATIOS): 25 fps PAL against 23.976, 24 against 23.976, 25 against 24.
  for (const ratio of RATE_CANDIDATES.slice(1)) {
    const other = vote(source, oracle, ratio, step);
    if (other && other.matched - (same?.matched ?? 0) >= Math.max(3, other.sampled * 0.1) && other.matched > (chosen?.matched ?? 0)) chosen = { ratio, ...other };
  }
  // At least a quarter of the sampled source cues must start within 400 ms of an oracle cue.
  return chosen && chosen.matched >= chosen.sampled * 0.25 ? { ratio: chosen.ratio, offset: chosen.offset } : undefined;
}

/** Offset (milliseconds) to add to oracle times at the same speed; undefined when too few cues agree. */
export function oracleOffset(source: AICue[], oracle: AICue[]): number | undefined {
  if (source.length < 10 || oracle.length < 10) return undefined;
  const found = vote(source, oracle, 1, Math.max(1, Math.floor(source.length / 300)));
  return found && found.matched >= found.sampled * 0.25 ? found.offset : undefined;
}

/** cue id → the oracle's words at the same moment, only for lines where gender or number can matter. */
export function oracleHints(source: AICue[], oracle: AICue[]): Map<number, string> {
  const hints = new Map<number, string>(), aligned = oracleAlignment(source, oracle);
  if (!aligned) return hints;
  const { ratio, offset } = aligned;
  let j = 0;
  for (const cue of source) {
    if (!PERSONAL.test(cue.text)) continue;
    while (j < oracle.length && oracle[j]!.end * ratio + offset <= cue.start) j++;
    const parts: string[] = [];
    for (let k = j; k < oracle.length && oracle[k]!.start * ratio + offset < cue.end; k++) {
      const o = oracle[k]!, a = o.start * ratio + offset, b = o.end * ratio + offset;
      const overlap = Math.min(b, cue.end) - Math.max(a, cue.start), union = Math.max(b, cue.end) - Math.min(a, cue.start);
      if (union > 0 && overlap / union >= 0.3) parts.push(o.text.replace(/<[^<>]*>|\{[^{}]*\}/g, '').replace(/\s+/g, ' ').trim());
    }
    const hint = parts.filter(Boolean).join(' / ');
    if (hint) hints.set(cue.id, hint.slice(0, MAX_HINT));
  }
  return hints;
}
