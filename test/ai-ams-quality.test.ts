import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AITranslationService } from '../src/ai/service.js';
import { translateBatch } from '../src/ai/provider.js';
import { arabicProblems, balanceLines, persianLetters } from '../src/ai/arabic-qa.js';
import { forbiddenUsed, termPacksFor, termsFor, termsInCues } from '../src/ai/terms/genre-terms.js';
import { oracleAlignment, oracleHints, oracleOffset } from '../src/ai/oracle.js';
import { learnNames, nameWords, namesIn, ShowNames } from '../src/ai/names.js';
import { formatArabic } from '../src/shift/arabic.js';
import type { AICue } from '../src/ai/subtitles.js';

const orAnswer = (rows: Array<{ id: number; text: string }>) => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ translations: rows }) } }] });
const config = { provider: 'openrouter' as const, apiKey: 'k', model: 'test/model', sourceLanguage: 'en', targetLanguage: 'ar' };
/** AICue times are milliseconds; `start` here is seconds. */
const cue = (id: number, start: number, text: string): AICue => ({ id, start: start * 1000, end: (start + 2) * 1000, text });

describe('1. Persian letters', () => {
  it('writes Arabic kaf and yeh, alef maqsura on common words, Arabic digits', () => {
    expect(persianLetters('اترکني وشأني')).toBe('اتركني وشأني');
    expect(persianLetters('علی الطاولة فی البیت')).toBe('على الطاولة في البيت');
    expect(persianLetters('۳ أيام')).toBe('٣ أيام');
    expect(persianLetters('لا شيء')).toBe('لا شيء');
  });
  it('applies to AI files when they are served', () => {
    expect(formatArabic('1\n00:00:01,000 --> 00:00:02,000\nاترکني\n', { genderMarks: true, diacritics: true })).toContain('اتركني');
  });
});

describe('2. genre term packs', () => {
  it('picks packs by genre and era', () => {
    expect(termPacksFor({ genres: ['Crime', 'Drama'], year: 2015 })).toEqual(['general', 'legal_medical', 'police_crime', 'street_slang', 'modern_slang']);
    const old = termPacksFor({ genres: ['Crime'], year: 1950 });
    expect(old).toContain('old_hollywood'); expect(old).not.toContain('street_slang');
    expect(termPacksFor({ genres: ['Animation', 'Crime'], anime: true })).toEqual(['general', 'legal_medical', 'anime']);
  });
  it('finds terms in a batch, honours "unless", and spots a word-for-word rendering', () => {
    const terms = termsFor(termPacksFor({ genres: ['Crime'], year: 2015 }));
    const found = termsInCues(terms, [{ id: 1, text: 'We are on a stakeout tonight.' }, { id: 2, text: 'Roger that.' }]);
    expect(found.map(f => f.term.term)).toEqual(expect.arrayContaining(['stakeout', 'roger that']));
    expect(termsInCues(terms, [{ id: 1, text: 'Get under cover of the blanket.' }]).map(f => f.term.term)).not.toContain('undercover');
    const stakeout = found.find(f => f.term.term === 'stakeout')!.term;
    expect(forbiddenUsed(stakeout, 'نحن في ستيك الليلة')).toEqual(['ستيك']);
    expect(forbiddenUsed(stakeout, 'نحن في مراقبة سرية الليلة')).toEqual([]);
  });
  it('puts only the batch’s terms in the prompt', async () => {
    let input: any;
    const fetcher = (async (_u: string, init: RequestInit) => { input = JSON.parse(JSON.parse(String(init.body)).messages[1].content); return orAnswer([{ id: 1, text: 'نحن في مراقبة سرية' }]); }) as unknown as typeof fetch;
    const service = new AITranslationService({ cacheDir: await mkdtemp(join(tmpdir(), 'ams-terms-')), fetch: fetcher, sleep: async () => {} });
    await service.translate({ subtitle: '1\n00:00:01,000 --> 00:00:02,000\nWe are on a stakeout.\n', config, scope: 's', titleFacts: { genres: ['Crime'], year: 2015 } });
    expect(input.context.terms.join(' ')).toMatch(/^stakeout: .*مراقبة سرية.*not: .*ستيك/);
  });
});

