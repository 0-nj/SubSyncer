import type { AICue } from './subtitles.js';
import { RATE_CANDIDATES } from '../verify/cues.js';

/**
 * Gender and number hints from a second subtitle, after AMS Localization's dual_source_matcher idea (MIT). Its maker
 * watched the video, and these languages mark in the verb or pronoun what English hides, as Arabic does: Hebrew in
 * almost every "you" (אתה / את) and in the present tense (יודע / יודעת); Polish, Russian, Ukrainian, Croatian, Serbian and
 * Czech in the past tense (zrobiłeś / zrobiłaś, знал / знала, rekao / rekla). Tried in that order (2026-12-09); Spanish
 * and Portuguese, which mark only adjectives, are no longer asked for. No file that lines up: no hints. The other file is usually another release, so its timing is first matched to the source's by the
 * offset most cue starts agree on, also at another frame rate (25 / 24 / 23.976 fps, after AMS's sub_align); a file
 * that does not line up gives no hints.
 */
export const ORACLE_LANGUAGES = ['he', 'pl', 'ru', 'uk', 'hr', 'sr', 'cs'] as const;
export type OracleSource = { language: string; subtitle: string };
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

/**
 * The first candidate (in ORACLE_LANGUAGES order) whose file lines up with the source and gives hints for at least a
 * tenth of the lines where gender can matter; a file of another release that does not line up counts as no file. Lines
 * that file has no hint for are filled from the next file that lines up (two files at most): Russian may miss a line
 * Croatian has.
 */
export function pickOracle(source: AICue[], candidates: OracleSource[], parse: (text: string) => AICue[]): { language: string; hints: Map<number, string>; tried: string[]; used?: string[] } | undefined {
  const personal = source.filter(cue => PERSONAL.test(cue.text)).length, tried: string[] = [], used: string[] = [];
  let hints: Map<number, string> | undefined;
  for (const candidate of candidates) {
    tried.push(candidate.language);
    let found: Map<number, string>;
    try { found = oracleHints(source, parse(candidate.subtitle)); } catch { continue; }
    if (!found.size || found.size < personal * 0.1) continue;
    used.push(candidate.language);
    if (!hints) { hints = found; continue; }
    for (const [id, hint] of found) if (!hints.has(id)) hints.set(id, hint);
    break;
  }
  if (hints) return { language: used[0]!, hints, tried, used };
  return tried.length ? { language: '', hints: new Map(), tried } : undefined;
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
