// Regression tests for the 2026-11-27 audit fixes (agent a): CPU and size bounds on untrusted subtitle, archive,
// MKV index and stream-wrapper input. Timing bounds keep wide headroom; before the fixes each input took seconds.
import { describe, expect, it } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { zipSync } from 'fflate';
import { stripAds } from '../src/shift/ads.js';
import { cleanupCues, stripHearingImpaired, tidyLine } from '../src/shift/cleanup.js';
import { fixOverlaps, mergeOverlaps } from '../src/shift/overlap.js';
import { judge, likeness, matchTitle, type Name, type TitleInfo } from '../src/stream-match.js';
import { dialogueCues, readIndexedSubtitles } from '../src/video-sync/mkvcues.js';
import { archiveSubtitles } from '../src/archive.js';
import { buildRules, nestedQuantifier, rankBase, scoreStreams } from '../src/stream-rank.js';
import type { StreamFacts } from '../src/stream-format.js';

const timed = <T>(fn: () => T): { ms: number; value: T } => { const t = performance.now(); const value = fn(); return { ms: performance.now() - t, value }; };
const quiet = <T>(fn: () => T): T => { const log = console.log; console.log = () => {}; try { return fn(); } finally { console.log = log; } };

describe('shift/ads.ts:stripAds:drop-includes-quadratic', () => {
  const build = (n: number) => {
    const l = ['1', '00:10:00,000 --> 00:10:02,000', 'مقدمة لكم من فريق', '=ab='];
    for (let i = 0; i < n; i++) l.push('l' + i);
    l.push('', '2', '00:20:00,000 --> 00:20:02,000', 'end', '');
    return l.join('\n');
  };
  it('a cue of 40,000 lines with a decorated name is cheap', () => {
    const { ms } = timed(() => quiet(() => stripAds(build(40_000))));
    expect(ms).toBeLessThan(500);
  });
  it('still drops the decorated name under a credit line in a normal cue', () => {
    const src = '1\n00:10:00,000 --> 00:10:02,000\nمقدمة لكم من فريق\n=ab=\nhello there\n\n2\n00:20:00,000 --> 00:20:02,000\nend\n';
    const out = quiet(() => stripAds(src));
    expect(out.content).not.toContain('=ab=');
    expect(out.content).toContain('hello there');
  });
});

describe('src/shift/cleanup.ts:stripHearingImpaired:BRACKETED-unbounded-line-backtracking', () => {
  it('a "(" plus 200,000 spaces is cheap', () => {
    const line = '(' + ' '.repeat(200_000) + 'x';
    const content = '1\n00:00:01,000 --> 00:00:02,000\n' + line + '\n';
    const { ms } = timed(() => cleanupCues(content, { removeHearingImpaired: true, fixUppercase: true, fixOcr: true }));
    expect(ms).toBeLessThan(200);
  });
  it('2,000-character lines of spaces and brackets stay cheap (below the line cap)', () => {
    const lines = Array.from({ length: 200 }, () => '(' + ' '.repeat(1990) + 'x').join('\n');
    const { ms } = timed(() => stripHearingImpaired(lines));
    expect(ms).toBeLessThan(300);
    const hashes = '# a' + ' '.repeat(1990) + 'b';
    expect(timed(() => { for (let i = 0; i < 200; i++) tidyLine(hashes); }).ms).toBeLessThan(300);
  });
  it('keeps removing normal sound tags', () => {
    expect(stripHearingImpaired('[music playing] Hello (sighs)')).toBe('Hello');
    expect(stripHearingImpaired('( door slams )')).toBeNull();
    expect(stripHearingImpaired('♪ ♪')).toBeNull();
    expect(stripHearingImpaired('- DOCTOR: Hello')).toBe('Hello');
    expect(tidyLine('# la la la #')).toBe('♪ la la la ♪');
    expect(tidyLine('#1 song')).toBe('#1 song');
  });
});

