import { beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AdMemory, resetAdMemory, titleKey } from '../src/shift/ad-memory.js';
import { adScore, stripAds } from '../src/shift/ads.js';

/** A 2-hour file: opening line, filler dialogue, `mid` at 10:00, closing line at the end. */
function film(mid: string, words: string[] = []) {
  const cues = [`1\n00:00:40,000 --> 00:00:42,000\nStart ${words.join(' ')}.`, `2\n00:10:00,000 --> 00:10:03,000\n${mid}`];
  for (let i = 0; i < 20; i++) cues.push(`${i + 3}\n00:${String(20 + i).padStart(2, '0')}:00,000 --> 00:${String(20 + i).padStart(2, '0')}:02,000\nThank you, my friend.`);
  cues.push(`30\n02:00:00,000 --> 02:00:02,000\nEnd.`);
  return cues.join('\n\n') + '\n';
}
/** Teach the memory n unrelated titles (each with its own vocabulary) holding `line` at the edge. */
function teach(memory: AdMemory, line: string, titles: number, offset = 0) {
  for (let i = 0; i < titles; i++) {
    const own = [`word${offset + i}a`, `word${offset + i}b`];
    memory.learn(`tt${1000 + offset + i}:1:${i}`, [line, 'Thank you, my friend.', ...own], [line, 'Thank you, my friend.']);
  }
}

describe('titleKey', () => {
  it('puts every episode of a show under one title', () => {
    expect(titleKey('tt0944947:3:9')).toBe('tt0944947');
    expect(titleKey('kitsu:12:748')).toBe('kitsu:12');
    expect(titleKey('tmdb:1399')).toBe('tmdb:1399');
  });
});

describe('learned boilerplate', () => {
  let memory: AdMemory;
  beforeEach(() => { memory = resetAdMemory(); });

  it('learns a line with a rare word once it repeats across enough unrelated titles', () => {
    teach(memory, 'Tradução: IvanHalen', 4, 0);
    teach(memory, 'Unrelated line', 200, 100);
    expect(memory.learned('Tradução: IvanHalen')).toBe(false);
    teach(memory, 'Tradução: IvanHalen', 1, 500);
    expect(memory.learned('Tradução: IvanHalen')).toBe(true);
    expect(memory.learned('<b>TRADUÇÃO: IVANHALEN</b>')).toBe(true);
  });

  it('never learns common speech, however often it repeats', () => {
    teach(memory, 'Unrelated line', 300, 100);
    expect(memory.learned('Thank you, my friend.')).toBe(false);
  });

  it('needs enough titles overall before anything counts as rare', () => {
    teach(memory, 'منتديات الإقلاع', 6);
    expect(memory.learned('منتديات الإقلاع')).toBe(false);
  });

  it('counts episodes of one show as one title', () => {
    teach(memory, 'Unrelated line', 300, 100);
    for (let e = 1; e <= 20; e++) memory.learn(`tt42:1:${e}`, ['Nezuko!'], ['Nezuko!']);
    expect(memory.learned('Nezuko!')).toBe(false);
  });

  it('keeps what it learned across restarts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ad-memory-'));
    const first = new AdMemory(dir);
    teach(first, 'Unrelated line', 200, 100); teach(first, 'Legenda: The_Tozz', 6);
    first.save();
    expect(new AdMemory(dir).learned('Legenda: The_Tozz')).toBe(true);
  });

  it('removes a learned line mid-film only with one more sign, and lists it for the admin', () => {
    teach(memory, 'Unrelated line', 200, 100);
    teach(memory, 'Da7OoOM_MH and friends', 6);
    // learned (2) alone stays, but is listed
    expect(stripAds(film('Da7OoOM_MH and friends')).content).toContain('Da7OoOM_MH');
    expect(memory.suspectList().some(s => s.text === 'Da7OoOM_MH and friends' && !s.removed)).toBe(true);
    // learned + styling (2+1) goes
    expect(stripAds(film('<font color="#ff0">Da7OoOM_MH and friends</font>')).content).not.toContain('Da7OoOM_MH');
  });

  it('learns from pipeline downloads only (the learn option)', () => {
    stripAds(film('Legenda: X'));
    expect(memory.stats().lines).toBe(0);
    stripAds(film('Legenda: X'), { learn: 'tt7:1:1' });
    expect(memory.stats().titles).toBe(1);
  });
});

