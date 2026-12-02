/** Timestamp rewriting: corrected = original * rate + offset (rate fixes framerate drift, offset a constant lag). */
import { isAmbiguous, type Alignment } from '../verify/cues.js';
import { formatAssClock, formatClock, isAssContent, parseStamp, parseTimingHeader } from './timestamps.js';

/** Below this, a shift is not worth rewriting a file for. */
export const MIN_SHIFT_SECONDS = 0.3;

/** Below this deviation from 1.0, treat the rate as clean. */
export const MIN_RATE_DEVIATION = 0.002;

export interface Shift {
  offset: number;
  rate: number;
}

export function isShiftWorthApplying({ offset, rate }: Shift): boolean {
  return Math.abs(offset) >= MIN_SHIFT_SECONDS || Math.abs(rate - 1) >= MIN_RATE_DEVIATION;
}

/** Largest offset treated as a fixable lag; beyond it the files are different cuts (one bad "fix" was 134 s). */
export const MAX_APPLY_OFFSET_SECONDS = 30;

/** Minimum agreement before a measured shift is trusted enough to apply. */
export const MIN_APPLY_AGREEMENT = 0.5;

/** Whether to apply a measured shift; stricter than `isShiftWorthApplying` ("do we believe it"). */
export function isShiftSafeToApply(
  shift: Shift,
  agreement: number | undefined,
  alignment?: Alignment,
): boolean {
  if (!Number.isFinite(shift.offset) || !Number.isFinite(shift.rate) || shift.rate <= 0 ||
    !Number.isFinite(agreement)) return false;
  if (!isShiftWorthApplying(shift) && (alignment?.maxMovement ?? 0) < MIN_SHIFT_SECONDS) return false;
  // Two competing offsets mean two cuts; any single shift breaks one of them.
  if (alignment && isAmbiguous(alignment)) return false;
  if (Math.abs(shift.offset) > MAX_APPLY_OFFSET_SECONDS) return false;
  if (agreement! < MIN_APPLY_AGREEMENT) return false;
  return true;
}

/** The start/end fields of an ASS `Dialogue:` line, with the text around them. */
const ASS_TIMES = /^([ \t]*Dialogue:[^,]*,)([^,]*),([^,]*)(,.*)?$/i;

/** Cues moved entirely before playback clamp to 0 --> 0 and cannot be displayed. Line endings and numbering are kept consistent. */
export function removeExpiredCues(content: string): string {
  const crlf = content.includes('\r\n');
  if (isAssContent(content)) {
    const lines = content.split('\n');
    const kept = lines.filter(line => { const m = ASS_TIMES.exec(line.replace(/\r$/, '')); return !m || !(parseStamp(m[2]!) === 0 && parseStamp(m[3]!) === 0); });
    return kept.length === lines.length ? content : kept.join('\n');
  }
  const normalised = crlf ? content.replace(/\r\n/g, '\n') : content;
  const blocks = normalised.split(/\n[ \t]*\n/);
  const expired = (block: string) => { for (const line of block.split('\n')) { if (!line.includes('-->')) continue; const timing = parseTimingHeader(line); return !!timing && timing.start <= 0 && timing.end <= 0; } return false; };
  const kept = blocks.filter(block => !expired(block));
  if (kept.length === blocks.length) return content;
  let result = kept.join('\n\n');
  if (!/^\uFEFF?\s*WEBVTT/.test(normalised)) {
    // Players can misbehave on gaps in SRT numbering: renumber the remaining cues.
    let n = 0;
    result = kept.map(block => {
      const lines = block.split('\n'), timing = lines.findIndex(line => line.includes('-->'));
      if (timing < 0 || !parseTimingHeader(lines[timing]!)) return block;
      n++;
      const index = lines.findIndex(line => line.trim() !== '');
      if (index >= 0 && index < timing && /^\s*\d+\s*$/.test(lines[index]!)) lines[index] = lines[index]!.replace(/\d+/, String(n));
      return lines.join('\n');
    }).join('\n\n');
  }
  return crlf ? result.replace(/\n/g, '\r\n') : result;
}

/** Shift every timestamp in SRT, VTT or ASS; text, styling and headers pass through unchanged. */
export function applyShift(content: string, { offset, rate }: Shift): string {
  const map = (seconds: number) => seconds * rate + offset;

  // ASS/SSA and SRT/VTT are handled separately: ASS centiseconds (0:00:25.37)
  // must keep their own format. Only the Start and End fields are rewritten.
  if (isAssContent(content)) {
    return content.split('\n').map(line => {
      const m = ASS_TIMES.exec(line);if (!m) return line;
      const start = parseStamp(m[2]!), end = parseStamp(m[3]!);
      if (start === undefined || end === undefined) return line;
      return m[1]! + formatAssClock(map(start)) + ',' + formatAssClock(map(end)) + (m[4] ?? '');
    }).join('\n');
  }

  // Only timing headers are rewritten; dialogue can itself mention clock times.
  return content.split('\n').map(line => {
    if (!line.includes('-->')) return line;
    const timing = parseTimingHeader(line);if (!timing) return line;
    return timing.before + formatClock(map(timing.start), timing.startClock.sep) + timing.arrow + formatClock(map(timing.end), timing.endClock.sep) + timing.after;
  }).join('\n');
}
