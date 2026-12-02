import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { align, isAmbiguous } from '../src/verify/cues.js';
import { withAlignment } from '../src/verify/fetch.js';
import { isShiftSafeToApply } from '../src/shift/rewrite.js';

// Timings only: no subtitle dialogue, account details, or video URLs.
const fixture = JSON.parse(readFileSync(new URL('./fixtures/dark-winds-onsets.json', import.meta.url), 'utf8'));

describe('embedded SDH timing ambiguity', () => {
  it('accepts a stable five-second lag despite incidental competing onset matches', () => {
    const a = align(fixture.candidate, fixture.reference, { matchTolerance: 0.5 });
    expect(a.offset).toBeCloseTo(-5.665, 2);
    expect(a.rate).toBe(1);
    expect(a.agreement).toBeGreaterThan(0.7);
    expect(a.runnerUp! / a.agreement).toBeGreaterThan(0.5);
    expect(a.differentCut).toBe(false);
    expect(isAmbiguous(a)).toBe(false);
    expect(isShiftSafeToApply(a, a.agreement, a)).toBe(true);
    const v = withAlignment({ ok: true, status: 200 }, fixture.candidate, fixture.reference, { matchTolerance: 0.5 });
    expect(isShiftSafeToApply({ offset: v.offset!, rate: v.rate! }, v.agreement, { ...v, offset: v.offset!, rate: v.rate!, agreement: v.agreement! })).toBe(true);
  });

  it('still rejects this subtitle when the delay changes halfway through', () => {
    const middle = (fixture.candidate[0] + fixture.candidate.at(-1)) / 2;
    const candidate = fixture.candidate.map((t: number) => t < middle ? t : t + 12);
    const a = align(candidate, fixture.reference, { matchTolerance: 0.5 });
    expect(isAmbiguous(a)).toBe(true);
    expect(isShiftSafeToApply(a, a.agreement, a)).toBe(false);
  });

  it('still rejects competing periodic offsets without embedded intervals', () => {
    const reference = Array.from({ length: 320 }, (_, i) => 10 + i * 3);
    const a = align(reference.map(t => t + 5), reference, { matchTolerance: 0.5 });
    expect(isAmbiguous(a)).toBe(true);
    expect(isShiftSafeToApply(a, a.agreement, a)).toBe(false);
  });
});
