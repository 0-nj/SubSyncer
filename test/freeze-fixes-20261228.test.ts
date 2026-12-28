// Fixes from the 2026-12-28 log review: the server stood still while it checked subtitles, packs with oddly named
// episodes or very large ASS files, and the TVsubtitles source is gone.
import { describe, it, expect, vi } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { extractSubtitle } from '../src/archive.js';
import { breathe, watchBlocking } from '../src/breathe.js';
import { decodeSubtitle, isBinary } from '../src/shift/encoding.js';
import { kept } from '../src/kept.js';
import { nameSimilarity } from '../src/name-similarity.js';
import { ProviderHub } from '../src/providers.js';
import { loadConfig } from '../src/config.js';
import { withVideoTiming, withVideoTimingPaced } from '../src/verify/video-timing.js';
import { checkAISource, alignAISource } from '../src/ai/source-timing.js';
import { matchCueGroups } from '../src/verify/groups.js';

const srt = (text: string) => Array.from({ length: 6 }, (_, i) => `${i + 1}\n00:00:0${i + 1},000 --> 00:00:0${i + 1},900\n${text} ${i}\n`).join('\n');
const pack = (names: string[]) => zipSync(Object.fromEntries(names.map(n => [n, strToU8(srt(n))])));
const track = (count: number, gap = 4) => Array.from({ length: count }, (_, i) => ({ start: 10 + i * gap, end: 12 + i * gap }));
const fit = { offset: 0, rate: 1, agreement: 1, runnerUp: 0, differentCut: false };

describe('matching a subtitle with a video track', () => {
  it('accepts the same timing, merged lines and a late start, and refuses another timing', () => {
    const video = track(300);
    expect(matchCueGroups(video, video, fit, true)).toMatchObject({ coverage: 1, averageCost: 0, consistent: true });
    const merged = video.flatMap((c, i) => i % 10 === 0 ? [{ start: c.start, end: c.start + .9 }, { start: c.start + 1, end: c.end }] : [c]);
    expect(matchCueGroups(video, merged, fit, true)).toMatchObject({ coverage: 1, consistent: true });
    // The video has 60 lines before the subtitle's first one: more than the search's band.
    expect(matchCueGroups(video.slice(60), video, fit)).toMatchObject({ coverage: 1, consistent: true });
    expect(matchCueGroups(video, video.map(c => ({ start: c.start + 1.8, end: c.end + 1.8 })), fit, true)?.consistent).toBe(false);
  });
  it('is quick enough to run many times', () => {
    const a = track(1500), b = track(1500).map((c, i) => ({ start: c.start + (i % 5) * .1, end: c.end + (i % 3) * .1 }));
    matchCueGroups(a, b, fit, true);
    const started = performance.now();
    for (let i = 0; i < 10; i++) matchCueGroups(a, b, fit, true);
    expect(performance.now() - started).toBeLessThan(2500);
  });
});

describe('the server stays reachable', () => {
  it('lets a waiting timer run between two files', async () => {
    const order: string[] = [];
    setImmediate(() => order.push('request'));
    await breathe('file 1'); order.push('file 2');
    expect(order).toEqual(['request', 'file 2']);
  });
  it('releases many waiting files one per turn, so requests get in between', async () => {
    let ran = 0; const seen: number[] = [];
    const look = () => { seen.push(ran); if (ran < 5) setImmediate(look); };
    setImmediate(look);
    await Promise.all(Array.from({ length: 5 }, () => breathe('file').then(() => { ran++; })));
    expect(new Set(seen).size).toBeGreaterThanOrEqual(4);
  });
  it('logs when the thread was held for 2 s or more', async () => {
    const log = vi.fn(), stop = watchBlocking(log);
    await breathe('pick_timing');
    const until = performance.now() + 2700; while (performance.now() < until);
    await new Promise(r => setTimeout(r, 50));
    stop();
    expect(JSON.parse(log.mock.calls[0]![0])).toMatchObject({ event: 'server_blocked', after: 'pick_timing' });
  });
  it('gives requests a turn between the tracks of one video, with the same answer', async () => {
    const wobble = (k: number) => track(300, 4.3).map((c, i) => ({ start: c.start + ((i * k) % 7) * .4, end: c.end + ((i * k) % 7) * .4 }));
    const tracks = [1, 2, 3, 4, 5].map(k => ({ timeline: wobble(k).map(c => c.start), cues: wobble(k), language: 'en' }));
    const reference = { ...tracks[0]!, alternatives: tracks.slice(1) } as never, cues = wobble(6), args = [{ ok: true, status: 200 }, cues.map(c => c.start), cues, reference] as const;
    let turns = 0, done = false; const count = () => { turns++; if (!done) setImmediate(count); }; setImmediate(count);
    const paced = await withVideoTimingPaced('test', ...args); done = true;
    expect(turns).toBeGreaterThanOrEqual(4);
    expect(paced).toEqual(withVideoTiming(...args));
    const clock = (t: number) => new Date(t * 1000).toISOString().slice(11, 23).replace('.', ',');
    const body = track(300, 4.3).map((c, i) => `${i + 1}\n${clock(c.start + 2)} --> ${clock(c.end + 2)}\nLine ${i}\n`).join('\n');
    expect(await checkAISource(body, reference)).toEqual(alignAISource(body, reference));
  });
  it('keeps answers for short lines only and starts over when full', () => {
    const make = vi.fn((s: string) => s.length || undefined), f = kept(make, 2, 5);
    f('a'); f('a'); f(''); f(''); expect(make).toHaveBeenCalledTimes(2);
    f('long line'); f('long line'); expect(make).toHaveBeenCalledTimes(4);
    f('b'); f('a'); expect(make).toHaveBeenCalledTimes(6);
  });
});

