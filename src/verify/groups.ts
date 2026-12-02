import {parseAssDialogue,parseTimingHeader} from '../shift/timestamps.js';
import type { Alignment } from './cues.js';

/** Timing only: grouping never compares, translates, or rewrites dialogue. */
export interface CueInterval { start: number; end: number }
export interface GroupMatch {
  coverage: number;
  averageCost: number;
  consistent: boolean;
  referenceCoverage?: number;
  windowsChecked?: number;
  onsetValidated?: boolean;
}

/** Accept translation-wide line-length differences, never a new timing transform. */
function validateEmbeddedOnsets(target: CueInterval[], reference: CueInterval[], alignment: Alignment): Partial<GroupMatch> | undefined {
  if (alignment.differentCut !== false || alignment.agreement < 0.8 ||
      alignment.agreement - (alignment.runnerUp ?? 0) < 0.2) return;
  const targetSpan = target.at(-1)!.start - target[0]!.start;
  const referenceSpan = reference.at(-1)!.start - reference[0]!.start;
  if (Math.min(targetSpan, referenceSpan) < 300 || Math.min(targetSpan, referenceSpan) / Math.max(targetSpan, referenceSpan) < 0.8) return;
  const matched = new Uint8Array(target.length), covered = new Uint8Array(reference.length);
  const observable = new Uint8Array(target.length);
  const totals = [0, 0, 0], differentEnds = [0, 0, 0];
  let cursor = 0, used = -1, overlap = 0;
  for (let i = 0; i < target.length; i++) {
    const cue = target[i]!, end = Math.min(cue.end, cue.start + 15);
    while (overlap < reference.length && reference[overlap]!.end <= cue.start) overlap++;
    if (overlap < reference.length && reference[overlap]!.start < end) observable[i] = 1;
    while (cursor + 1 < reference.length && Math.abs(reference[cursor + 1]!.start - cue.start) < Math.abs(reference[cursor]!.start - cue.start)) cursor++;
    const nearest = reference[cursor]!;
    if (cursor <= used || Math.abs(nearest.start - cue.start) > 0.5) continue;
    used = cursor; matched[i] = 1; observable[i] = 1;
    const segment = Math.min(2, Math.floor((cue.start - target[0]!.start) / targetSpan * 3));
    totals[segment]!++;
    if (Math.abs(nearest.end - cue.end) > 0.75) differentEnds[segment]!++;
    // A verified onset can introduce several reference lines merged in the
    // translation. Bound the interval so a long bogus cue cannot cover a film.
    for (let j = cursor; j < reference.length && reference[j]!.start <= end + 0.5; j++) covered[j] = 1;
  }
  // Only systematic boundary differences warrant this alternative. Isolated
  // damaged durations must still fail the existing duration validation.
  if (totals.some((n, i) => n < 8 || differentEnds[i]! / n < 0.15)) return;
  const matches = matched.reduce((a, b) => a + b, 0);
  const observed = observable.reduce((a, b) => a + b, 0);
  const referenceCoverage = covered.reduce((a, b) => a + b, 0) / reference.length;
  if (matches < 50 || matches / observed < 0.85 || referenceCoverage < 0.9) return;
  let windowsChecked = 0;
  for (const [cues, hits, visible] of [[target, matched, observable], [reference, covered, undefined]] as const) {
    let run = 0, runStart = 0;
    for (let i = 0; i < cues.length; i++) {
      if (hits[i] || (visible && !visible[i])) { run = 0; continue; }
      if (run++ === 0) runStart = cues[i]!.start;
      if (run >= 6 && cues[i]!.end - runStart >= 15) return;
    }
    let left = 0, right = 0;
    for (let start = Math.floor(cues[0]!.start / 150) * 150; start <= cues.at(-1)!.start; start += 150) {
      while (left < cues.length && cues[left]!.start < start) left++;
      right = Math.max(left, right);
      while (right < cues.length && cues[right]!.start < start + 300) right++;
      let count = 0, total = 0;
      for (let i = left; i < right; i++) {
        if (visible && !visible[i]) continue;
        total++; count += hits[i]!;
      }
      if (total < 8) continue;
      windowsChecked++;
      if (count / total < 0.75) return;
    }
  }
  if (windowsChecked < 6) return;
  return { consistent: true, onsetValidated: true, referenceCoverage, windowsChecked };
}

