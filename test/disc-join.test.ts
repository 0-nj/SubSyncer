import { describe, it, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { extractSubtitle, discSet, joinDiscs } from '../src/archive.js';
import { openSubtitlesParts } from '../src/providers.js';
import { parseTimeline } from '../src/verify/cues.js';

const clock = (s: number) => new Date(s * 1000).toISOString().slice(11, 23).replace('.', ',');
/** An SRT with a line every `step` seconds from `from` to `to`. */
const track = (from: number, to: number, label: string, step = 60) => {
  const out: string[] = [];
  for (let t = from, i = 1; t <= to; t += step, i++) out.push(`${i}\n${clock(t)} --> ${clock(t + 2)}\n${label} ${i}`);
  return out.join('\n\n') + '\n';
};

describe('film discs in one archive', () => {
  it('finds CD1/CD2, disc, part and 1of2 sets', () => {
    expect(discSet(['Inception.2010.CD2.srt', 'Inception.2010.CD1.srt'])).toEqual(['Inception.2010.CD1.srt', 'Inception.2010.CD2.srt']);
    expect(discSet(['Film - Disc 1.srt', 'Film - Disc 2.srt', 'readme.srt'])).toEqual(['Film - Disc 1.srt', 'Film - Disc 2.srt']);
    expect(discSet(['film.part1.srt', 'film.part2.srt'])).toEqual(['film.part1.srt', 'film.part2.srt']);
    expect(discSet(['Film 1of2.srt', 'Film 2of2.srt'])).toEqual(['Film 1of2.srt', 'Film 2of2.srt']);
  });
  it('does not guess: one disc, a gap in the numbers, two releases or two sets', () => {
    expect(discSet(['Film.CD1.srt'])).toBeUndefined();
    expect(discSet(['Film.CD1.srt', 'Film.CD3.srt'])).toBeUndefined();
    expect(discSet(['A.CD1.srt', 'A.CD2.srt', 'B.CD1.srt', 'B.CD2.srt'])).toBeUndefined();
    expect(discSet(['Film.2010.1080p.srt', 'Film.2010.720p.srt'])).toBeUndefined();
  });

  it('joins the discs: the second one moved after the first, lines numbered again', async () => {
    const zip = zipSync({ 'Inception.CD1.srt': strToU8(track(5, 4500, 'one')), 'Inception.CD2.srt': strToU8(track(3, 3900, 'two')) });
    const text = await extractSubtitle(zip, { language: 'ar' });
    const times = parseTimeline(text), one = parseTimeline(track(5, 4500, 'one')), two = parseTimeline(track(3, 3900, 'two'));
    expect(times.length).toBe(one.length + two.length);
    const shift = one.at(-1)! + 2 + 1; // CD1's last line ends 2 s after it starts, then a 1 s gap
    expect(times[one.length - 1]).toBe(one.at(-1));
    expect(times[one.length]).toBe(shift + 3);
    expect(times.at(-1)).toBeCloseTo(shift + two.at(-1)!, 3);
    expect(text).toMatch(/^1\n00:00:05,000 --> 00:00:07,000\none 1\n/);
    expect(text).toContain(`\n${one.length + 1}\n01:14:11,000 --> 01:14:13,000\ntwo 1\n`);
  });

  it('keeps a disc that goes on from the first one as it is', () => {
    const joined = joinDiscs([track(5, 3000, 'one'), track(3100, 6000, 'two')])!;
    expect(parseTimeline(joined).at(-1)).toBe(parseTimeline(track(3100, 6000, 'two')).at(-1));
  });

  it('never joins two whole films called Part 1 and Part 2', async () => {
    const zip = zipSync({ 'Film Part 1.srt': strToU8(track(5, 8400, 'one')), 'Film Part 2.srt': strToU8(track(5, 8000, 'two')) });
    const text = await extractSubtitle(zip, { language: 'ar' });
    expect(text).toContain('one 1');
    expect(text).not.toContain('two 1');
  });

  it('prefers one whole file of about the same size over the discs', async () => {
    const whole = track(5, 8400, 'whole');
    const zip = zipSync({ 'Film.CD1.srt': strToU8(track(5, 4500, 'one')), 'Film.CD2.srt': strToU8(track(3, 3900, 'two')), 'Film.srt': strToU8(whole) });
    expect(await extractSubtitle(zip, { language: 'ar' })).toBe(whole);
  });

  it('leaves episodes alone (a pack pick never joins)', async () => {
    const zip = zipSync({ 'Show.S01E01.part1.srt': strToU8(track(5, 1500, 'one')), 'Show.S01E02.part2.srt': strToU8(track(5, 1500, 'two')) });
    expect(await extractSubtitle(zip, { season: 1, episode: 2 })).toContain('two 1');
  });
});

describe('OpenSubtitles uploads on several discs', () => {
  it('one row per film for cd_number 1..n, one row per file otherwise', () => {
    const cd = [{ file_id: 2, cd_number: 2 }, { file_id: 1, cd_number: 1 }];
    expect(openSubtitlesParts(cd, false)).toEqual([[{ file_id: 1, cd_number: 1 }, { file_id: 2, cd_number: 2 }]]);
    expect(openSubtitlesParts(cd, true)).toHaveLength(2);
    expect(openSubtitlesParts([{ file_id: 1, cd_number: 1 }], false)).toEqual([[{ file_id: 1, cd_number: 1 }]]);
    expect(openSubtitlesParts([{ file_id: 1, cd_number: 1 }, { file_id: 2, cd_number: 1 }], false)).toHaveLength(2);
    expect(openSubtitlesParts([{ file_id: 1 }, { file_id: 2 }], false)).toHaveLength(2);
  });
});
