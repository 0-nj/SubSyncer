import { describe, expect, it } from 'vitest';
import { matchCueGroups, type CueInterval } from '../src/verify/groups.js';
import { withAlignment } from '../src/verify/fetch.js';
import { timingReady } from '../src/label/timing.js';

// The embedded language omits entire passages that the target language includes.
// Keep irregular timings so another offset cannot fit a periodic test pattern.
function fixture() {
  let time = 30, seed = 47;
  const all = Array.from({ length: 600 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    time += 4 + seed / 2 ** 32 * 5;
    return { start: time, end: time + 2 };
  });
  const reference = all.filter((_, i) => i % 60 < 48);
  const target = all.map(c => ({ start: c.start + 2.137, end: c.end + 2.237 }));
  return { reference, target };
}
const alignment = { offset: -2.137, rate: 1, agreement: 0.94, runnerUp: 0.3, differentCut: false };
const check = (target: CueInterval[], reference: CueInterval[]) => matchCueGroups(target, reference, alignment, true)!;

describe('distributed embedded timing validation', () => {
  it('accepts dialogue omitted by the embedded language with duration matches throughout the film', () => {
    const { target, reference } = fixture();
    expect(matchCueGroups(target, reference, alignment)?.consistent).toBe(false);
    const result = check(target, reference);
    expect(result.coverage).toBeCloseTo(0.8);
    expect(result.referenceCoverage).toBe(1);
    expect(result.windowsChecked).toBeGreaterThan(20);
    expect(result.consistent).toBe(true);
    const verification = { ...withAlignment({ ok: true, status: 200 }, target.map(c => c.start), reference.map(c => c.start),
      { matchTolerance: 0.5 }, true, target, reference), timingAnchored:true,timingSource:'embedded' as const };
    expect(timingReady(verification, true)).toBe(true);
    expect(verification.offset).toBeCloseTo(-2.137, 2);
  });

  it('accepts an 83.52% onset match only when distributed cue evidence also passes', () => {
    const { target, reference } = fixture();
    const lowerButClear = { ...alignment, agreement: 0.8352, runnerUp: 0.442 };
    const checked = matchCueGroups(target, reference, lowerButClear, true)!;
    expect(checked.coverage).toBeCloseTo(0.8);
    expect(checked.consistent).toBe(true);
    expect(checked.referenceCoverage).toBe(1);
    expect(checked.windowsChecked).toBeGreaterThan(20);

    const localOffset = target.map((cue, i) => i >= 304 && i < 328
      ? { start: cue.start + 3, end: cue.end + 3 }
      : cue);
    expect(matchCueGroups(localOffset, reference, lowerButClear, true)?.consistent).toBe(false);
  });

  it.each(['beginning', 'middle', 'end'])('rejects a concentrated duration mismatch at the %s', section => {
    const { target, reference } = fixture();
    const start = section === 'beginning' ? 4 : section === 'middle' ? 304 : 556;
    const changed = target.map((c, i) => i >= start && i < start + 12 ? { ...c, end: c.end + 4 } : c);
    const result = check(changed, reference);
    expect(result.coverage).toBeGreaterThan(0.75);
    expect(result.referenceCoverage).toBeGreaterThan(0.9);
    expect(result.consistent).toBe(false);
  });

  it('rejects a local scene offset even with a high whole-film score', () => {
    const { target, reference } = fixture();
    const changed = target.map((c, i) => i >= 304 && i < 328 ? { start: c.start + 3, end: c.end + 3 } : c);
    expect(check(changed, reference).consistent).toBe(false);
  });

  it('counts missing target dialogue against the reference even though silent reference gaps are allowed', () => {
    const { target, reference } = fixture();
    const changed = target.filter((_, i) => i < 304 || i >= 328);
    expect(check(changed, reference).consistent).toBe(false);
  });

  it('rejects gradual uncorrected drift toward the end', () => {
    const { target, reference } = fixture();
    const changed = target.map((c, i) => ({ start: c.start + i * 0.004, end: c.end + i * 0.004 }));
    expect(check(changed, reference).consistent).toBe(false);
  });

  it('accepts systematic longer lines using embedded onsets while keeping ambiguity safeguards', () => {
    const { target, reference } = fixture();
    const longer = target.map(c => ({ ...c, end: c.end + 4 }));
    expect(matchCueGroups(longer, reference, alignment)?.consistent).toBe(false);
    expect(check(longer, reference)).toMatchObject({ consistent: true, onsetValidated: true });
    for (const extra of [{ differentCut: true }, { runnerUp: 0.85 }, { agreement: 0.7 }]) {
      expect(matchCueGroups(longer, reference, { ...alignment, ...extra }, true)?.consistent).toBe(false);
    }
  });

  it.each(['local offset', 'short local offset', 'missing passage', 'drift', 'fragment', 'short reference'])('rejects %s with systematically longer lines', kind => {
    const { target, reference } = fixture();
    let longer = target.map(c => ({ ...c, end: c.end + 4 }));
    if (kind === 'local offset') longer = longer.map((c, i) => i >= 304 && i < 328 ? { start: c.start + 3, end: c.end + 3 } : c);
    if (kind === 'short local offset') longer = longer.map((c, i) => i >= 304 && i < 310 ? { start: c.start + 3, end: c.end + 3 } : c);
    if (kind === 'missing passage') longer = longer.filter((_, i) => i < 304 || i >= 328);
    if (kind === 'drift') longer = longer.map((c, i) => ({ start: c.start + i * 0.004, end: c.end + i * 0.004 }));
    if (kind === 'fragment') longer = longer.slice(0, 200);
    expect(check(longer, kind === 'short reference' ? reference.slice(0, 200) : reference).consistent).toBe(false);
  });

  it('requires reference coverage across the film rather than a matching fragment', () => {
    const { target, reference } = fixture();
    expect(check(target.slice(0, 200), reference).consistent).toBe(false);
    expect(check(target, reference.slice(0, 200)).consistent).toBe(false);
  });
});
