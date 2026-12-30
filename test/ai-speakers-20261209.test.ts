// 2026-12-09 follow-up: speaker map, conversation flips, second hint file, title check.
import { describe, expect, it } from 'vitest';
import { conversationFlips, titleProblems, arabicProblems } from '../src/ai/arabic-qa.js';
import { cardSpeakers, parseShowCard } from '../src/ai/show-card.js';
import { translateBatch } from '../src/ai/provider.js';
import { pickOracle } from '../src/ai/oracle.js';
import type { AICue } from '../src/ai/subtitles.js';

const cue = (id: number, startSeconds: number, text: string, length = 2): AICue => ({ id, start: startSeconds * 1000, end: (startSeconds + length) * 1000, text });
const orText = (content: string) => Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
const config = { provider: 'openrouter' as const, apiKey: 'k', model: 'test/speaker-model', sourceLanguage: 'en', targetLanguage: 'ar' };

describe('conversation flips', () => {
  const lines = [cue(1, 0, 'Did you plant it?', 1.5), cue(2, 2, 'No.', 1), cue(3, 3.5, 'You did.', 1), cue(4, 20, 'Later.', 1)];
  it('flags a line that is neither the same speaker again nor the reply', () => {
    const flips = conversationFlips(lines, new Map([[1, 'm>f'], [2, 'f>m'], [3, 'm>m'], [4, 'f>f']]));
    expect([...flips.keys()]).toEqual([3]);
    expect(flips.get(3)).toContain('m>f');
  });
  it('accepts replies, repeats, unknown genders and a pause', () => {
    expect(conversationFlips(lines, new Map([[1, 'm>f'], [2, 'f>m'], [3, 'm>f'], [4, 'm>m']])).size).toBe(0);
    expect(conversationFlips(lines, new Map([[1, 'm>f'], [2, '?>m'], [3, 'p>m']])).size).toBe(0);
  });
});

describe('on-screen text is dialogue', () => {
  it('does not accept an sdh skip for a plain sentence', async () => {
    const { plainSentenceCue } = await import('../src/ai/provider.js');
    expect(plainSentenceCue('No evidence of the dog\nknown as Moppel in the apartment')).toBe(true);
    expect(plainSentenceCue('[door slams]')).toBe(false);
    expect(plainSentenceCue('HORN BLARES')).toBe(false);
    expect(plainSentenceCue('Swan Lake\nby Tchaikovsky')).toBe(false);
    expect(plainSentenceCue('MARTHA: (on tape) we have to go now')).toBe(false);
    const bodies: any[] = [];
    const fetcher = (async (_u: string, init: RequestInit) => { const body = JSON.parse(String(init.body)); bodies.push(body);
      return orText(JSON.stringify({ translations: bodies.length === 1 ? [{ id: 1, text: '', skip: 'sdh' }] : [{ id: 1, text: 'لا دليل على وجود الكلب' }] })); }) as unknown as typeof fetch;
    const out = await translateBatch([cue(1, 1, 'No evidence of the dog known as Moppel.')], config, { fetch: fetcher, sleep: async () => {} });
    expect(out).toEqual(['لا دليل على وجود الكلب']);
    expect(bodies[0].messages[0].content).toContain('it is never "sdh"');
  });
});

describe('title words', () => {
  it('wants آنسة for "Miss Name"', () => {
    expect(titleProblems('Miss Akhmedova?', 'آنية أحمدوفا؟')).toHaveLength(1);
    expect(titleProblems('Miss Akhmedova?', 'آنسة أحمدوفا؟')).toEqual([]);
    expect(titleProblems('I miss you.', 'أفتقدك')).toEqual([]);
    expect(arabicProblems('Mr. Bauman is here.', 'باومان هنا')).toEqual([expect.stringContaining('السيد')]);
  });
});

describe('speaker map', () => {
  const card = parseShowCard(JSON.stringify({ characters: [{ name: 'Martha', gender: 'f', sure: 'high' }, { name: 'Aaron', gender: 'm', sure: 'high' }, { name: 'Voice', gender: 'm', sure: 'low' }],
    speakers: '259:1>2; 260:2>1;261:1>g;262:0>3;263:2>2;264:9>1;265:?>1;bad' }))!;
  it('reads "id:S>A" and drops impossible rows', () => {
    expect([...card.speakers!.entries()]).toEqual([[259, [1, 2]], [260, [2, 1]], [261, [1, -1]], [262, [0, 3]], [265, [-2, 1]]]);
    expect(cardSpeakers(card, new Set([265])).get(265)).toBe('unknown → Martha (f)');
  });
  it('marks a line said to exactly two people, and drops three or a pair that cannot be', () => {
    const pair = parseShowCard(JSON.stringify({ characters: [{ name: 'Eren', gender: 'm', sure: 'high' }, { name: 'Mikasa', gender: 'f', sure: 'high' }, { name: 'Hannes', gender: 'm', sure: 'high' }], speakers: '1:3>1+2;2:3>1+1;3:1>1+2;4:3>1+9;5:3>1+2+3;6:3>1' }))!;
    expect([...pair.speakers!.entries()]).toEqual([[1, [3, 1, 2]], [6, [3, 1]]]);
    expect(cardSpeakers(pair, new Set([1])).get(1)).toBe('Hannes (m) → two people: Eren (m) and Mikasa (f)');
  });
  it('writes each line\'s "who" with sure genders only', () => {
    const who = cardSpeakers(card, new Set([259, 261, 262]));
    expect(who.get(259)).toBe('Martha (f) → Aaron (m)');
    expect(who.get(261)).toBe('Martha (f) → a group');
    expect(who.get(262)).toBe('someone else → Voice');
    expect(who.has(260)).toBe(false);
  });
  it('sends who with the cue and explains it in the prompt', async () => {
    let body: any;
    const fetcher = (async (_u: string, init: RequestInit) => { body = JSON.parse(String(init.body)); return orText(JSON.stringify({ translations: [{ id: 1, text: 'آسفة' }] })); }) as unknown as typeof fetch;
    await translateBatch([{ ...cue(1, 1, "I'm sorry."), who: 'Martha (f) → Aaron (m)' }], config, { fetch: fetcher, sleep: async () => {} });
    const input = JSON.parse(body.messages[1].content);
    expect(input.cues[0]).toMatchObject({ who: 'Martha (f) → Aaron (m)' });
    expect(body.messages[0].content).toContain('may carry "who"');
    expect(body.messages[0].content).toContain('never add to a line a word');
  });
});

describe('second hint file', () => {
  const source = Array.from({ length: 40 }, (_, i) => cue(i + 1, i * 4, i % 2 ? 'Are you ready?' : 'Did you see it?'));
  it('fills lines the first file has no hint for from the next one that lines up', () => {
    const ru = source.map((c, i) => ({ ...c, text: i % 2 ? 'Ты готова?' : 'Шум.' })).filter((_, i) => i % 4 !== 1);
    const hr = source.map((c, i) => ({ ...c, text: i % 2 ? 'Jesi li spremna?' : 'Jesi li vidjela?' }));
    const picked = pickOracle(source, [{ language: 'ru', subtitle: JSON.stringify(ru) }, { language: 'hr', subtitle: JSON.stringify(hr) }], t => JSON.parse(t))!;
    expect(picked.used).toEqual(['ru', 'hr']);
    expect(picked.hints.get(4)).toBe('Ты готова?');
    expect(picked.hints.get(2)).toBe('Jesi li spremna?');
  });
});
