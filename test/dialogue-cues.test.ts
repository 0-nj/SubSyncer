import { describe, it, expect } from 'vitest';
import { dialogueCues } from '../src/video-sync/mkvcues.js';

const line = (start: number, length = 2000) => ({ start, end: start + length, text: '' });
/** Dialogue every 4 s, never overlapping. */
const dialogue = (count: number, from = 0) => Array.from({ length: count }, (_, i) => line(from + i * 4000));

describe('dialogueCues', () => {
  it('keeps an ordinary dialogue track whole', () => {
    const cues = dialogue(200);
    expect(dialogueCues(cues)).toEqual(cues);
  });

  it('drops karaoke syllables, held signs and stacked lines from an anime track', () => {
    const talk = dialogue(200, 120_000);
    // Opening song: romaji and translation on screen together, plus one karaoke syllable per 200 ms.
    const song = Array.from({ length: 30 }, (_, i) => [line(i * 3000, 3000), line(i * 3000, 3000), ...Array.from({ length: 15 }, (_, k) => line(i * 3000 + k * 200, 200))]).flat();
    const signs = [line(130_000, 15_000), line(200_500, 3000), line(200_500, 3000)];
    const kept = dialogueCues([...song, ...talk, ...signs]);
    expect(kept.every(c => c.start >= 120_000)).toBe(true);
    expect(kept.some(c => c.end - c.start > 10_000)).toBe(false);
    expect(kept.length).toBeGreaterThan(190);
  });

  it('keeps the dialogue around a sign held for minutes', () => {
    const talk = dialogue(300);                                     // 20 minutes of lines every 4 s
    const sign = line(60_000, 540_000);                             // on screen from 1:00 to 10:00
    const extra = line(61_000, 2000);                               // one line overlapping the sign's start
    const kept = dialogueCues([...talk, sign, extra]);
    expect(kept.some(c => c.end - c.start > 10_000)).toBe(false);
    expect(kept.filter(c => c.start >= 60_000 && c.start < 600_000).length).toBeGreaterThanOrEqual(135);
  });

  it('leaves a track alone when the filter would remove most of it', () => {
    const stacked = Array.from({ length: 100 }, (_, i) => [line(i * 4000), line(i * 4000), line(i * 4000)]).flat();
    expect(dialogueCues(stacked)).toEqual(stacked);
  });
});