describe('shift/overlap.ts:mergeOverlaps:stacked-span-text-quadratic', () => {
  const stamp = (s: number) => { const ms = Math.round(s * 1000); const p = (v: number, n = 2) => String(v).padStart(n, '0'); return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`; };
  const build = (n: number) => Array.from({ length: n }, (_, i) => `${i + 1}\n${stamp(i * 0.01)} --> 00:50:00,000\nw${i}`).join('\n\n') + '\n';
  it('6,000 stacked cues are left as they are, quickly', () => {
    const src = build(6000);
    const { ms, value } = timed(() => fixOverlaps(src));
    expect(ms).toBeLessThan(500);
    expect(value).toEqual({ content: src, merged: 0 });
  });
  it('still merges an ordinary overlapping pair', () => {
    const out = mergeOverlaps([{ start: 0, end: 2, text: 'Hello there.' }, { start: 1, end: 3, text: 'Who is it?' }]);
    expect(out.map(c => c.text)).toEqual(['Hello there.', '-Hello there.\n-Who is it?', 'Who is it?']);
  });
});

describe('src/stream-match.ts:matchTitle:unbounded-likeness-on-addon-episodeTitle', () => {
  const L = (c: string, n: number) => Array.from({ length: n }, (_, i) => String.fromCharCode(97 + ((i * 7 + c.charCodeAt(0)) % 26))).join('');
  const info: TitleInfo = { id: 1399, titles: [{ title: 'Game of Thrones', lang: 'en' }], year: 2011, releaseYears: [2011], seasons: [{ n: 1, count: 10 }] };
  const names: Name[] = Array.from({ length: 40 }, (_, i) => ({ title: 'Winter Is Coming ' + L(String.fromCharCode(65 + i), 8), lang: 'l' + i }));
  const req = { imdb: 'tt0944947', type: 'series' as const, season: 1, episode: 1, isAnime: false, episodeTitles: names };
  it('768 rows with a crafted 300-char episode title are cheap', () => {
    const crafted = `${L('a', 95)} / ${L('b', 95)} aka ${L('c', 95)} US`;
    const f = { title: 'Game of Thrones', year: '2011', seasons: [1], episodes: [1], episodeTitle: crafted, languages: [], filename: 'Game.of.Thrones.S01E01.mkv' };
    const { ms } = timed(() => { for (let i = 0; i < 768; i++) judge(f, info, req, 'X'); });
    expect(ms).toBeLessThan(500);
  });
  it('likeness with a threshold gives the same answer at or above it', () => {
    const pairs: Array<[string, string]> = [['thebatman', 'thebatmen'], ['batman', 'thebatman'], ['winteriscoming', 'winteriscomin'], ['abc', 'xyz'], ['gameofthrones', 'gameofthronesus']];
    for (const [a, b] of pairs) {
      const full = likeness(a, b);
      const cut = likeness(a, b, 0.85);
      if (full >= 0.85) expect(cut).toBe(full); else expect(cut).toBeLessThan(0.85);
    }
    expect(matchTitle('Winter Is Comin', [{ title: 'Winter Is Coming' }], undefined, 0.85).matched).toBe(true);
  });
});

describe('video-sync/mkvcues.ts:dialogueCues:ends-stack-quadratic', () => {
  it('dialogueCues on 40,000 stacked cues is cheap', () => {
    const cues = Array.from({ length: 40_000 }, (_, i) => ({ start: i, end: i + 5000, text: '' }));
    const { ms, value } = timed(() => dialogueCues(cues));
    expect(ms).toBeLessThan(300);
    expect(value).toBe(cues);
  });
  const sz8 = (n: number) => { const b = Buffer.alloc(8); b[0] = 0x01; b.writeUIntBE(n, 2, 6); return b; };
  const el = (id: number[], p: Buffer) => Buffer.concat([Buffer.from(id), sz8(p.length), p]);
  const uintEl = (id: number[], v: number) => el(id, Buffer.from([v >> 8 & 0xff, v & 0xff]));
  const u64be = (v: number) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(v)); return b; };
  const point = Buffer.from([0xbb, 0x8b, 0xb3, 0x81, 0x00, 0xb7, 0x86, 0xf7, 0x81, 0x01, 0xb2, 0x81, 0x64]);
  function mkv(n: number, codec: string): Buffer {
    const ebml = el([0x1a, 0x45, 0xdf, 0xa3], Buffer.alloc(0));
    const segHead = Buffer.from([0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
    const tracks = el([0x16, 0x54, 0xae, 0x6b], el([0xae], Buffer.concat([uintEl([0xd7], 1), uintEl([0x83], 17), el([0x86], Buffer.from(codec))])));
    const cues = el([0x1c, 0x53, 0xbb, 0x6b], Buffer.concat(Array(n).fill(point)));
    const seekHeadFor = (pos: number) => el([0x11, 0x4d, 0x9b, 0x74], el([0x4d, 0xbb], Buffer.concat([el([0x53, 0xab], Buffer.from([0x1c, 0x53, 0xbb, 0x6b])), el([0x53, 0xac], u64be(pos))])));
    const seekLen = seekHeadFor(0).length;
    return Buffer.concat([ebml, segHead, seekHeadFor(seekLen + tracks.length), tracks, cues]);
  }
  const fakeReader = (buf: Buffer) => ({ read: async (from: number, to: number, url = 'x') => ({ bytes: buf.subarray(from, Math.min(to + 1, buf.length)), size: buf.length, url }) });
  it('an index of 80,000 stacked ASS entries is cheap and gives the track no cues', async () => {
    const file = mkv(80_000, 'S_TEXT/ASS');
    const t = performance.now();
    const tracks = await readIndexedSubtitles('https://x.torbox.app/v.mkv', fakeReader(file) as any);
    expect(performance.now() - t).toBeLessThan(1000);
    expect(tracks?.[0]?.cues.length).toBe(0);
  });
  it('a normal-size track is still read', async () => {
    const tracks = await readIndexedSubtitles('https://x.torbox.app/v.mkv', fakeReader(mkv(100, 'S_TEXT/UTF8')) as any);
    expect(tracks?.[0]?.cues.length).toBe(100);
  });
});

describe('archive.ts:zipFiles:fflate-declared-size-and-entry-count-trusted', () => {
  const w16 = (b: Buffer, o: number, v: number) => b.writeUInt16LE(v, o);
  const w32 = (b: Buffer, o: number, v: number) => b.writeUInt32LE(v >>> 0, o);
  function zip(stream: Buffer, declared: number, records: number, sameOffset = true): Uint8Array {
    const name0 = Buffer.from('a.srt');
    const lfh = Buffer.alloc(30 + name0.length);
    w32(lfh, 0, 0x04034b50); w16(lfh, 4, 20); w16(lfh, 8, 8); w32(lfh, 18, stream.length); w32(lfh, 22, declared); w16(lfh, 26, name0.length); name0.copy(lfh, 30);
    const cds: Buffer[] = [];
    for (let i = 0; i < records; i++) {
      const name = Buffer.from('e' + i + '.srt');
      const cd = Buffer.alloc(46 + name.length);
      w32(cd, 0, 0x02014b50); w16(cd, 4, 20); w16(cd, 6, 20); w16(cd, 10, 8); w32(cd, 20, stream.length); w32(cd, 24, declared); w16(cd, 28, name.length); w32(cd, 42, sameOffset ? 0 : i); name.copy(cd, 46);
      cds.push(cd);
    }
    const cd = Buffer.concat(cds);
    const eocd = Buffer.alloc(22);
    w32(eocd, 0, 0x06054b50); w16(eocd, 8, records); w16(eocd, 10, records); w32(eocd, 12, cd.length); w32(eocd, 16, lfh.length + stream.length);
    return new Uint8Array(Buffer.concat([lfh, stream, cd, eocd]));
  }
  function zip64(count: number): Uint8Array {
    const e64 = Buffer.alloc(56); w32(e64, 0, 0x06064b50); e64.writeBigUInt64LE(44n, 4); w32(e64, 32, count); w32(e64, 48, 0);
    const loc = Buffer.alloc(20); w32(loc, 0, 0x07064b50); w32(loc, 8, 0); w32(loc, 16, 1);
    const eocd = Buffer.alloc(22); w32(eocd, 0, 0x06054b50); w16(eocd, 8, 0xffff); w16(eocd, 10, 0xffff); w32(eocd, 16, 0xffffffff);
    return new Uint8Array(Buffer.concat([e64, loc, eocd]));
  }
  const stream = deflateRawSync(Buffer.alloc(64 * 1024 * 1024, 0x41), { level: 9 });
  const run = async (bytes: Uint8Array) => { const t = performance.now(); let error: unknown; try { await archiveSubtitles(bytes); } catch (e) { error = e; } return { ms: performance.now() - t, error }; };
  it('an entry that inflates past its declared size is refused quickly', async () => {
    const r = await run(zip(stream, 10, 1));
    expect(r.error).toBeTruthy();
    expect(r.ms).toBeLessThan(200);
  });
  it('directory records sharing one local header are refused', async () => {
    const body = Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nHi\n');
    const r = await run(zip(deflateRawSync(body), body.length, 4));
    expect(String((r.error as Error)?.message)).toMatch(/local header/);
  });
  it('a ZIP64 entry count its bytes cannot hold is refused quickly', async () => {
    const r = await run(zip64(1 << 22));
    expect(r.error).toBeTruthy();
    expect(r.ms).toBeLessThan(50);
  });
  it('honest ZIPs still open (stored and deflated, UTF-8 names)', async () => {
    const srt = new TextEncoder().encode('1\n00:00:01,000 --> 00:00:02,000\nمرحبا\n');
    const z = zipSync({ 'ترجمة.srt': srt, 'b.srt': [srt, { level: 0 }], 'readme.txt': new TextEncoder().encode('x') });
    const files = await archiveSubtitles(z);
    expect(Object.keys(files).sort()).toEqual(['b.srt', 'ترجمة.srt']);
    expect(new TextDecoder().decode(files['ترجمة.srt'])).toContain('مرحبا');
  });
});

describe('src/stream-rank.ts:refresh:unpinned-remote-regex-main-thread', () => {
  const facts = (p: Partial<StreamFacts>): StreamFacts => ({ visualTags: [], audioTags: [], audioChannels: [], languages: [], subtitles: [], subtitleTracks: [], ...p });
  it('screens nested quantifiers but keeps ordinary release patterns', () => {
    for (const bad of ['^(\\w+\\s?)+$', '(a*)*b', '(?:x{1,9})+', '((ab)+)+', '(?:[a-z]+\\.)*end']) expect(nestedQuantifier(bad), bad).toBe(true);
    for (const ok of ['^(?=.*remux)(?=.*\\b(FraMeSToR|BMF)\\b).*', '\\b(?:(?:H[ .-]?)?265|HEVC)\\b', '\\b(YTS|RARBG)\\b', '[(+)]+', '\\(\\w+\\)+', '\\b(?:DD\\+|E-?AC-?3)\\b', '(?:\\d{3,4}p)?']) expect(nestedQuantifier(ok), ok).toBe(false);
  });
  it('a remote catastrophic pattern is never compiled or run', () => {
    const rules = buildRules([{ expression: "/*Bad*/ regexMatched(streams, 'Bad')", score: 5, enabled: true }], [{ name: 'Bad', pattern: '/^(\\w+\\s?)+$/i' }])!;
    expect(rules.regexes.get('Bad')).toBeUndefined();
    const { ms, value } = timed(() => scoreStreams(rules, [facts({ filename: 'a'.repeat(40) + '!' })], { queryType: 'movie', isAnime: false }));
    expect(value).toEqual([0]);
    expect(ms).toBeLessThan(50);
  });
  it('STREAM_RANK_BASE pins the rule source (https only)', () => {
    expect(rankBase(undefined)).toMatch(/Releases-Regex\/main\/English\/$/);
    expect(rankBase('https://raw.githubusercontent.com/Vidhin05/Releases-Regex/0123abc/English')).toBe('https://raw.githubusercontent.com/Vidhin05/Releases-Regex/0123abc/English/');
    const warn = console.warn; console.warn = () => {};
    try { expect(rankBase('http://evil.example/')).toMatch(/\/main\/English\/$/); } finally { console.warn = warn; }
  });
});
