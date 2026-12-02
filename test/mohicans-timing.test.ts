import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { withAlignment } from '../src/verify/fetch.js';
import { timingReady } from '../src/label/timing.js';
import { type CueInterval, matchCueGroups } from '../src/verify/groups.js';

// Timings only, with no dialogue, account identifiers or download URLs.
const fixture: Record<string, CueInterval[]> = JSON.parse(readFileSync(new URL('./fixtures/mohicans-timing.json', import.meta.url), 'utf8'));
const reference = fixture.reference!;
function verify(cues: CueInterval[]) {
  return { ...withAlignment({ ok: true, status: 200 }, cues.map(c => c.start), reference.map(c => c.start),
    { matchTolerance: 0.5 }, true, cues, reference), timingAnchored:true,timingSource:'embedded' as const };
}

describe('Mohicans Arabic line-boundary regression', () => {
  it('accepts the whole-film rate correction rejected by duration-only validation', () => {
    const v = verify(fixture.promising!);
    expect(v.agreement).toBeGreaterThan(0.8);
    expect(v.groupCoverage).toBeLessThan(0.84);
    expect(v.rate).toBeCloseTo(25 / 23.976, 5);
    expect(v.offset).toBeCloseTo(0.5, 1);
    expect(timingReady(v, true)).toBe(true);
    expect(matchCueGroups(fixture.promising!, reference, {
      offset: v.offset!, rate: v.rate!, agreement: v.agreement!, runnerUp: v.runnerUp, differentCut: v.differentCut,
    }, true)?.onsetValidated).toBe(true);
  });

  it('recognizes the already corrected comparison subtitle', () => {
    const v = verify(fixture.otherAddon!);
    expect(v.rate).toBe(1);
    expect(Math.abs(v.offset!)).toBeLessThan(0.3);
    expect(timingReady(v, true)).toBe(true);
  });

  it.each(['fragment', 'differentTiming'])('continues to reject %s', key => {
    expect(timingReady(verify(fixture[key]!), true)).toBe(false);
  });
});
