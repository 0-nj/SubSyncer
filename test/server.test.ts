import { describe, expect, it } from 'vitest';
import { parseExtras, parseSubtitlePath, withSeason } from '../src/server.js';

describe('parseExtras', () => {
  it('parses the full extras segment Stremio can send', () => {
    const e = parseExtras(
      'videoHash=9d8c1e6c3d434f50&videoSize=1632335363&filename=John.Wick.Chapter.4.mp4',
    );
    expect(e.videoHash).toBe('9d8c1e6c3d434f50');
    expect(e.videoSize).toBe(1632335363);
    expect(e.filename).toBe('John.Wick.Chapter.4.mp4');
  });

  it('url-decodes a filename with spaces', () => {
    const e = parseExtras('filename=Demon%20Slayer%20-%20S01E01%20Bluray-1080p.mkv');
    expect(e.filename).toBe('Demon Slayer - S01E01 Bluray-1080p.mkv');
  });

  it('returns empty extras when the client omits the segment', () => {
    expect(parseExtras(undefined)).toEqual({});
  });
});

describe('parseSubtitlePath', () => {
  it('parses a bare request with no extras', () => {
    const p = parseSubtitlePath('/subtitles/series/tt9335498:1:1.json');
    expect(p).toEqual({ type: 'series', id: 'tt9335498:1:1', extras: {} });
  });

  it('parses a request carrying extras', () => {
    const p = parseSubtitlePath(
      '/subtitles/series/tt9335498:1:1/videoSize=1144288919&filename=a.mkv.json',
    );
    expect(p?.id).toBe('tt9335498:1:1');
    expect(p?.extras.filename).toBe('a.mkv');
    expect(p?.extras.videoSize).toBe(1144288919);
  });

  it('ignores non-subtitle paths', () => {
    expect(parseSubtitlePath('/stream/movie/tt0111161.json')).toBeNull();
    expect(parseSubtitlePath('/manifest.json')).toBeNull();
  });
  it('accepts query details, decodes them once, and gives path details precedence',()=>{
    const parsed=parseSubtitlePath('/subtitles/movie/tt1/filename=Path%2BName.mkv.json?filename=Query.mkv&videoSize=123&videoHash=ABCDEF0123456789');
    expect(parsed?.extras).toEqual({filename:'Path+Name.mkv'});
    expect(parseSubtitlePath('/subtitles/movie/tt1/filename=Same.mkv.json?filename=Same.mkv&videoSize=123')?.extras).toEqual({filename:'Same.mkv',videoSize:123});
    expect(parseSubtitlePath('/subtitles/movie/tt1.json?filename=Movie+Theatrical.mkv')?.extras.filename).toBe('Movie Theatrical.mkv');
  });
  it('ignores invalid file hints rather than forwarding negative sizes or arbitrary hashes',()=>{
    expect(parseSubtitlePath('/subtitles/movie/tt1.json?videoHash=not-a-hash&videoSize=-5&filename=%00bad')?.extras).toEqual({});
  });
});

describe('manifest version', () => {
  it('matches package.json, so a release cannot ship a stale number', async () => {
    const { buildManifest } = await import('../src/manifest.js');
    const { readFileSync } = await import('node:fs');
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(buildManifest({ name: 'SubRanker' }).version).toBe(pkg.version);
    expect(buildManifest({ name: 'SubRanker' }).version).not.toBe('0.0.0');
  });
  it('points the logo at a small PNG, since native clients cannot render SVG', async () => {
    const { buildManifest } = await import('../src/manifest.js');
    const { readFileSync } = await import('node:fs');
    const logo = String(buildManifest({ name: 'SubSyncer', publicUrl: 'https://example.test' }).logo);
    expect(logo).toMatch(/^https:\/\/example\.test\/logo\.png\?v=/);
    const png = readFileSync(new URL('../assets/branding/subsyncer-icon-256.png', import.meta.url));
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([256, 256]);
    expect(png.length).toBeLessThan(150_000);
  });
});

describe('withSeason', () => {
  it('swaps the season in a plain id path, keeping episode and extras', () => {
    expect(withSeason('/subtitles/series/tt9335498:4:1/filename=x.json', 'tt9335498', 4, 3, 1))
      .toBe('/subtitles/series/tt9335498:3:1/filename=x.json');
  });
  it('handles percent-encoded ids', () => {
    expect(withSeason('/subtitles/series/tt9335498%3A4%3A1.json', 'tt9335498', 4, 5, 1))
      .toBe('/subtitles/series/tt9335498%3A5%3A1.json');
  });
});
