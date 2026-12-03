import { describe, expect, it } from 'vitest';
import { formatArabic } from '../src/shift/arabic.js';
import { fixOverlaps } from '../src/shift/overlap.js';
import { inspectContent } from '../src/verify/fetch.js';
import { align, plausibleRates, RATE_CANDIDATES } from '../src/verify/cues.js';

const stamp = (s: number) => { const ms = Math.round(s * 1000); return `${String(Math.floor(ms / 3600000)).padStart(2, '0')}:${String(Math.floor(ms / 60000) % 60).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`; };
const overlapping = (n: number) => Array.from({ length: n }, (_, i) => `${i + 1}\n${stamp(i * 0.5)} --> ${stamp(i * 0.5 + 3)}\nسطر ${i}`).join('\n\n');

describe('untrusted subtitle input stays linear', () => {
  it('formats a 2 MB Arabic punctuation line without backtracking', () => {
    const line = 'ب' + '. '.repeat(1_000_000) + 'ب';
    const started = performance.now();
    formatArabic('1\n00:00:01,000 --> 00:00:02,000\n' + line + '\n', { punctuation: true, diacritics: true, numerals: true });
    expect(performance.now() - started).toBeLessThan(1000);
  });

  // A quadratic pass over 40,000 overlapping cues takes tens of seconds; linear work takes about 0.3 s locally and
  // 1.2-1.4 s on shared CI runners, so the limit is 3 s rather than 1 s.
  it('inspects and repairs a 40,000-cue file with overlapping cues within three seconds each', () => {
    const body = overlapping(40_000);
    let started = performance.now();
    inspectContent(Buffer.from(body));
    expect(performance.now() - started).toBeLessThan(3000);
    started = performance.now();
    expect(fixOverlaps(body).merged).toBe(0); // above the cue cap: left as it is
    expect(performance.now() - started).toBeLessThan(3000);
    expect(fixOverlaps(overlapping(2_000)).merged).toBeGreaterThan(0);
  });

  it('refuses to align timelines beyond the onset cap instead of running for seconds', () => {
    const big = Array.from({ length: 50_000 }, (_, i) => i * 0.7 + Math.sin(i) * 0.1);
    const started = performance.now();
    align(big, big);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('frame-rate aware alignment', () => {
  it('tries only ratios that a stated container frame rate makes plausible', () => {
    expect(plausibleRates(undefined)).toBe(RATE_CANDIDATES);
    const pal = plausibleRates(25);
    expect(pal).toContain(1);
    expect(pal.length).toBeLessThan(RATE_CANDIDATES.length);
    expect(pal.some(r => Math.abs(r - 23.976 / 25) < 1e-3)).toBe(true);
    expect(plausibleRates(17.3)).toBe(RATE_CANDIDATES);
  });
});

describe('timestamp edge cases', () => {
  it('shifts 100+ hour stamps and normalises 1- and 4-digit millisecond fields', async () => {
    const { applyShift } = await import('../src/shift/rewrite.js');
    const out = applyShift('1\n100:00:01,000 --> 100:00:02,5\nA\n\n2\n00:00:03,1234 --> 00:00:04,000\nB\n', { offset: 1, rate: 1 });
    expect(out).toContain('100:00:02,000 --> 100:00:03,500');
    expect(out).toContain('00:00:04,123 --> 00:00:05,000');
  });

  it('converts ASS by start time, keeps \\an positioning and skips one malformed line', async () => {
    const { normalizeSubtitle } = await import('../src/shift/formats.js');
    const ass = '[Script Info]\nScriptType: v4.00+\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n'
      + 'Dialogue: 0,0:00:05.00,0:00:06.00,Default,,0,0,0,,{\\an8}Sign\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,First\nDialogue: 0,bad,0:00:03.00,Default,,0,0,0,,Broken\n';
    const srt = normalizeSubtitle(ass);
    expect(srt.indexOf('First')).toBeLessThan(srt.indexOf('Sign'));
    expect(srt).toContain('{\\an8}Sign');
    expect(srt).not.toContain('Broken');
  });
});