describe('packs', () => {
  const pick = (names: string[], episode: number, season = 1) => extractSubtitle(pack(names), { season, episode });
  it('finds an episode named with Arabic digits, inside a range, or only by a number at the edge', async () => {
    expect(await pick(['مسلسل الحلقة ٠٤.srt', 'مسلسل الحلقة ٠٥.srt'], 5)).toContain('٠٥');
    expect(await pick(['Show.S01E05-06.srt', 'Show.S01E07-08.720p.srt'], 8)).toContain('E07-08');
    expect(await pick(['01 - Pilot.srt', '02 - Room 104.srt', '03 - 12 Days.srt'], 2)).toContain('Room 104');
  });
  it('does not guess: another season, a missing episode, repeated numbers', async () => {
    await expect(pick(['Show.S02E07-08.srt', 'Show.S02E05-06.srt'], 8)).rejects.toThrow('Episode not found');
    await expect(pick(['01 - Pilot.srt', '02 - Room 104.srt', '03 - 12 Days.srt'], 4)).rejects.toThrow(/3 files: 01 - Pilot\.srt/);
    await expect(pick(['1 a 5.srt', '1 b 9 c.srt', '2 d.srt'], 1)).rejects.toThrow('Episode not found');
  });
  it('opens a very large ASS file, but only when there is nothing smaller', async () => {
    const ass = '[Script Info]\nScriptType: v4.00+\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Hello\n' + ('; ' + 'x'.repeat(998) + '\n').repeat(3000);
    expect(await extractSubtitle(zipSync({ 'a.ass': strToU8(ass) }))).toContain('Hello');
    expect(await extractSubtitle(zipSync({ 'a.ass': strToU8(ass), 'a.srt': strToU8(srt('small')) }))).toContain('small');
  });
});

it('no longer asks TVsubtitles, and still compares show names for the other sites', async () => {
  expect(nameSimilarity('Prison Break', 'Prison Break')).toBe(1); expect(nameSimilarity('Prison Break', 'Breaking In')).toBeLessThan(.5);
  const asked: string[] = [];
  const hub = new ProviderHub((async (u: string | URL | Request) => { asked.push(String(u)); return new Response('{}', { status: 404 }); }) as typeof fetch);
  await hub.search({ ...loadConfig({ PUBLIC_MODE: 'true' }), publicUrl: 'https://x.example' } as never, 'series', 'tt0455275:1:1', {} as never).catch(() => undefined);
  expect(asked.join()).not.toMatch(/tvsubtitles/);
});

describe('files that are not text', () => {
  it('refuses a 6 MB picture track at once instead of guessing its encoding', () => {
    const pgs = Buffer.alloc(6_000_000, 0x9d); for (let i = 0; i < pgs.length; i += 12) pgs.write('PG\0\0\x16\0', i, 'latin1');
    const started = performance.now();
    expect(decodeSubtitle(pgs, 'en')).toMatchObject({ text: '', encoding: 'binary' });
    expect(performance.now() - started).toBeLessThan(200);
  });
  it('still reads UTF-16, short files and a very large Arabic Windows-1256 file', () => {
    const utf16 = Buffer.from('\ufeff' + srt('hello'), 'utf16le');
    expect(isBinary(utf16)).toBe(false); expect(decodeSubtitle(utf16).text).toContain('hello');
    expect(isBinary(Buffer.from('a\0b'))).toBe(false);
    const line = Buffer.concat([Buffer.from('1\n00:00:01,000 --> 00:00:02,000\n'), Buffer.from([0xe3, 0xd1, 0xcd, 0xc8, 0xc7]), Buffer.from('\n\n')]);
    const big = Buffer.concat(Array.from({ length: 60_000 }, () => line));
    const read = decodeSubtitle(big, 'ar');
    expect(read.encoding).toBe('windows-1256'); expect(read.text.match(/مرحبا/g)).toHaveLength(60_000);
  });
});
