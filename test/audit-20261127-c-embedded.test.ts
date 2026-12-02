// Regression test (audit 2026-11-27, agent c): embedded text keyed by a forgeable video identity is owner-scoped
// and untrusted until a second install, on another TorBox account, extracted the same text for the same media id.
import { describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';

const { files, current, findVideoFiles, extract } = vi.hoisted(() => {
  const files = new Map<string, Buffer>(), current = { url: '', text: '' };
  const findVideoFiles = vi.fn(async () => current.url ? [{ source: 'torbox', url: current.url, name: 'Release.mkv', size: files.get(current.url)!.length }] : []);
  const extract = vi.fn(async () => ({ subtitle: current.text, language: 'en' }));
  return { files, current, findVideoFiles, extract };
});
vi.mock('../src/video-sync/range.js', async (orig) => {
  const real: any = await orig();
  class FakeReader { bytesRead = 0; requestCount = 0; supportsMultipart = false; constructor(private raw: string) {}
    async read(start: number, end: number) { const b = files.get(this.raw)!; const s = Math.max(0, start); this.bytesRead += end - s + 1; this.requestCount++; return { size: b.length, bytes: b.subarray(s, end + 1), url: this.raw }; }
    close() {} }
  return { ...real, VideoReader: FakeReader };
});
vi.mock('../src/video-sync/sources.js', async (orig) => ({ ...(await orig() as any), findVideoFiles }));
vi.mock('../src/video-sync/text.js', async (orig) => ({ ...(await orig() as any), embeddedText: extract }));

import { AISubtitleHTTP } from '../src/ai-http.js';
import { loadConfig, type Config } from '../src/config.js';
import { ProviderHub } from '../src/providers.js';
import { videoHash } from '../src/video-sync/range.js';

const SIZE = 1024 * 1024;
function forge(target: Buffer): Buffer {
  const b = randomBytes(SIZE); const head = target.subarray(0, 65536), tail = target.subarray(SIZE - 65536);
  const M = (1n << 64n) - 1n; const sum = (h: Buffer, t: Buffer) => { let s = BigInt(SIZE); for (const c of [h, t]) for (let i = 0; i + 8 <= c.length; i += 8) s = (s + c.readBigUInt64LE(i)) & M; return s; };
  const want = sum(head, tail); b.writeBigUInt64LE(0n, SIZE - 8);
  const have = sum(b.subarray(0, 65536), b.subarray(SIZE - 65536));
  b.writeBigUInt64LE((want - have) & M, SIZE - 8); return b;
}
const cfg = (key: string): Config => ({ ...loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example' }), torboxApiKey: key, ai: { provider: 'gemini', apiKey: 'dummy', model: 'm', sourceLanguage: 'en', targetLanguage: 'ar', sharePublic: true } } as Config);
const GENUINE = '1\n00:00:01,000 --> 00:00:02,000\nGenuine line\n', ATTACK = '1\n00:00:01,000 --> 00:00:02,000\nATTACKER-CONTROLLED LINE\n';

describe('embedded text two-installs rule', () => {
  it('a forged hash cannot plant trusted text for other installs', async () => {
    const genuine = randomBytes(SIZE), H = videoHash(SIZE, genuine.subarray(0, 65536), genuine.subarray(SIZE - 65536));
    const crafted = forge(genuine);
    expect(videoHash(SIZE, crafted.subarray(0, 65536), crafted.subarray(SIZE - 65536))).toBe(H);
    const handler = new AISubtitleHTTP(cfg('x'), new ProviderHub(vi.fn() as any), { fetch: vi.fn() as any, resolve: () => null });
    const load = (owner: string, key: string, mediaId = 'tt0000001') => (handler as any).loadEmbedded(owner, cfg(key), { videoHash: H }, { id: mediaId, type: 'movie', originalLanguage: 'en' });
    const attacker = 'a'.repeat(32), victim = 'b'.repeat(32), helper = 'c'.repeat(32), third = 'd'.repeat(32);
    files.set('https://store-1.tb-cdn.st/attacker.mkv', crafted); current.url = 'https://store-1.tb-cdn.st/attacker.mkv'; current.text = ATTACK;
    // The attacker's own TorBox file: its text stays the attacker's and is untrusted.
    expect(await load(attacker, 'attacker-torbox')).toMatchObject({ subtitle: ATTACK, trusted: false });
    // A second install of the attacker on the same TorBox account confirms nothing.
    expect(await load(third, 'attacker-torbox')).toMatchObject({ subtitle: ATTACK, trusted: false });
    // The victim, on another title and then on the same title, never receives it without reading its own file.
    current.url = ''; current.text = GENUINE;
    await expect(load(victim, 'victim-torbox', 'tt9999999')).rejects.toThrow();
    await expect(load(victim, 'victim-torbox')).rejects.toThrow();
    // The victim reads the genuine file: own text, untrusted (only one install has seen it).
    files.set('https://store-1.tb-cdn.st/genuine.mkv', genuine); current.url = 'https://store-1.tb-cdn.st/genuine.mkv';
    expect(await load(victim, 'victim-torbox')).toMatchObject({ subtitle: GENUINE, trusted: false });
    // A second install on another TorBox account extracts the same text: now shared and trusted.
    expect(await load(helper, 'helper-torbox')).toMatchObject({ subtitle: GENUINE, trusted: true });
    // Anyone else on this title gets the confirmed text without a video read; never the attacker's.
    const reads = extract.mock.calls.length; current.url = '';
    expect(await load('e'.repeat(32), 'other-torbox')).toMatchObject({ subtitle: GENUINE, trusted: true });
    expect(extract.mock.calls.length).toBe(reads);
    // Once confirmed, the shared text answers the attacker's install too.
    expect(await load(attacker, 'attacker-torbox')).toMatchObject({ subtitle: GENUINE, trusted: true });
  });
});
