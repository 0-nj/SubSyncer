/** Cue parsing and timeline alignment against a reference timeline (milliseconds, no audio decoding). */

import {parseAssDialogue,parseTimingLine} from '../shift/timestamps.js';

/** Cue start times, in seconds, ascending. */
export type Timeline = number[];

/** Framerate ratios worth trying (23.976 vs 25 fps drifts progressively). */
export const RATE_CANDIDATES = [
  1, 25 / 23.976, 23.976 / 25, 24 / 23.976, 23.976 / 24, 25 / 24, 24 / 25,
] as const;

/** Frame rates subtitles are commonly authored for. */
const COMMON_FPS = [23.976, 24, 25];
/** Rates a subtitle can need for this video (`S / V`); unknown frame rates keep every candidate. */
export function plausibleRates(fps: number | undefined): readonly number[] {
  if (fps === undefined || !Number.isFinite(fps) || fps <= 0) return RATE_CANDIDATES;
  const near = (a: number, b: number) => Math.abs(a / b - 1) < 0.002;
  const base = [23.976, 24, 25, 29.97, 30, 47.952, 48, 50, 59.94, 60].find(f => near(f, fps));
  if (base === undefined) return RATE_CANDIDATES;
  // Content speed: PAL (25/50) plays film 4% fast; NTSC-derived rates carry film-speed content.
  const speeds = base === 25 || base === 50 ? [25] : base === 24 || base === 48 ? [24] : base === 23.976 || base === 47.952 ? [23.976] : [23.976, 24];
  const wanted = speeds.flatMap(v => COMMON_FPS.map(s => s / v));
  const rates = RATE_CANDIDATES.filter(r => r === 1 || wanted.some(w => near(w, r)));
  return rates.length ? rates : RATE_CANDIDATES;
}

/** Real subtitles have a few thousand onsets; beyond this, alignment is refused rather than run. */
export const MAX_ALIGN_ONSETS = 10_000;

/** Cue start times from SRT, VTT or ASS, without injected advertising cues at the start. */
export function parseTimeline(content: string): Timeline {
  const times: number[] = [];
  const lines = content.split('\n');
  for (const line of lines) {
    if (!line.includes('-->')) continue;
    const timing = parseTimingLine(line);
    if (timing) times.push(timing.start);
  }

  // ASS/SSA uses `Dialogue: 0,0:00:25.37,0:00:26.46,...`
  if (times.length === 0) {
    for (const line of lines) {
      const d = parseAssDialogue(line);
      if (d) times.push(d.start);
    }
  }

  times.sort((a, b) => a - b);
  return stripInjectedHeader(times);
}

/** Drop a lone attribution cue sitting well before the body. */
function stripInjectedHeader(times: Timeline): Timeline {
  if (times.length < 3) return times;
  const [first, second] = [times[0]!, times[1]!];
  if (first <= 2 && second - first > 5) return times.slice(1);
  return times;
}

export interface Alignment {
  /** Seconds to add to the candidate to reach the reference. */
  offset: number;
  /** Multiplier applied to the candidate's timeline before the offset. */
  rate: number;
  /** Fraction of candidate cues that land near a reference cue, 0..1. */
  agreement: number;
  /** Agreement of the best competing transform (>1 s apart): two cuts of one episode make two peaks. */
  runnerUp?: number;
  /** A substantial beginning/middle/end section needs another offset. */
  differentCut?: boolean;
  /** Largest movement at the first or last cue, including gradual drift. */
  maxMovement?: number;
  /** Interval/group validation, when both downloaded files expose durations. */
  groupConsistent?: boolean;
  /** Bounded alternative hypotheses for interval-based disambiguation. */
  alternatives?: Array<{ offset: number; rate: number; agreement: number }>;
}

/** Alignment options: histogram peaks per rate, refined offsets, small rate fits; tolerates SDH vs non-SDH. */
export interface AlignOptions {
  /** Bounded onset jitter, used for verified embedded video references across languages. */
  matchTolerance?: number;
  /** Ignore hypotheses that shift further than this, in seconds. */
  maxOffset?: number;
  /** Restrict the framerate ratios considered. */
  rates?: readonly number[];
  /** Margin a non-1 rate must win by; stretching can manufacture coincidences. */
  rateMargin?: number;
  /** Frame rate the reference video declares; narrows the framerate ratios tried. */
  videoFps?: number;
}

