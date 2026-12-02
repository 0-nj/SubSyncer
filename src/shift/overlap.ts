/**
 * Overlapping-cue repair. Usually caused by ASS-to-SRT conversion dropping `\pos`, so two cues share
 * one line. Split the timeline at every boundary and stack the texts; nothing is discarded.
 */

import {cueBlocks,formatClock,isAssContent} from './timestamps.js';

/** Files with more cues than any real subtitle are passed through untouched. */
export const MAX_OVERLAP_CUES = 10_000;

export interface Cue {
  start: number;
  end: number;
  text: string;
}

/** More cues than this on screen at one moment is not a subtitle collision but a stack: each span would repeat the
 *  text of every cue on screen (quadratic output), so the file is left as it is. */
export const MAX_ON_SCREEN = 8;

/** The merged text may grow to this many times the input text (plus a little), never past MAX_MERGED_CHARS. A real
 *  overlap pair A/B becomes A, A+B, B: about twice its text. */
const MERGED_GROWTH = 3;
const MAX_MERGED_CHARS = 2_000_000;

/** Ignore overlaps shorter than this; they are rounding, not collisions. */
const MIN_OVERLAP_SECONDS = 0.05;

/** Dialogue (sentence case) rather than on-screen text (capitals), which must not get speaker dashes. */
function looksLikeDialogue(line: string): boolean {
  const bare = line.replace(/<[^<>]+>/g, '').trim();
  if (!bare) return false;
  if (/^[-–—♪♫]/.test(bare)) return false; // already marked, or a lyric
  return /[a-z]/.test(bare);
}

/** The file's own two-speaker dash style; corpora split evenly but each file is consistent, so match it. */
export type DashStyle = '- ' | '-';

export function detectDashStyle(content: string): DashStyle {
  const withSpace = (content.match(/^-\s+\S/gm) || []).length;
  const withoutSpace = (content.match(/^-\S/gm) || []).length;
  if (withSpace === 0 && withoutSpace === 0) return '-'; // Netflix English default
  return withSpace > withoutSpace ? '- ' : '-';
}

/** Prefix simultaneous speakers with dashes, only when every line looks like dialogue. */
function markSpeakers(lines: string[], dash: DashStyle): string[] {
  if (lines.length < 2) return lines;
  if (!lines.every(looksLikeDialogue)) return lines;
  return lines.map((l) => `${dash}${l.trim()}`);
}

export function countOverlaps(cues: Cue[]): number {
  const sorted = [...cues].sort((a, b) => a.start - b.start);
  let n = 0;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.start < sorted[i - 1]!.end - MIN_OVERLAP_SECONDS) n += 1;
  }
  return n;
}

/** Rewrite cues so none overlap: shared spans become one cue (texts in start order); equal neighbours merge.
 *  Cues come back sorted but unmerged when the merge would stack (see MAX_ON_SCREEN) or grow too large. */
export function mergeOverlaps(cues: Cue[], dash: DashStyle = '-'): Cue[] {
  if (cues.length < 2) return cues;
  const sorted = [...cues].sort((a, b) => a.start - b.start || a.end - b.end);
  return mergeSorted(sorted, dash) ?? sorted;
}

/** null when the merge gives up (too many cues on screen at once, or the output passes its budget). */
function mergeSorted(sorted: Cue[], dash: DashStyle): Cue[] | null {
  if (countOverlaps(sorted) === 0) return sorted;
  let inputChars = 0;
  for (const c of sorted) inputChars += c.text.length;
  const budget = Math.min(MAX_MERGED_CHARS, MERGED_GROWTH * inputChars + 65_536);
  let outputChars = 0;

  const boundaries = new Set<number>();
  for (const c of sorted) {
    boundaries.add(c.start);
    boundaries.add(c.end);
  }
  const points = [...boundaries].sort((a, b) => a - b);

  // Sweep the boundaries once: a cue joins when the sweep reaches its start and
  // leaves at its end, so each span only looks at the cues on screen in it.
  const spans: Cue[] = [];
  let next = 0;
  let active: Cue[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const from = points[i]!;
    const to = points[i + 1]!;
    if (to - from <= 0) continue;

    while (next < sorted.length && sorted[next]!.start <= from) active.push(sorted[next++]!);
    // Boundaries include every end, so a cue still on screen at `from` lasts until `to`.
    if (active.some((c) => c.end <= from)) active = active.filter((c) => c.end > from);
    if (active.length === 0) continue;
    if (active.length > MAX_ON_SCREEN) return null;

    // De-duplicate identical lines so a repeated cue does not print twice.
    const seen = new Set<string>();
    const lines: string[] = [];
    for (const c of active) {
      const t = c.text.trim();
      if (!t || seen.has(t)) continue;
      seen.add(t);
      lines.push(t);
    }
    if (lines.length === 0) continue;

    const text = markSpeakers(lines, dash).join('\n');
    outputChars += text.length;
    if (outputChars > budget) return null;
    spans.push({ start: from, end: to, text });
  }

  // Re-join neighbouring spans that ended up with the same text.
  const out: Cue[] = [];
  for (const span of spans) {
    const last = out[out.length - 1];
    if (last && last.text === span.text && Math.abs(last.end - span.start) < 0.001) {
      last.end = span.end;
      continue;
    }
    out.push({ ...span });
  }
  return out;
}

/** Parse SRT/VTT into cues. Returns null for ASS, which is left alone. */
export function parseCues(content: string): Cue[] | null {
  if (isAssContent(content)) return null;
  const out: Cue[] = [];
  for (const block of cueBlocks(content)) {
    if (!block.header) continue;
    const text = block.lines.slice(block.timing + 1).join('\n').trim();
    if (text) out.push({ start: block.header.start, end: block.header.end, text });
  }
  return out;
}

const fmt = (seconds: number, vtt: boolean) => formatClock(seconds, vtt ? '.' : ',');

export function renderCues(cues: Cue[], vtt: boolean): string {
  const head = vtt ? 'WEBVTT\n\n' : '';
  return (
    head +
    cues
      .map((c, i) => `${vtt ? '' : `${i + 1}\n`}${fmt(c.start, vtt)} --> ${fmt(c.end, vtt)}\n${c.text}`)
      .join('\n\n') +
    '\n'
  );
}

/** Repair overlapping cues in SRT/VTT; ASS overlaps are deliberate typesetting, so it is untouched. */
export function fixOverlaps(content: string): { content: string; merged: number } {
  const cues = parseCues(content);
  if (cues === null || cues.length < 2 || cues.length > MAX_OVERLAP_CUES) return { content, merged: 0 };
  const before = countOverlaps(cues);
  if (before === 0) return { content, merged: 0 };
  const vtt = /^\s*WEBVTT/.test(content);
  const dash = detectDashStyle(content);
  const merged = mergeSorted([...cues].sort((a, b) => a.start - b.start || a.end - b.end), dash);
  if (merged === null) return { content, merged: 0 };
  return { content: renderCues(merged, vtt), merged: before };
}