describe('3. Arabic checks and the repair pass', () => {
  it('names each kind of problem', () => {
    expect(arabicProblems('Because I want to.', 'عشان أريد ذلك')[0]).toMatch(/colloquial/);
    expect(arabicProblems('Because I want to.', 'عشان أريد ذلك', { dialect: true })).toEqual([]);
    expect(arabicProblems('He killed him.', 'قام بقتله')[0]).toMatch(/translationese/);
    expect(arabicProblems('He was killed.', 'تم قتله')[0]).toMatch(/translationese/);
    expect(arabicProblems('Two days.', '2 أيام')[0]).toMatch(/dual/);
    expect(arabicProblems('Come here, you two.', 'تعالوا إلى هنا')[0]).toMatch(/dual/);
    expect(arabicProblems('Come here, you two.', 'تعاليا إلى هنا أنتما')).toEqual([]);
    expect(arabicProblems('Okay, fine.', 'حسناً، fine')[0]).toMatch(/English word "fine"/);
    expect(arabicProblems('Hello there my friend', 'ترجمة Hello there my friend')).toEqual([]);
    expect(arabicProblems('Hi', 'Hi')).toEqual([]);
  });
  it('re-asks only the flagged lines once and keeps a line only when the answer is better', async () => {
    const bodies: any[] = [];
    const answers = [
      [{ id: 1, text: 'عشان أريد ذلك' }, { id: 2, text: 'تم قتله' }, { id: 3, text: 'مرحباً' }],
      [{ id: 1, text: 'لأنني أريد ذلك' }, { id: 2, text: 'تم قتله بالأمس' }],
    ];
    const fetcher = (async (_u: string, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); return orAnswer(answers[bodies.length - 1]!); }) as unknown as typeof fetch;
    const out = await translateBatch([cue(1, 1, 'Because I want to.'), cue(2, 3, 'He was killed.'), cue(3, 5, 'Hello.')], config, { fetch: fetcher, sleep: async () => {}, quality: { terms: [] } });
    expect(bodies).toHaveLength(2);
    const repair = JSON.parse(bodies[1].messages[1].content);
    expect(repair.cues.map((c: any) => c.id)).toEqual([1, 2]);
    expect(repair.fix[0]).toMatchObject({ id: 1, previous: 'عشان أريد ذلك' });
    expect(bodies[1].messages[0].content).toContain('fix that problem');
    expect(out).toEqual(['لأنني أريد ذلك', 'تم قتله', 'مرحباً']);
  });
  it('makes no extra call for clean lines or other languages', async () => {
    let calls = 0;
    const fetcher = (async () => { calls++; return orAnswer([{ id: 1, text: 'عشان' }]); }) as unknown as typeof fetch;
    await translateBatch([cue(1, 1, 'Because.')], { ...config, dialect: 'eg' }, { fetch: fetcher, sleep: async () => {}, quality: { terms: [] } });
    await translateBatch([cue(1, 1, 'Because.')], config, { fetch: fetcher, sleep: async () => {} });
    expect(calls).toBe(2);
  });
});

