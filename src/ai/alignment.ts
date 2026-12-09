/**
 * Lines answered one place off: each cue carries the translation of its neighbour while every ID is still present and
 * even the echoed "src" word is right (GLM 5.3 Flash, Spanish source, cues 467–580, 2026-12-09: the model copied src next
 * to the ID but its text slid by one). Text length follows its source closely, so over a run of cues the translation
 * fits the neighbouring cue's length far better than its own. Measured on ten real 600-line files: the shifted one at
 * 0.19 of its own fit, all nine aligned ones 0.93 or more; flagged below 0.55 (and see SHIFT_MIN_MISS).
 */
import type { AICue } from './subtitles.js';

export const SHIFT_WINDOW = 10, SHIFT_RATIO = 0.55;
/** A window must also fit its own cues badly: on average more than 0.25 (about 28% longer or shorter than usual). The real
 *  shifted windows averaged 0.29 or more, aligned files about 0.20; without it, lines of near-equal length ("Line 1",
 *  "Line 2") could look one place off on noise alone. */
export const SHIFT_MIN_MISS = 0.25;
const visible = (text: string) => text.replace(/<[^<>]*>|\{[^{}]*\}/g, '').replace(/\s+/g, ' ').trim().length;

/** Index ranges [first, last] of `cues` whose translations look one cue off; empty when the batch is too short to tell. */
export function shiftedRanges(cues: Array<Pick<AICue, 'text'>>, text: string[], window = SHIFT_WINDOW, ratio = SHIFT_RATIO): Array<[number, number]> {
  if (cues.length < window * 2 || text.length !== cues.length) return [];
  const lengths = cues.map((cue, i) => [visible(cue.text), visible(text[i] ?? '')] as const);
  const ratios = lengths.filter(([s, t]) => s >= 8 && t > 0).map(([s, t]) => t / s).sort((a, b) => a - b);
  if (ratios.length < window * 2) return [];
  const usual = ratios[Math.floor(ratios.length / 2)]!;
  // how badly translation i fits source i+d (1 when either side is empty or missing)
  const miss = (i: number, d: number) => {
    const j = i + d, s = lengths[j]?.[0] ?? 0, t = lengths[i]![1];
    return s && t ? Math.abs(Math.log(t / (usual * s))) : 1;
  };
  const sum = (start: number, d: number) => { let total = 0; for (let i = start; i < start + window; i++) total += miss(i, d); return total; };
  const ranges: Array<[number, number]> = [];
  for (let start = 1; start + window < cues.length; start++) {
    const own = sum(start, 0);
    if (own > SHIFT_MIN_MISS * window && Math.min(sum(start, -1), sum(start, 1)) < ratio * own) {
      const last = ranges.at(-1), end = start + window - 1;
      if (last && start <= last[1] + 1) last[1] = end; else ranges.push([start, end]);
    }
  }
  return ranges;
}
