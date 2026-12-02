import { describe, it, expect } from 'vitest';
import { crc32 } from 'node:zlib';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { extractSubtitle, isRar, NoSubtitleInArchive } from '../src/archive.js';
import { ProviderHub } from '../src/providers.js';
import { loadConfig } from '../src/config.js';

const srt = (text: string) => `1\n00:00:01,000 --> 00:00:03,000\n${text}\n`;

/** A RAR 4 archive with stored (uncompressed) files, written by hand: no RAR tool is needed to test. */
function storedRar(files: Record<string, string | Uint8Array>): Uint8Array {
  const header = (type: number, flags: number, body: Buffer) => {
    const h = Buffer.alloc(7 + body.length);
    h[2] = type; h.writeUInt16LE(flags, 3); h.writeUInt16LE(h.length, 5); body.copy(h, 7);
    h.writeUInt16LE(crc32(h.subarray(2)) & 0xffff, 0);
    return h;
  };
  const parts = [Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]), header(0x73, 0, Buffer.alloc(6))];
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content), n = Buffer.from(name), b = Buffer.alloc(25 + n.length);
    b.writeUInt32LE(data.length, 0); b.writeUInt32LE(data.length, 4); b[8] = 2; b.writeUInt32LE(crc32(data) >>> 0, 9);
    b.writeUInt32LE(0x5a210000, 13); b[17] = 20; b[18] = 0x30; b.writeUInt16LE(n.length, 19); b.writeUInt32LE(0x20, 21); n.copy(b, 25);
    parts.push(header(0x74, 0x8000, b), data);
  }
  parts.push(header(0x7b, 0x4000, Buffer.alloc(0)));
  return new Uint8Array(Buffer.concat(parts));
}

describe('subtitle archives', () => {
  it('opens RAR season packs and picks the episode', async () => {
    const rar = storedRar({ 'Pack/Show.S01E01.srt': srt('one'), 'Pack/Show.S01E02.srt': srt('two'), 'readme.txt': 'hi' });
    expect(isRar(rar)).toBe(true);
    expect(await extractSubtitle(rar, { season: 1, episode: 2 })).toContain('two');
  });

  it('opens an archive packed inside another', async () => {
    const inner = zipSync({ 'Movie.srt': strToU8(srt('inside a zip')) });
    expect(await extractSubtitle(zipSync({ 'subs.zip': inner, 'info.nfo': strToU8('x') }))).toContain('inside a zip');
    expect(await extractSubtitle(zipSync({ 'subs.rar': storedRar({ 'Movie.srt': srt('inside a rar') }) }))).toContain('inside a rar');
    expect(await extractSubtitle(storedRar({ 'subs.zip': inner }))).toContain('inside a zip');
  });

  it('opens only one level of nesting', async () => {
    const deep = zipSync({ 'b.zip': zipSync({ 'c.zip': zipSync({ 'Movie.srt': strToU8(srt('deep')) }) }) });
    await expect(extractSubtitle(deep)).rejects.toBeInstanceOf(NoSubtitleInArchive);
  });

  it('tells an archive with only a read-me apart', async () => {
    await expect(extractSubtitle(zipSync({ 'readme.txt': strToU8('Visit our site') }))).rejects.toBeInstanceOf(NoSubtitleInArchive);
    await expect(extractSubtitle(storedRar({ 'readme.txt': 'Visit our site' }))).rejects.toBeInstanceOf(NoSubtitleInArchive);
    await expect(extractSubtitle(zipSync({ 'Show.S01E01.srt': strToU8(srt('one')), 'Show.S01E03.srt': strToU8(srt('three')) }), { season: 1, episode: 2 }))
      .rejects.not.toBeInstanceOf(NoSubtitleInArchive);
  });
});

describe('uploads that hold no subtitle', () => {
  const config = (r: Record<string, unknown>) => ({ ...loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example', LANG_PREF: 'ar' }), ...r });
  const json = (x: unknown) => new Response(JSON.stringify(x), { headers: { 'content-type': 'application/json' } });
  const token = (url: string) => new URL(url).pathname.split('/')[2]!.replace('.srt', '');

  it('leaves a read-me-only upload out of later lists, for every account', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'subsyncer-unusable-'));
    const readme = zipSync({ 'readme.txt': strToU8('Visit our site') }), good = zipSync({ 'Movie.srt': strToU8(srt('مرحبا')) });
    const fetchImpl = (async (url: string | URL) => {
      const u = String(url);
      if (u.includes('api.subdl.com')) return json({ subtitles: [{ url: '/subtitle/1-1.zip', language: 'arabic', release_name: 'Readme.Only' }, { url: '/subtitle/2-2.zip', language: 'arabic', release_name: 'Movie.WEB' }] });
      return new Response(u.includes('/1-1.zip') ? readme : good);
    }) as typeof fetch;
    const hub = new ProviderHub(fetchImpl, dir);
    const first = await hub.search(config({ subdlApiKey: 'a' }), 'movie', 'tt0111161');
    expect(first.subtitles.map(s => s.id)).toEqual(['subdl:1-1', 'subdl:2-2']);
    await expect(hub.download(token(first.subtitles[0]!.url))).rejects.toThrow();
    expect((await hub.search(config({ subdlApiKey: 'b' }), 'movie', 'tt0111161')).subtitles.map(s => s.id)).toEqual(['subdl:2-2']);
    // The mark is on disk: a restarted server keeps leaving it out.
    expect((await new ProviderHub(fetchImpl, dir).search(config({ subdlApiKey: 'c' }), 'movie', 'tt0111161')).subtitles.map(s => s.id)).toEqual(['subdl:2-2']);
  });
});

describe('archives whose subtitle could not be taken out', () => {
  it('are not marked "no subtitle" when the subtitle is only too large', async () => {
    const big = zipSync({ 'movie.srt': new Uint8Array(2_100_000).fill(65), 'readme.txt': strToU8('hi') }, { level: 0 });
    const error = await extractSubtitle(big).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(NoSubtitleInArchive);
  });
  it('are marked when there was truly none', async () => {
    await expect(extractSubtitle(zipSync({ 'readme.txt': strToU8('hi') }))).rejects.toBeInstanceOf(NoSubtitleInArchive);
  });
});