describe('4. second-language hints', () => {
  const source = Array.from({ length: 40 }, (_, i) => cue(i + 1, i * 4, i % 2 ? 'Are you ready?' : 'The car is outside.'));
  const oracle = Array.from({ length: 40 }, (_, i) => cue(i + 1, i * 4 - 2, i % 2 ? '¿Estás lista?' : 'El coche está fuera.'));
  it('finds the offset between releases and hints only lines with "you" or "I"', () => {
    expect(oracleOffset(source, oracle)).toBe(2000);
    const hints = oracleHints(source, oracle);
    expect(hints.get(2)).toBe('¿Estás lista?');
    expect(hints.has(1)).toBe(false);
  });
  // An hour of cues with uneven gaps (milliseconds), like a real film.
  const long = (() => { let t = 5000; return Array.from({ length: 900 }, (_, i) => { const c: AICue = { id: i + 1, start: t, end: t + 1500, text: i % 2 ? 'Are you ready?' : 'The car is outside.' }; t += 2000 + (i * 7919) % 3000; return c; }); })();
  const helperAt = (ratio: number, offset: number) => long.map(c => ({ ...c, start: (c.start - offset) / ratio, end: (c.end - offset) / ratio, text: c.id % 2 ? 'El coche está fuera.' : '¿Estás lista?' }));
  it('matches a helper at another frame rate (25 fps against a 23.976 source)', () => {
    const ratio = 25 / (24000 / 1001), helper = helperAt(ratio, 3000);
    // one offset alone cannot follow the drift (2.5 minutes an hour): at most a few chance hits line up
    expect(oracleOffset(long, helper)).not.toBe(3000);
    const aligned = oracleAlignment(long, helper)!;
    expect(aligned.ratio).toBeCloseTo(ratio, 4);
    expect(Math.abs(aligned.offset - 3000)).toBeLessThanOrEqual(250);
    const hints = oracleHints(long, helper);
    expect(hints.size).toBe(450);
    expect(hints.get(900)).toBe('¿Estás lista?');
    // and the other way round: a 23.976 helper on a 25 fps source
    const back = oracleAlignment(long, helperAt(1 / ratio, -1500))!;
    expect(back.ratio).toBeCloseTo(1 / ratio, 4);
  });
  it('keeps the same speed for a helper that is only offset', () => {
    expect(oracleAlignment(long, helperAt(1, -2000))).toEqual({ ratio: 1, offset: -2000 });
    expect(oracleAlignment(source, oracle)).toEqual({ ratio: 1, offset: 2000 });
    expect(oracleHints(long, helperAt(1, -2000)).size).toBe(450);
  });
  it('gives nothing for a file that does not line up', () => {
    const random = Array.from({ length: 40 }, (_, i) => cue(i + 1, (i * 37) % 160 + 0.13 * i, 'x'));
    expect(oracleHints(source, random).size).toBe(0);
  });
  it('sends the hint with its cue', async () => {
    let input: any;
    const fetcher = (async (_u: string, init: RequestInit) => { input = JSON.parse(JSON.parse(String(init.body)).messages[1].content); return orAnswer(input.cues.map((c: any) => ({ id: c.id, text: 'جاهزة؟' }))); }) as unknown as typeof fetch;
    const service = new AITranslationService({ cacheDir: await mkdtemp(join(tmpdir(), 'ams-oracle-')), fetch: fetcher, sleep: async () => {} });
    const srt = (cues: AICue[]) => cues.map(c => `${c.id}\n00:${String(Math.floor(c.start / 60)).padStart(2, '0')}:${String(c.start % 60).padStart(2, '0')},000 --> 00:${String(Math.floor((c.start + 2) / 60)).padStart(2, '0')}:${String((c.start + 2) % 60).padStart(2, '0')},000\n${c.text}`).join('\n\n') + '\n';
    const seconds = (c: AICue) => ({ ...c, start: c.start / 1000 });
    await service.translate({ subtitle: srt(source.slice(0, 20).map(seconds)), config, scope: 's', oracle: { language: 'es', subtitle: srt(oracle.slice(0, 20).map(c => ({ ...seconds(c), start: c.start / 1000 + 2 }))) } });
    expect(input.cues.find((c: any) => c.id === 2).hint).toBe('¿Estás lista?');
    expect(input.cues.find((c: any) => c.id === 1).hint).toBeUndefined();
  });
});

describe('5. line length', () => {
  it('splits a long line in two, bottom longer, never after a preposition', () => {
    const out = balanceLines('لا أظن أن أمامنا خياراً آخر في هذه المدينة الكبيرة اليوم');
    const [top, bottom] = out.split('\n');
    expect(bottom!.length).toBeGreaterThanOrEqual(top!.length - 4);
    expect(top!.trim().endsWith(' في')).toBe(false);
    expect(Math.max(top!.length, bottom!.length)).toBeLessThanOrEqual(42);
  });
  it('leaves short lines, two speakers and styled lines alone', () => {
    expect(balanceLines('مرحباً')).toBe('مرحباً');
    const two = '- لا أظن أن أمامنا خياراً آخر في هذه المدينة\n- ولا أنا أظن ذلك أبداً يا صديقي العزيز جداً';
    expect(balanceLines(two)).toBe(two);
    expect(balanceLines('<i>لا أظن أن أمامنا خياراً آخر في هذه المدينة الكبيرة اليوم</i>')).toContain('<i>');
  });
});

