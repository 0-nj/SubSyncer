import type { AICue } from './subtitles.js';

/**
 * Gender and number hints from a second subtitle (Spanish, Portuguese, Russian or Polish), after AMS Localization's
 * dual_source_matcher idea (MIT): those languages mark what English hides ("estás lista" = you, a woman; "ustedes" =
 * you, several). The other file is usually another release, so its timing is first matched to the source's by the
 * offset most cue starts agree on; a file that does not line up gives no hints.
 */
export const ORACLE_LANGUAGES = ['es', 'pt', 'pt-br', 'ru', 'pl'] as const;
export const MAX_HINT = 160;
/** Lines where the hint can decide something: someone is addressed, or the speaker talks about themselves. */
const PERSONAL = /\b(?:you|your|yours|yourself|yourselves|y'all|ya|i|i'm|i've|i'll|i'd|me|my|myself|we|we're|us|our)\b/i;

/** Offset (milliseconds, as AICue times) to add to oracle times so they line up with the source; undefined when too few cues agree. */
export function oracleOffset(source: AICue[], oracle: AICue[]): number | undefined {
  if (source.length < 10 || oracle.length < 10) return undefined;
  const votes = new Map<number, number>(), step = Math.max(1, Math.floor(source.length / 300));
  let j = 0;
  for (let i = 0; i < source.length; i += step) {
    const s = source[i]!.start;
    while (j < oracle.length && oracle[j]!.start < s - 30000) j++;
    for (let k = j; k < oracle.length && oracle[k]!.start <= s + 30000; k++) {
      const bucket = Math.round((s - oracle[k]!.start) / 250) * 250;
      votes.set(bucket, (votes.get(bucket) ?? 0) + 1);
    }
  }
  let best: number | undefined, bestVotes = 0;
  for (const [bucket, count] of votes) { const near = count + (votes.get(bucket - 250) ?? 0) + (votes.get(bucket + 250) ?? 0); if (near > bestVotes) { bestVotes = near; best = bucket; } }
  if (best === undefined) return undefined;
  // At least a quarter of the sampled source cues must start within 400 ms of an oracle cue at that offset.
  let matched = 0, sampled = 0; j = 0;
  for (let i = 0; i < source.length; i += step) {
    sampled++;
    const s = source[i]!.start;
    while (j < oracle.length && oracle[j]!.start + best < s - 400) j++;
    if (j < oracle.length && Math.abs(oracle[j]!.start + best - s) <= 400) matched++;
  }
  return matched >= sampled * 0.25 ? best : undefined;
}

/** cue id → the oracle's words at the same moment, only for lines where gender or number can matter. */
export function oracleHints(source: AICue[], oracle: AICue[]): Map<number, string> {
  const hints = new Map<number, string>(), offset = oracleOffset(source, oracle);
  if (offset === undefined) return hints;
  let j = 0;
  for (const cue of source) {
    if (!PERSONAL.test(cue.text)) continue;
    while (j < oracle.length && oracle[j]!.end + offset <= cue.start) j++;
    const parts: string[] = [];
    for (let k = j; k < oracle.length && oracle[k]!.start + offset < cue.end; k++) {
      const o = oracle[k]!, a = o.start + offset, b = o.end + offset;
      const overlap = Math.min(b, cue.end) - Math.max(a, cue.start), union = Math.max(b, cue.end) - Math.min(a, cue.start);
      if (union > 0 && overlap / union >= 0.3) parts.push(o.text.replace(/<[^<>]*>|\{[^{}]*\}/g, '').replace(/\s+/g, ' ').trim());
    }
    const hint = parts.filter(Boolean).join(' / ');
    if (hint) hints.set(cue.id, hint.slice(0, MAX_HINT));
  }
  return hints;
}
