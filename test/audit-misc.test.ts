// Regression tests from the 2026-11-06 security audit.
import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { xz } from '@napi-rs/lzma';
import { xzUncompressedSize } from '../src/xz-size.js';
import { stripAds } from '../src/shift/ads.js';
import { cleanupCues } from '../src/shift/cleanup.js';
import { ProviderSearchBudget } from '../src/provider-search-budget.js';
import { pickAddress, pinnedLookup } from '../src/public-fetch.js';

describe('xz size check (AnimeTosho decompression bomb)', () => {
  it('reads the declared size of single and concatenated streams without decompressing', async () => {
    const a = Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nHello\n'.repeat(500)), b = Buffer.alloc(3_000_000, 0x41);
    expect(xzUncompressedSize(await xz.compress(a))).toBe(a.length);
    const bomb = await xz.compress(b);
    expect(bomb.length).toBeLessThan(10_000);
    expect(xzUncompressedSize(bomb)).toBe(b.length);
    expect(xzUncompressedSize(Buffer.concat([await xz.compress(a), await xz.compress(a)]))).toBe(a.length * 2);
  });
  it('rejects anything that is not a well-formed xz file', () => {
    expect(xzUncompressedSize(Buffer.from('not xz at all, just text that is long enough'))).toBeUndefined();
    expect(xzUncompressedSize(Buffer.alloc(0))).toBeUndefined();
  });
});

it('strips tags in linear time on a cue full of unclosed "{" and "<"', () => {
  for (const unit of ['{\\an8', '<i']) {
    const body = '1\n00:00:01,000 --> 00:00:02,000\n' + unit.repeat(40_000) + '\n';
    const started = Date.now();
    stripAds(body);
    cleanupCues(body, { removeHearingImpaired: true, fixUppercase: true, fixOcr: true } as never);
    expect(Date.now() - started).toBeLessThan(1500); // was ~5 s at 40 KB and quadratic
  }
});

it('search budget forgets earlier days instead of refusing every new key for good', () => {
  const budget = new ProviderSearchBudget(2000, undefined);
  const day1 = Date.parse('2026-11-01T12:00:00Z'), day9 = Date.parse('2026-11-09T12:00:00Z');
  for (let i = 0; i < 10_000; i++) budget.reserve('subdl', 'key-' + i, day1);
  expect(() => budget.reserve('subdl', 'brand-new-user-key', day9)).not.toThrow();
  const dir = mkdtempSync(join(tmpdir(), 'psb-')), disk = new ProviderSearchBudget(1, join(dir, 'usage'));
  disk.reserve('subdl', 'k', day1);
  expect(() => disk.reserve('subdl', 'k', day1)).toThrow();
});

it('pins the checked address asynchronously and prefers IPv4', async () => {
  expect(pickAddress([{ address: '2001:db8::1', family: 6 }, { address: '8.8.8.8', family: 4 }]).address).toBe('8.8.8.8');
  const calls: unknown[][] = [];
  pinnedLookup({ address: '8.8.8.8', family: 4 })('x', {}, (...args: unknown[]) => calls.push(args));
  expect(calls).toEqual([]); // never synchronously: a sync connect error would be an uncaught exception
  await new Promise(r => process.nextTick(r));
  expect(calls).toEqual([[null, '8.8.8.8', 4]]);
});

it('/play never wraps a non-video URL just because the addon sent a videoSize (open redirect)', async () => {
  const { StreamBridge } = await import('../src/stream-bridge.js');
  const fakeFetch = (async () => new Response(JSON.stringify({ streams: [
    { name: 'x', url: 'https://evil.example/login?next=account', behaviorHints: { videoSize: 1 } },
    { name: 'v', url: 'https://cdn.example/play/abc', behaviorHints: { videoSize: 1, filename: 'Movie.2020.1080p.mkv' } },
  ] }), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch;
  const bridge = new StreamBridge({ fetch: fakeFetch });
  const config: any = { streamWrapper: true, streamAddons: ['https://addon.example/manifest.json'], publicUrl: 'https://subs.example', addonName: 'SubSyncer', langPref: ['ar'] };
  const list = await bridge.streams('o'.repeat(32), config, { address: '203.0.113.9', userAgent: 'x' }, 'movie', 'tt0111161');
  const urls = list.streams.map((s: { url: string }) => s.url);
  expect(urls).toContain('https://evil.example/login?next=account'); // passed through as-is, never via /play
  expect(urls.some((u: string) => /\/play\//.test(u) && u.startsWith('https://subs.example'))).toBe(true); // a named video file is still wrapped
});
