import { beforeEach, describe, expect, it } from 'vitest';
import { AdMemory, isSoundOrRecap, normaliseLine, resetAdMemory } from '../src/shift/ad-memory.js';
import { adScore, stripAds } from '../src/shift/ads.js';

/** Teach the memory n unrelated titles holding `line` at the edge. */
function teach(memory: AdMemory, line: string, titles: number, offset = 0) {
  for (let i = 0; i < titles; i++) memory.learn(`tt${9000 + offset + i}`, [line, `own${offset + i}x`], [line]);
}

// Lines prod removed on 2026-12-05 that are speech, lyrics, sound tags or the show's own captions.
describe('prod 2026-12-05 false positives', () => {
  let memory: AdMemory;
  beforeEach(() => { memory = resetAdMemory(); });

  it('short speech is kept at the edge even when learned or flagged by an AI translator', () => {
    for (const line of ['Terima kasih.', '.תודה', 'ووو!', 'Now!']) teach(memory, line, 8);
    teach(memory, 'Unrelated line', 400, 100);
    memory.aiAd('Now!');
    for (const line of ['Terima kasih.', '.תודה', 'ووو!', 'Now!']) expect(adScore(line, { edge: true }).score, line).toBeLessThan(3);
  });

  it('a learned credit is still removed at the edge', () => {
    teach(memory, 'Obrada Titla: Fric53nja', 8);
    teach(memory, 'Unrelated line', 400, 100);
    expect(adScore('Obrada Titla: Fric53nja', { edge: true }).score).toBeGreaterThanOrEqual(3);
  });

  it('karaoke syllables, unclosed sound tags, lyrics with "by" and show captions are never learned', () => {
    for (const line of ['shi', 'tsu', '(GRAND ORCHESTRAL FANFARE', 'fanfare continues)', '♪ Stand by me ♪', 'Next Episode', 'To be continued...', 'Previously, on']) {
      expect(isSoundOrRecap(normaliseLine(line)), line).toBe(true);
    }
    // A credit in a song line or in brackets still counts.
    for (const line of ['♪ Subtitles by Zorblax ♪', '♪ Synced by Zorblax ♪', '(Ripped by Zorblax', 'TheFmC', 'OzOz']) {
      expect(isSoundOrRecap(normaliseLine(line)), line).toBe(false);
    }
  });

  it('keeps song lines marked with @@ and still removes an @@ signature', () => {
    const cues = ['@@ Long distance information @@', '@@ Give me Memphis Tennessee @@', '- @@ Operator @@', '@@ Give meJesus @@'];
    const song = ['1\n00:00:30,000 --> 00:00:32,000\nHello there.']
      .concat(cues.map((line, i) => `${i + 2}\n00:10:0${i},000 --> 00:10:0${i},900\n${line}`))
      .concat(['9\n01:40:00,000 --> 01:40:02,000\nThe end of it.']).join('\n\n') + '\n';
    const out = stripAds(song).content;
    for (const line of cues) expect(out).toContain(line);
    const signed = '1\n00:00:30,000 --> 00:00:32,000\nHello there.\n\n2\n00:10:00,000 --> 00:10:02,000\n@@ MrKosVas @@\n\n3\n01:40:00,000 --> 01:40:02,000\nThe end of it.\n';
    expect(stripAds(signed).content).not.toContain('MrKosVas');
  });
});