/**
 * Collapse onsets within `gap` seconds of the previous one. Typeset releases stack one sign as many
 * cues (2742 vs ~268), which once clamped agreement to 1.00 at a meaningless offset.
 */
export function distinctOnsets(times: Timeline, gap = 0.25): Timeline {
  const out: number[] = [];
  for (const t of times) {
    if (out.length === 0 || t - out[out.length - 1]! >= gap) out.push(t);
  }
  return out;
}

const MATCH_TOLERANCE = 0.35;
/** Speed difference that is a refit of the same timing (±0.1% drift search around e.g. 1.0012). */
const NESTED_RATE = 0.0025;

/** The same timing fitted with slightly different drift (crosses the winner, ≤0.25% apart): not a rival. */
export function sameTimingFit(winner: { rate: number; offset: number }, other: { rate: number; offset: number }, samples: readonly number[]): boolean {
  return Math.abs(other.rate - winner.rate) <= NESTED_RATE &&
    samples.some(t => Math.abs(t * (other.rate - winner.rate) + other.offset - winner.offset) <= 1);
}
const MIN_FIT_PAIRS = 20;

interface Pair { candidate: number; reference: number }
interface Hypothesis extends Alignment { pairs: Pair[]; error: number }

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Count ordered, unique matches: dense or layered cues cannot vote repeatedly. */
function measure(candidate: Timeline, reference: Timeline, rate: number, offset: number, tolerance = MATCH_TOLERANCE): Hypothesis {
  const pairs: Pair[] = [];
  let cursor = 0;
  for (const time of candidate) {
    const mapped = time * rate + offset;
    while (cursor < reference.length && reference[cursor]! < mapped - tolerance) cursor++;
    if (cursor === reference.length) break;
    let nearest = cursor;
    while (nearest + 1 < reference.length &&
      Math.abs(reference[nearest + 1]! - mapped) < Math.abs(reference[nearest]! - mapped)) nearest++;
    if (Math.abs(reference[nearest]! - mapped) <= tolerance) {
      pairs.push({ candidate: time, reference: reference[nearest]! });
      cursor = nearest + 1;
    }
  }
  return {
    rate, offset, pairs,
    agreement: pairs.length / Math.min(candidate.length, reference.length),
    error: pairs.length ? median(pairs.map(p => Math.abs(p.reference - (p.candidate * rate + offset)))) : Infinity,
  };
}

function better(a: Hypothesis, b: Hypothesis): boolean {
  return a.pairs.length > b.pairs.length ||
    (a.pairs.length === b.pairs.length && a.error < b.error - 1e-8);
}

/** Keep several separated peaks so refinement never hides a competing cut. */
function offsetSeeds(candidate: Timeline, reference: Timeline, rate: number, maxOffset: number): number[] {
  const binSize = 0.25;
  // A flat array over the bounded offset range: no hashing per pair.
  const range = Number.isFinite(maxOffset) && maxOffset <= 3600 ? Math.ceil(maxOffset / binSize) + 1 : undefined;
  const flat = range === undefined ? undefined : new Uint32Array(range * 2 + 1);
  const hist = new Map<number, number>();
  let lo = 0, hi = 0;
  for (const time of candidate) {
    const scaled = time * rate;
    while (lo < reference.length && reference[lo]! < scaled - maxOffset) lo++;
    hi = Math.max(lo, hi);
    while (hi < reference.length && reference[hi]! <= scaled + maxOffset) hi++;
    for (let i = lo; i < hi; i++) {
      const bin = Math.round((reference[i]! - scaled) / binSize);
      if (flat) flat[bin + range!]!++;
      else hist.set(bin, (hist.get(bin) ?? 0) + 1);
    }
  }
  if (flat) for (let i = 0; i < flat.length; i++) if (flat[i]) hist.set(i - range!, flat[i]!);
  const peaks = [...hist].sort((a, b) => b[1] - a[1] || Math.abs(a[0]) - Math.abs(b[0]));
  const seeds = [0];
  for (const [bin] of peaks) {
    const offset = bin * binSize;
    if (Math.abs(offset) <= maxOffset && seeds.every(s => Math.abs(s - offset) > 0.5)) seeds.push(offset);
    if (seeds.length === 5) break;
  }
  return seeds;
}