describe('ad score', () => {
  beforeEach(() => { resetAdMemory(); });
  it('adds up weak signs', () => {
    expect(adScore('@thetuunz // @Maubri84', { edge: true }).score).toBeGreaterThanOrEqual(3);
    expect(adScore('Visit www.example-subs.com', { edge: true }).score).toBeGreaterThanOrEqual(3);
    expect(adScore('|| Some Team ||', { edge: true, script: 'arabic' }).score).toBeGreaterThanOrEqual(3);
  });
  it('keeps speech that carries one sign', () => {
    expect(adScore("Yeah, it's phatballllz@hotmail.com.", { edge: false }).score).toBeLessThan(3);
    expect(adScore('- Check www.fbi.gov, it is there.', { edge: true }).score).toBeLessThan(3);
    expect(adScore('Did you see it on www.mysite.com?', { edge: true }).score).toBeLessThan(3);
    expect(adScore('OK', { edge: true, script: 'arabic' }).score).toBeLessThan(3);
  });
  it('removes a scored line at the edge and keeps the same line mid-film', () => {
    const edge = `1\n00:00:02,000 --> 00:00:04,000\nRelease group site: ourgroup.xyz\n\n2\n00:00:40,000 --> 00:00:42,000\nHello.\n\n3\n02:00:00,000 --> 02:00:02,000\nEnd.\n`;
    expect(stripAds(edge).content).not.toContain('ourgroup');
    expect(stripAds(film('Release group site: ourgroup.xyz')).content).toContain('ourgroup');
  });
});

describe('sound descriptions and recaps are never learned', () => {
  let memory: AdMemory;
  beforeEach(() => { memory = resetAdMemory(); });
  it('skips [..], (..), ♪ lines and recap openers but still learns bracketed credits', () => {
    const sounds = ['[ضحكة مكتومة]', '(PANTING)', '- [الهمهمات]', '[somber music playing]', '♪ music fades ♪', '"في الحلقات السابقة..."', 'Previously on Zorblax...'];
    for (const line of sounds) teach(memory, line, 12);
    teach(memory, 'Unrelated line', 200, 100);
    for (const line of sounds) expect(memory.learned(line), line).toBe(false);
    teach(memory, '[ Subtitles by Zorblaxteam ]', 6, 400);
    teach(memory, '***MrKosVas***', 6, 600);
    expect(memory.learned('[ Subtitles by Zorblaxteam ]')).toBe(true);
    expect(memory.learned('***MrKosVas***')).toBe(true);
  });
});

describe('admin block and allow', () => {
  let memory: AdMemory;
  beforeEach(() => { memory = resetAdMemory(); });
  it('removes a blocked line anywhere in the film and keeps an allowed one', () => {
    expect(stripAds(film('TheFmC')).content).toContain('TheFmC');
    memory.decide('<i>TheFmC</i>', 'block');
    expect(stripAds(film('TheFmC')).content).not.toContain('TheFmC');
    expect(adScore('‫thefmc', { edge: false }).reasons).toEqual(['blocked']);
    memory.decide('TheFmC', 'clear');
    expect(stripAds(film('TheFmC')).content).toContain('TheFmC');
  });
  it('an allowed line beats learned, AI and edge signs, and drops the AI flag', () => {
    memory.aiAd('HOSPITAL Team');
    expect(adScore('HOSPITAL Team', { edge: true }).score).toBeGreaterThanOrEqual(3);
    memory.decide('HOSPITAL Team', 'allow');
    expect(adScore('HOSPITAL Team', { edge: true })).toMatchObject({ score: 0, reasons: ['allowed'] });
    memory.decide('HOSPITAL Team', 'clear');
    expect(memory.aiFlagged('HOSPITAL Team')).toBe(false);
  });
  it('keeps decisions across restarts and lists them for the admin', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ad-memory-'));
    const first = new AdMemory(dir);
    first.decide('Extracted By:', 'block'); first.decide('EPISODE 1', 'allow');
    const again = new AdMemory(dir);
    expect(again.decision('extracted by:')).toBe('block');
    expect(again.decision('Episode 1')).toBe('allow');
    expect(again.manualList().map(m => m.decision).sort()).toEqual(['allow', 'block']);
    expect(again.stats()).toMatchObject({ blocked: 1, allowed: 1 });
  });
  it('refuses an empty line', () => {
    expect(memory.decide('  <i></i> ', 'block')).toBe(false);
  });
});