/** SRT/WebVTT (including short timestamps), and ASS/SSA Dialogue records. */
export function parseCueIntervals(content: string): CueInterval[] {
  const cues: CueInterval[] = [];
  const lines = content.split('\n');
  for (const line of lines) {
    if (!line.includes('-->')) continue;
    const timing = parseTimingHeader(line);
    if (timing) cues.push({ start: timing.start, end: timing.end });
  }
  if (!cues.length) {
    for (const line of lines) {
      const dialogue = parseAssDialogue(line);
      if (dialogue) cues.push(dialogue);
    }
  }
  return cues.filter(c => Number.isFinite(c.start) && Number.isFinite(c.end) && c.start >= 0 && c.end > c.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

const SHAPES = [[1, 1], [1, 2], [2, 1], [1, 3], [3, 1]] as const;
const BAND = 16;
const SKIP_COST = 1.5;
interface Match { i: number; j: number; a: number; b: number; previous?: Match }
interface State { cost: number; matched: number; groups: number; matchCost: number; j: number; segments: number[]; path?: Match }

/** Validate where the unmatched dialogue occurs, in both directions. */
function distributedMatches(target: CueInterval[], reference: CueInterval[], path: Match | undefined) {
  const targetMatched = new Uint8Array(target.length), referenceMatched = new Uint8Array(reference.length);
  for (let match = path; match; match = match.previous) {
    targetMatched.fill(1, match.i, match.i + match.a);
    referenceMatched.fill(1, match.j, match.j + match.b);
  }
  const referenceCoverage = referenceMatched.reduce((sum, value) => sum + value, 0) / reference.length;
  // Target-only cues inside gaps of an embedded translation are not evidence; reference cues always count.
  let cursor = 0;
  const observable = target.map((cue, i) => {
    if (targetMatched[i]) return true;
    while (cursor < reference.length && reference[cursor]!.end <= cue.start) cursor++;
    return cursor < reference.length && reference[cursor]!.start < cue.end;
  });
  let windowsChecked = 0, consistent = true;
  // Overlapping five-minute windows catch a local failure hidden by a strong
  // whole-film score. Sparse windows do not provide enough evidence to vote.
  for (const [cues, matched, minimum] of [[target, targetMatched, 0.6], [reference, referenceMatched, 0.75]] as const) {
    let left = 0, right = 0;
    const end = cues[cues.length - 1]!.start;
    for (let start = Math.floor(cues[0]!.start / 150) * 150; start <= end; start += 150) {
      while (left < cues.length && cues[left]!.start < start) left++;
      right = Math.max(right, left);
      while (right < cues.length && cues[right]!.start < start + 300) right++;
      let count = 0, total = 0;
      for (let i = left; i < right; i++) {
        if (cues === target && !observable[i]) continue;
        total++; count += matched[i]!;
      }
      if (total < 8) continue;
      windowsChecked++;
      if (count / total < minimum) consistent = false;
    }
    // A concentrated unmatched passage is more suspicious than scattered
    // translation differences. Ignore cues outside the other track's span.
    const other = cues === target ? reference : target;
    let run = 0, first = 0;
    for (let i = 0; i < cues.length; i++) {
      if (matched[i] || (cues === target && !observable[i]) || cues[i]!.start < other[0]!.start - 0.75 || cues[i]!.start > other[other.length - 1]!.end + 0.75) { run = 0; continue; }
      if (run++ === 0) first = cues[i]!.start;
      if (run >= 6 && cues[i]!.end - first >= 15) consistent = false;
    }
  }
  return { referenceCoverage, windowsChecked, consistent: consistent && windowsChecked >= 6 };
}

function group(cues: CueInterval[], start: number, count: number): CueInterval | null {
  if (start + count > cues.length) return null;
  let end = cues[start]!.end;
  for (let i = start + 1; i < start + count; i++) {
    // Joining separated dialogue would conceal a missing scene.
    if (cues[i]!.start - end > 1) return null;
    end = Math.max(end, cues[i]!.end);
  }
  return { start: cues[start]!.start, end };
}

/** Bounded ordered matching of 1:1, 1:2, 2:1, 1:3 and 3:1 cue groups; validates the affine correction only. */
export function matchCueGroups(target: CueInterval[], reference: CueInterval[], alignment: Alignment, embeddedReference = false): GroupMatch | null {
  if (target.length < 20 || reference.length < 20 || target.length > 5000 || reference.length > 5000) return null;
  const mapped = target.map(c => ({ start: c.start * alignment.rate + alignment.offset, end: c.end * alignment.rate + alignment.offset }));
  const centers: number[] = [];
  let cursor = 0;
  for (const cue of mapped) {
    while (cursor + 1 < reference.length && reference[cursor + 1]!.start <= cue.start) cursor++;
    centers.push(cursor);
  }
  // The terminal row follows the subtitle's end; reference cues after it are trailing skips.
  centers.push(Math.min(reference.length, (centers[centers.length - 1] ?? 0) + 1));
  const first = mapped[0]!.start, span = mapped[mapped.length - 1]!.start - first;
  const segmentOf = (i: number) => span > 0 ? Math.min(2, Math.floor((mapped[i]!.start - first) / span * 3)) : 0;
  const totals = [0, 0, 0];
  mapped.forEach((_, i) => totals[segmentOf(i)]!++);
  const rows = Array.from({ length: target.length + 1 }, () => new Map<number, State>());
  const initial: State = { cost: 0, matched: 0, groups: 0, matchCost: 0, j: 0, segments: [0, 0, 0] };
  rows[0]!.set(0, initial);
  function offer(i: number, j: number, state: State): void {
    if (i > target.length || j > reference.length || Math.abs(j - centers[i]!) > BAND) return;
    const old = rows[i]!.get(j);
    if (!old || state.cost < old.cost) rows[i]!.set(j, state);
  }
  // Allow leading reference-only cues, but do not allocate an unbounded grid.
  for (let j = 1; j <= Math.min(reference.length, centers[0]! + BAND); j++) {
    rows[0]!.set(j, { ...initial, cost: j * SKIP_COST, j });
  }
  let terminal: State | null = null;
  for (let i = 0; i <= target.length; i++) {
    const low = Math.max(0, centers[i]! - BAND), high = Math.min(reference.length, centers[i]! + BAND);
    for (let j = low; j <= high; j++) {
      const state = rows[i]!.get(j);
      if (!state) continue;
      if (i === target.length && (!terminal || state.cost + (reference.length - j) * SKIP_COST < terminal.cost + (reference.length - terminal.j) * SKIP_COST)) terminal = state;
      offer(i + 1, j, { ...state, cost: state.cost + SKIP_COST, j });
      offer(i, j + 1, { ...state, cost: state.cost + SKIP_COST, j: j + 1 });
      for (const [a, b] of SHAPES) {
        const left = group(mapped, i, a), right = group(reference, j, b);
        if (!left || !right) continue;
        const startError = Math.abs(left.start - right.start), endError = Math.abs(left.end - right.end);
        if (startError > 0.75 || endError > 0.75) continue;
        const cost = (startError + endError) / 1.5 + (a + b - 2) * 0.05;
        const segments = [...state.segments];
        for (let k = i; k < i + a; k++) segments[segmentOf(k)]!++;
        offer(i + a, j + b, { cost: state.cost + cost, matched: state.matched + a, groups: state.groups + 1,
          matchCost: state.matchCost + cost, j: j + b, segments,
          ...(embeddedReference ? { path: { i, j, a, b, previous: state.path } } : {}) });
      }
    }
    // Only the current row and the next three rows can receive transitions.
    rows[i]!.clear();
  }
  const onsetFallback = () => embeddedReference ? validateEmbeddedOnsets(mapped, reference, alignment) : undefined;
  if (!terminal) return { coverage: 0, averageCost: Infinity, consistent: false, ...onsetFallback() };
  // A few minutes of reference after the last subtitle are credits captions or
  // songs; a subtitle missing a large part of the video is a fragment.
  const referenceSpan = reference[reference.length - 1]!.start - reference[0]!.start;
  if (reference[reference.length - 1]!.start - mapped[mapped.length - 1]!.start > Math.max(180, referenceSpan * 0.08))
    return { coverage: terminal.matched / target.length, averageCost: Infinity, consistent: false, ...onsetFallback() };
  const coverage = terminal.matched / target.length;
  const averageCost = terminal.groups ? terminal.matchCost / terminal.groups : Infinity;
  let consistent = coverage >= 0.84 && terminal.groups >= 20 && averageCost <= 0.6;
  // High total coverage cannot excuse a poorly matched beginning, middle or end.
  for (let segment = 0; segment < 3 && span > 0; segment++) {
    if (totals[segment]! >= 8 && terminal.segments[segment]! / totals[segment]! < 0.6) consistent = false;
  }
  // Cross-language tracks may split dialogue differently: require strong onset and duration evidence; never overrides a rejection.
  if (!consistent && embeddedReference && coverage >= 0.75 && terminal.groups >= 50 && averageCost <= 0.6 &&
      alignment.agreement >= 0.8 && alignment.differentCut === false &&
      alignment.agreement - (alignment.runnerUp ?? 0) >= 0.2) {
    const distributed = distributedMatches(mapped, reference, terminal.path);
    const accepted = distributed.referenceCoverage >= 0.9 && distributed.consistent;
    return { coverage, averageCost, referenceCoverage: distributed.referenceCoverage, windowsChecked: distributed.windowsChecked,
      consistent: accepted, ...(!accepted ? onsetFallback() : undefined) };
  }
  return { coverage, averageCost, consistent, ...(!consistent ? onsetFallback() : undefined) };
}