function refine(candidate: Timeline, reference: Timeline, rate: number, offset: number,
  maxOffset: number, fitRate: boolean, tolerance = MATCH_TOLERANCE): Hypothesis {
  let best = measure(candidate, reference, rate, offset, tolerance);
  // Embedded references across languages may jitter on both sides of the
  // histogram peak. Collect the complete corridor before median refinement.
  if (tolerance > MATCH_TOLERANCE) {
    for (const delta of [-tolerance, -tolerance / 2, tolerance / 2, tolerance]) {
      if (Math.abs(offset + delta) > maxOffset) continue;
      const probe = measure(candidate, reference, rate, offset + delta, tolerance);
      if (better(probe, best)) best = probe;
    }
  }
  for (let iteration = 0; iteration < 3 && best.pairs.length; iteration++) {
    const residual = median(best.pairs.map(p => p.reference - (p.candidate * best.rate + best.offset)));
    if (Math.abs(best.offset + residual) > maxOffset) break;
    const next = measure(candidate, reference, best.rate, best.offset + residual, tolerance);
    if (!better(next, best)) break;
    best = next;
  }
  // A narrow cluster cannot establish whole-film drift. Only fit a small
  // adjustment around the seed when matches cover most of the target span.
  const span = candidate[candidate.length - 1]! - candidate[0]!;
  // The wider fitting corridor collects small gradual drift across the film;
  // only strict 350ms matches determine whether the fit may replace the seed.
  const fitting = measure(candidate, reference, best.rate, best.offset, Math.max(0.75, tolerance));
  if (fitRate && fitting.pairs.length >= MIN_FIT_PAIRS && fitting.agreement >= 0.7 &&
    fitting.pairs[fitting.pairs.length - 1]!.candidate - fitting.pairs[0]!.candidate >= Math.max(120, span * 0.5)) {
    const x = fitting.pairs.reduce((s, p) => s + p.candidate, 0) / fitting.pairs.length;
    const y = fitting.pairs.reduce((s, p) => s + p.reference, 0) / fitting.pairs.length;
    const variance = fitting.pairs.reduce((s, p) => s + (p.candidate - x) ** 2, 0);
    const covariance = fitting.pairs.reduce((s, p) => s + (p.candidate - x) * (p.reference - y), 0);
    const fittedRate = covariance / variance;
    const fittedOffset = y - fittedRate * x;
    if (Number.isFinite(fittedRate) && fittedRate >= 0.94 && fittedRate <= 1.07 &&
      Math.abs(fittedRate - rate) <= 0.002 && Math.abs(fittedOffset) <= maxOffset) {
      const next = measure(candidate, reference, Math.abs(fittedRate - 1) < 1e-8 ? 1 : fittedRate,
        Math.abs(fittedOffset) < 1e-8 ? 0 : fittedOffset, tolerance);
      if (better(next, best)) best = next;
    }
  }
  return best;
}

/** Refuse a uniform transform when a substantial third supports another offset nearly as well. */
export function hasInconsistentSegments(candidate: Timeline, reference: Timeline, alignment: Alignment,
  maxOffset = 180, tolerance = MATCH_TOLERANCE): boolean {
  if (candidate.length < 24 || reference.length < 24) return false;
  const first = candidate[0]!, span = candidate[candidate.length - 1]! - first;
  if (span < 120) return false;
  for (let segment = 0; segment < 3; segment++) {
    const part = candidate.filter(t => Math.min(2, Math.floor((t - first) / span * 3)) === segment);
    if (part.length < Math.max(8, candidate.length * 0.1)) continue;
    const global = measure(part, reference, alignment.rate, alignment.offset, tolerance).pairs.length / part.length;
    for (const offset of offsetSeeds(part, reference, alignment.rate, maxOffset)) {
      const other = refine(part, reference, alignment.rate, offset, maxOffset, false, tolerance);
      const score = other.pairs.length / part.length;
      if (Math.abs(other.offset - alignment.offset) >= 1 && score >= Math.max(0.3, global - 0.15)) return true;
    }
  }
  return false;
}