describe('6. names across episodes', () => {
  it('learns the spelling used in the lines that name a character', () => {
    const words = nameWords('Walter White (m), Skyler White (f)');
    expect(words).toEqual(['Walter', 'White', 'Skyler']);
    const source = [cue(1, 1, 'Walter, come here.'), cue(2, 3, 'Where is Walter?'), cue(3, 5, 'I love you.'), cue(4, 7, 'Skyler!'), cue(5, 9, 'Not now, Skyler.')];
    const learned = learnNames(words, source, ['والتر، تعال إلى هنا', 'أين والتر؟', 'أحبك', 'سكايلر!', 'ليس الآن يا سكايلر']);
    expect(learned).toEqual({ Walter: 'والتر', Skyler: 'سكايلر' });
  });
  it('remembers per show and language, first spelling wins, and hands them to the next episode', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ams-names-')), store = new ShowNames(dir);
    store.remember('tt1', 'ar', { Walter: 'والتر' }); store.remember('tt1', 'ar', { Walter: 'وولتر', Jesse: 'جيسي' });
    expect(store.get('tt1', 'ar')).toEqual({ Walter: 'والتر', Jesse: 'جيسي' });
    expect(store.get('tt1', 'fr')).toEqual({});
    expect(namesIn(store.get('tt1', 'ar'), [{ text: 'Walter is here.' }])).toEqual(['Walter → والتر']);

    const inputs: any[] = [];
    const fetcher = (async (_u: string, init: RequestInit) => { const input = JSON.parse(JSON.parse(String(init.body)).messages[1].content); inputs.push(input); return orAnswer(input.cues.map((c: any) => ({ id: c.id, text: /Walter/.test(c.text) ? 'أين والتر؟' : 'حسناً' }))); }) as unknown as typeof fetch;
    const service = new AITranslationService({ cacheDir: await mkdtemp(join(tmpdir(), 'ams-show-')), fetch: fetcher, sleep: async () => {} });
    const episode = (n: number) => `1\n00:00:01,000 --> 00:00:02,000\nWhere is Walter?\n\n2\n00:00:03,000 --> 00:00:04,000\nWalter left. (${n})\n\n3\n00:00:05,000 --> 00:00:06,000\nOkay.\n`;
    await service.translate({ subtitle: episode(1), config, scope: 's', characters: 'Walter White (m), Skyler White (f)', metadata: { mediaId: 'tt9:1:1', mediaType: 'series' } });
    expect(inputs[0].context.names).toBeUndefined();
    await service.translate({ subtitle: episode(2), config, scope: 's', characters: 'Walter White (m), Skyler White (f)', metadata: { mediaId: 'tt9:1:2', mediaType: 'series' } });
    expect(inputs.at(-1).context.names).toEqual(['Walter → والتر']);
  });
});

describe('7. prompt rules', () => {
  const promptFor = async (extra: Record<string, unknown> = {}) => {
    let prompt = '';
    const fetcher = (async (_u: string, init: RequestInit) => { prompt = JSON.parse(String(init.body)).messages[0].content; return orAnswer([{ id: 1, text: 'مرحباً' }]); }) as unknown as typeof fetch;
    await translateBatch([cue(1, 1, 'Hello.')], { ...config, ...extra }, { fetch: fetcher, sleep: async () => {} });
    return prompt;
  };
  it('Fusha gets number agreement and hamzat al-wasl; every Arabic prompt gets terms, names, hints and the reveal rule', async () => {
    const fusha = await promptFor();
    expect(fusha).toContain('3–10 take the opposite gender');
    expect(fusha).toContain('hamzat al-wasl');
    for (const line of ['context.terms', 'context.names', '"hint"', 'key word or reveal']) expect(fusha).toContain(line);
    const saudi = await promptFor({ dialect: 'sa' });
    expect(saudi).not.toContain('hamzat al-wasl');
    expect(saudi).toContain('key word or reveal');
    expect(await promptFor({ targetLanguage: 'fr' })).not.toContain('context.terms');
  });
});
