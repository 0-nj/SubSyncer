import {mockNetwork} from './mock-network.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { align, isAmbiguous, RATE_CANDIDATES } from '../src/verify/cues.js';
import { matchCueGroups, parseCueIntervals, type CueInterval } from '../src/verify/groups.js';
import { withAlignment } from '../src/verify/fetch.js';
import { applyShift, isShiftSafeToApply } from '../src/shift/rewrite.js';
import { buildShiftPath, parseShiftPath } from '../src/shift/route.js';
import { runPipeline } from '../src/pipeline.js';
import { loadConfig } from '../src/config.js';

function timeline(count = 360, seed = 47): number[] {
  let t = 15, value = seed >>> 0;
  return Array.from({ length: count }, () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    t += 3 + value / 2 ** 32 * 6;
    return t;
  });
}
function stamp(t: number): string {
  const ms = Math.max(0, Math.round(t * 1000));
  return [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
    .map(n => String(n).padStart(2, '0')).join(':') + ',' + String(ms % 1000).padStart(3, '0');
}
function srt(cues: CueInterval[], word = 'Dialogue'): string {
  return cues.map((c, i) => `${i + 1}\n${stamp(c.start)} --> ${stamp(c.end)}\n${word} ${i + 1}\n`).join('\n');
}
function intervals(times: number[]): CueInterval[] { return times.map(start => ({ start, end: start + 2 })); }
afterEach(() => vi.unstubAllGlobals());

describe('refined affine alignment', () => {
  it.each(RATE_CANDIDATES)('recovers ratio %s with a non-bin offset', rate => {
    const ref = timeline();
    const cand = ref.map(t => (t - 2.137) / rate);
    const a = align(cand, ref);
    expect(a.offset).toBeCloseTo(2.137, 3);
    expect(a.rate).toBeCloseTo(rate, 6);
    expect(a.agreement).toBeGreaterThan(0.99);
    expect(isShiftSafeToApply(a, a.agreement, a)).toBe(true);
  });

  it('fits a small nonstandard drift over a two-hour timeline', () => {
    const ref = timeline(1200), rate = 1.0008;
    const a = align(ref.map(t => t / rate), ref);
    expect(a.rate).toBeCloseTo(rate, 6);
    expect(Math.abs(a.offset)).toBeLessThan(0.01);
    expect(a.agreement).toBeGreaterThan(0.99);
    expect(a.maxMovement).toBeGreaterThan(5);
    // Small per-second drift is visible over the whole film.
    expect(isShiftSafeToApply(a, a.agreement, a)).toBe(true);
  });

  it('keeps explicitly fixed-rate consensus searches fixed', () => {
    const ref = timeline(), cand = ref.map(t => (t - 0.2) / 1.0003);
    expect(align(cand, ref, { rates: [1] }).rate).toBe(1);
  });

  it('does not count several close cues as several matches to one reference', () => {
    const ref = timeline();
    const cand = ref.flatMap(t => [t - 2.15, t - 1.85]);
    const a = align(cand, ref, { rates: [1] });
    expect(a.agreement).toBeLessThanOrEqual(1);
    expect(isAmbiguous(a)).toBe(false);
  });

  it('does not apply corrections for unrelated dialogue', () => {
    const a = align(timeline(360, 17), timeline(360, 999));
    expect(isShiftSafeToApply(a, a.agreement, a)).toBe(false);
  });

  it.each([3, 11, 29, 61, 97, 131, 197, 307, 419, 503])('keeps noisy, incomplete valid timelines safe (seed %s)', seed => {
    const ref = timeline(600, seed), rate = RATE_CANDIDATES[seed % RATE_CANDIDATES.length]! + 0.0001;
    const cand = ref.filter((_, i) => i % 13 !== 0).map((t, i) => (t - 1.723) / rate + (i % 7 - 3) * 0.01);
    const a = align(cand, ref);
    expect(a.differentCut).toBe(false);
    expect(a.rate).toBeCloseTo(rate, 4);
    expect(a.offset).toBeCloseTo(1.723, 1);
    expect(isShiftSafeToApply(a, a.agreement, a)).toBe(true);
  });

  it('preserves fitted rate precision through the playback URL', () => {
    const ref = timeline(1200), rate = 25 / 23.976 + 0.0001;
    const candidate = intervals(ref.map(t => (t - 2.137) / rate));
    const a = align(candidate.map(c => c.start), ref);
    expect(a.rate).toBeCloseTo(rate, 6);
    const path = buildShiftPath({ ...a, url: 'https://cdn.example/movie.srt' });
    const parsed = parseShiftPath(path)!;
    expect(Math.abs(parsed.rate - rate) * ref[ref.length - 1]!).toBeLessThan(0.005);
    const fixed = parseCueIntervals(applyShift(srt(candidate), parsed));
    expect(Math.abs(fixed[fixed.length - 1]!.start - ref[ref.length - 1]!)).toBeLessThan(0.01);
    expect(parseShiftPath(buildShiftPath({ offset: -2.5, rate: 1.043, url: 'https://cdn.example/a.srt' }))?.rate).toBe(1.043);
    // Paths are server-issued: unsigned or tampered paths are refused.
    expect(parseShiftPath('/shift/n2_500/p1_043/0/aHR0cHM6Ly9jZG4uZXhhbXBsZS9hLnNydA.srt')).toBeNull();
    expect(parseShiftPath(buildShiftPath({ offset: -2.5, rate: 1.043, url: 'https://cdn.example/a.srt' }).replace('n2_500', 'n9_500'))).toBeNull();
  });
});

describe('three-part cut consistency', () => {
  it.each([0.15, 0.3, 0.7, 0.8, 0.85])('refuses a differing cut after %s of the film', cut => {
    const ref = timeline(), boundary = ref[0]! + (ref[ref.length - 1]! - ref[0]!) * cut;
    const a = align(ref.map(t => t + (t < boundary ? 2 : 7)), ref);
    expect(a.differentCut).toBe(true);
    expect(isShiftSafeToApply(a, a.agreement, a)).toBe(false);
  });

  it('does not mistake missing reference dialogue for another offset', () => {
    const ref = timeline(), span = ref[ref.length - 1]! - ref[0]!;
    const sparse = ref.filter(t => t < ref[0]! + span / 3 || t > ref[0]! + span * 2 / 3);
    const a = align(ref.map(t => t - 2.137), sparse);
    expect(a.differentCut).toBe(false);
  });

  it('passes a uniform shift with missing target cues and timestamp noise', () => {
    const ref = timeline();
    const cand = ref.filter((_, i) => i % 11 !== 0).map((t, i) => t - 2.137 + (i % 5 - 2) * 0.015);
    const a = align(cand, ref);
    expect(a.differentCut).toBe(false);
    expect(isShiftSafeToApply(a, a.agreement, a)).toBe(true);
  });

  it('propagates a cut rejection into verification and the rewrite gate', () => {
    const ref = timeline(), candidate = ref.map((t, i) => t + (i < 290 ? 2 : 7));
    const v = withAlignment({ ok: true, status: 200 }, candidate, ref);
    expect(v.differentCut).toBe(true);
    expect(isShiftSafeToApply({ offset: v.offset!, rate: v.rate! }, v.agreement, {
      offset: v.offset!, rate: v.rate!, agreement: v.agreement!, runnerUp: v.runnerUp, differentCut: v.differentCut,
    })).toBe(false);
  });
});

describe('cue interval/group validation', () => {
  const ref = intervals(timeline(90));
  it('reads short VTT times and ASS durations, ignoring comments and invalid spans', () => {
    expect(parseCueIntervals('WEBVTT\n\n00:10.500 --> 00:12.000\nHello')).toEqual([{ start: 10.5, end: 12 }]);
    expect(parseCueIntervals('Comment: 0,0:00:10.00,0:00:12.00,Default,,0,0,0,,ignore\nDialogue: 0,0:00:25.37,0:00:27.46,Default,,0,0,0,,hello'))
      .toEqual([{ start: 25.37, end: 27.46 }]);
    expect(parseCueIntervals('00:00:12,000 --> 00:00:10,000\nInvalid')).toEqual([]);
  });

  it.each([1, 2, 3])('validates a line split into %s consecutive cues', count => {
    const split = ref.flatMap(c => Array.from({ length: count }, (_, i) => ({
      start: c.start + (c.end - c.start) * i / count - 2.137,
      end: c.start + (c.end - c.start) * (i + 1) / count - 2.137,
    })));
    const groups = matchCueGroups(split, ref, { offset: 2.137, rate: 1, agreement: 1 })!;
    expect(groups.consistent).toBe(true);
    expect(groups.coverage).toBe(1);
    expect(matchCueGroups(ref, split, { offset: -2.137, rate: 1, agreement: 1 })?.consistent).toBe(true);
  });

  it('validates a subtitle that ends before the reference (credits captions after the last line)', () => {
    const sub = ref.slice(0, 85).map(c => ({ start: c.start - 1.5, end: c.end - 1.5 }));
    const groups = matchCueGroups(sub, ref, { offset: 1.5, rate: 1, agreement: 1 })!;
    expect(groups.consistent).toBe(true);expect(groups.coverage).toBe(1);
    // Stopping halfway through is a fragment, not credits.
    const half = ref.slice(0, 40).map(c => ({ start: c.start - 1.5, end: c.end - 1.5 }));
    expect(matchCueGroups(half, ref, { offset: 1.5, rate: 1, agreement: 1 })?.consistent).toBe(false);
  });

  it('rejects matching starts with incompatible durations', () => {
    const long = ref.map(c => ({ start: c.start - 2, end: c.end + 2 }));
    expect(matchCueGroups(long, ref, { offset: 2, rate: 1, agreement: 1 })?.consistent).toBe(false);
  });

  it('rejects a poorly matched section even when total coverage is high', () => {
    const changed = ref.map((c, i) => ({ start: c.start - 2, end: c.end - 2 + (i < 16 ? 3 : 0) }));
    const groups = matchCueGroups(changed, ref, { offset: 2, rate: 1, agreement: 1 })!;
    expect(groups.coverage).toBeGreaterThan(0.8);
    expect(groups.consistent).toBe(false);
  });

  it('leaves too-short and oversized inputs to the existing onset checks', () => {
    expect(matchCueGroups(ref.slice(0, 10), ref, { offset: 0, rate: 1, agreement: 1 })).toBeNull();
    expect(matchCueGroups(intervals(timeline(5001)), ref, { offset: 0, rate: 1, agreement: 1 })).toBeNull();
  });

  it('propagates duration rejection to the shift safety gate', () => {
    const changed = ref.map(c => ({ start: c.start - 2, end: c.end + 2 }));
    const v = withAlignment({ ok: true, status: 200 }, changed.map(c => c.start), ref.map(c => c.start), undefined, false, changed, ref);
    expect(v.groupConsistent).toBe(false);
    expect(isShiftSafeToApply({ offset: v.offset!, rate: v.rate! }, v.agreement, {
      offset: v.offset!, rate: v.rate!, agreement: v.agreement!, groupConsistent: v.groupConsistent,
    })).toBe(false);
  });

  it('keeps periodic timelines ambiguous even when interval groups fit', () => {
    const periodic = Array.from({ length: 200 }, (_, i) => ({ start: 20 + i * 7, end: 22 + i * 7 }));
    const target = periodic.map(c => ({ start: c.start - 2, end: c.end - 2 }));
    const v = withAlignment({ ok: true, status: 200 }, target.map(c => c.start), periodic.map(c => c.start), undefined, false, target, periodic);
    expect(isShiftSafeToApply({ offset: v.offset!, rate: v.rate! }, v.agreement, {
      offset: v.offset!, rate: v.rate!, agreement: v.agreement!, runnerUp: v.runnerUp, differentCut: v.differentCut,
      groupConsistent: v.groupConsistent,
    })).toBe(false);
  });
});

describe('addon playback integration', () => {
  const ref = intervals(timeline()), hash = 'matchinghash';
  const config = () => ({ ...loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example', LANG_PREF: 'en' }),
    autoShift: true, fixUppercase: false, fixOcr: false, fixOverlaps: false, removeHearingImpaired: false });
  const rows = [{ id: 'reference', lang: 'en', url: 'https://cdn.example/reference.srt', moviehash: true, origin: 'first-party' as const },
    { id: 'target', lang: 'en', url: 'https://cdn.example/target.srt' }];

  it('serves a refined correction while keeping the hash reference unchanged', async () => {
    const rate = 1.0008;
    const target = ref.map(c => ({ start: (c.start - 2.137) / rate, end: (c.end - 2.137) / rate }));
    mockNetwork( async (url: string) => new Response(srt(url.includes('reference') ? ref : target)));
    const result = await runPipeline(rows, { videoHash: hash }, config());
    expect(result.subtitles.find(s => s.url.includes('/reference.srt'))!.url).not.toContain('/shift/');
    const url = result.subtitles.find(s => !s.url.includes('/reference.srt'))!.url;
    const shift = parseShiftPath(new URL(url).pathname)!;
    expect(shift.offset).toBeCloseTo(2.137, 2);
    expect(shift.rate).toBeCloseTo(rate, 5);
  });

  it('keeps a minority-cut subtitle unshifted despite a strong majority match', async () => {
    const target = ref.map((c, i) => ({ start: c.start + (i < 290 ? 2 : 7), end: c.end + (i < 290 ? 2 : 7) }));
    mockNetwork( async (url: string) => new Response(srt(url.includes('reference') ? ref : target)));
    const result = await runPipeline(rows, { videoHash: hash }, config());
    expect(result.subtitles.find(s => !s.url.includes('/reference.srt'))!.url).not.toContain('/shift/');
  });

  it('reports visible small drift when automatic rewriting is disabled', async () => {
    const target = ref.map(c => ({ start: c.start / 1.0008, end: c.end / 1.0008 }));
    mockNetwork( async (url: string) => new Response(srt(url.includes('reference') ? ref : target)));
    const result = await runPipeline(rows, { videoHash: hash }, { ...config(), autoShift: false });
    const sub = result.subtitles.find(s => !s.url.includes('/reference.srt'))!;
    expect(sub.url).not.toContain('/shift/');
    expect(sub.label).toContain('drifts');
    expect(sub.label).not.toContain('in sync');
  });

  it('does not enable rewriting from consensus without a video anchor', async () => {
    const target = ref.map(c => ({ start: c.start + 2, end: c.end + 2 }));
    mockNetwork( async (url: string) => new Response(srt(url.includes('reference') ? ref : target)));
    const result = await runPipeline(rows, {}, config());
    expect(result.subtitles.every(s => !s.url.includes('/shift/'))).toBe(true);
  });

  it('validates split cues before serving a uniform correction', async () => {
    const target = ref.flatMap(c => [{ start: c.start - 2.137, end: c.start + 1 - 2.137 },
      { start: c.start + 1 - 2.137, end: c.end - 2.137 }]);
    mockNetwork( async (url: string) => new Response(srt(url.includes('reference') ? ref : target)));
    const result = await runPipeline(rows, { videoHash: hash }, config());
    expect(parseShiftPath(new URL(result.subtitles.find(s => !s.url.includes('/reference.srt'))!.url).pathname)?.offset).toBeCloseTo(2.137, 2);
  });

  it('leaves incompatible cue durations unshifted and does not confirm their timing', async () => {
    const target = ref.map(c => ({ start: c.start - 0.5, end: c.end + 4 }));
    mockNetwork( async (url: string) => new Response(srt(url.includes('reference') ? ref : target)));
    const result = await runPipeline(rows, { videoHash: hash }, config());
    const sub = result.subtitles.find(s => !s.url.includes('/reference.srt'))!;
    expect(sub.url).not.toContain('/shift/');
    expect(sub.label).not.toContain('in sync');
    expect(sub.label).not.toContain('timing confirmed');
  });
});