export function align(
  rawCandidate: Timeline,
  rawReference: Timeline,
  options: AlignOptions = {},
): Alignment {
  const empty: Alignment = { offset: 0, rate: 1, agreement: 0 };
  const candidate = distinctOnsets(rawCandidate.filter(Number.isFinite).sort((a, b) => a - b));
  const reference = distinctOnsets(rawReference.filter(Number.isFinite).sort((a, b) => a - b));
  if (candidate.length < 5 || reference.length < 5) return empty;
  if (candidate.length > MAX_ALIGN_ONSETS || reference.length > MAX_ALIGN_ONSETS) return empty;
  const maxOffset = options.maxOffset ?? 180;
  const tolerance = options.matchTolerance === undefined ? MATCH_TOLERANCE : Math.max(0.1, Math.min(1, options.matchTolerance));
  const rates = options.rates ?? plausibleRates(options.videoFps);
  const searchRates = options.rates ? rates : [...rates, 0.999, 1.001];
  const hypotheses: Hypothesis[] = [];
  // Explicit single-rate searches (consensus and segment checks) stay fixed.
  const fitRate = rates.length > 1;
  for (const rate of searchRates) {
    if (!Number.isFinite(rate) || rate <= 0) continue;
    for (const offset of offsetSeeds(candidate, reference, rate, maxOffset)) {
      hypotheses.push(refine(candidate, reference, rate, offset, maxOffset, fitRate, tolerance));
    }
  }
  if (!hypotheses.length) return empty;
  let best = hypotheses.reduce((a, b) => better(b, a) ? b : a);
  const identity = hypotheses.filter(h => h.rate === 1);
  if (best.rate !== 1 && Math.abs(best.rate - 1) > 0.002 && identity.length) {
    const fixed = identity.reduce((a, b) => better(b, a) ? b : a);
    if (best.agreement - fixed.agreement < (options.rateMargin ?? 0.08)) best = fixed;
  }
  const samples = [candidate[0]!, (candidate[0]! + candidate[candidate.length - 1]!) / 2, candidate[candidate.length - 1]!];
  let runnerUp = 0;
  for (const other of hypotheses) {
    if (sameTimingFit(best, other, samples)) continue;
    if (samples.some(t => Math.abs(t * (other.rate - best.rate) + other.offset - best.offset) > 1)) {
      runnerUp = Math.max(runnerUp, other.agreement);
    }
  }
  const result: Alignment = { offset: best.offset, rate: best.rate, agreement: best.agreement, runnerUp };
  result.differentCut = hasInconsistentSegments(candidate, reference, result, maxOffset, tolerance);
  result.maxMovement = Math.max(...samples.map(t => Math.abs(t * (best.rate - 1) + best.offset)));
  result.alternatives = [];
  for (const other of hypotheses) {
    if (other.agreement < best.agreement - 0.1) continue;
    const distinct = (h: { rate: number; offset: number }) =>
      samples.some(t => Math.abs(t * (h.rate - other.rate) + h.offset - other.offset) > 0.1);
    if (distinct(best) && result.alternatives.every(distinct)) {
      result.alternatives.push({ offset: other.offset, rate: other.rate, agreement: other.agreement });
    }
  }
  return result;
}

/** Runner-up strength (relative to the winner) at which one offset stops being believable. */
export const AMBIGUITY_RATIO = 0.5;

/** Better explained by more than one offset: no global shift is correct, so leave the file alone. */
export function isAmbiguous(a: Alignment): boolean {
  if (a.differentCut) return true;
  if (a.groupConsistent === false) return true;
  if (!a.runnerUp || a.agreement <= 0) return false;
  // Dense SDH tracks create incidental peaks; a stable winner with a big absolute lead is not ambiguous.
  const clearWinner = a.differentCut === false && a.agreement >= 0.7 &&
    a.agreement - a.runnerUp >= 0.2;
  return !clearWinner && a.runnerUp / a.agreement >= AMBIGUITY_RATIO;
}

/** Whether the subtitle will track the video; offsets and drift are correctable, low agreement is not. */
export function isTrustworthy(a: Alignment, minAgreement = 0.35): boolean {
  return !a.differentCut && a.groupConsistent !== false && a.agreement >= minAgreement;
}
