// Fixes from the 2026-12-21 log review: Hebrew letters in Arabic AI subtitles, silent failures, TVsubtitles, no-source jobs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { arabicLettersOnly, arabicProblems, strayLetters } from '../src/ai/arabic-qa.js';
import { translateBatch } from '../src/ai/provider.js';
import { isSourceBusy, markSourceBusy } from '../src/ai/source-timing.js';
import { SharedSyncLibrary } from '../src/shared-sync.js';
import { _resetTvsubtitlesTls, tvsubtitlesTried } from '../src/tvsubtitles.js';
import type { AICue } from '../src/ai/subtitles.js';

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('letters of another alphabet in an Arabic line', () => {
  it('spells names over in Arabic letters', () => {
    expect(arabicLettersOnly('Robb Stark is here.', 'روب סטארק هنا')).toBe('روب ستارك هنا');
    expect(arabicLettersOnly('Dragonstone', 'דרגונסטון')).toBe('درغونستون');
    expect(arabicLettersOnly('Nora?', 'נורה؟')).toBe('نورا؟');
    expect(arabicLettersOnly('To Prague', 'إلى Прага'.replace('П', 'п'))).toBe('إلى براغا');
  });
  it('drops letters it cannot spell and vowel signs of other alphabets, and keeps tags', () => {
    expect(arabicLettersOnly('Why?!', 'لماذا؟!ຮ')).toBe('لماذا؟!');
    expect(arabicLettersOnly('Where is Bobby?', 'أين بּوبي؟')).toBe('أين بوبي؟');
    expect(arabicLettersOnly('Joo Ho-jin!', 'جو هو־جين!')).toBe('جو هو-جين!');
    expect(arabicLettersOnly('Loki', '<i>לוקי</i>')).toBe('<i>لوكي</i>');
  });
  it('leaves clean lines, quoted signs and lines with nothing readable left alone', () => {
    for (const text of ['مرحبا بك', 'هو يعمل في CIA', 'كَيْفَ حالك؟']) expect(arabicLettersOnly('Hello', text)).toBe(text);
    expect(arabicLettersOnly('The sign says 出口', 'اللافتة تقول 出口')).toBe('اللافتة تقول 出口');
    expect(arabicLettersOnly('Thank you', '谢谢')).toBe('谢谢');
    expect(strayLetters('Loki', 'لوكي')).toBeUndefined();
  });
  it('reports a line wholly in another alphabet too', () => {
    expect(arabicProblems('OK.', 'בסדר').join()).toMatch(/another alphabet/);
  });
});

describe('asking again for lines with letters of another alphabet', () => {
  const config = { provider: 'openrouter' as const, apiKey: 'k', model: 'test/letters-model', sourceLanguage: 'en', targetLanguage: 'ar' };
  const cues: AICue[] = [
    { id: 1, start: 0, end: 1500, text: 'Everything is fine.', hint: 'הכול בסדר.' },
    { id: 2, start: 2000, end: 3500, text: 'Go home.', hint: 'לך הביתה.' },
  ];
  const run = async (first: string, second: string, third: string) => {
    const asked: any[] = [], answers = [first, second, third];
    const fetcher = (async (_u: string, init: RequestInit) => {
      const input = JSON.parse(JSON.parse(String(init.body)).messages[1].content);asked.push(input);
      const text = answers[asked.length - 1] ?? 'كل شيء بخير';
      const rows = input.cues.map((c: any) => c.id === 1 ? { id: 1, src: 'Everything', text } : { id: 2, src: 'Go', text: 'اذهب إلى البيت' });
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ translations: rows }) } }] });
    }) as unknown as typeof fetch;
    return { asked, out: await translateBatch(cues, config, { fetch: fetcher, sleep: async () => {}, quality: { terms: [] } }) };
  };
  it('repairs the line without its hint, and asks once more when it still has them', async () => {
    const once = await run('كل شيء בסדר', 'كل شيء بخير', '');
    expect(once.out).toEqual(['كل شيء بخير', 'اذهب إلى البيت']);
    expect(once.asked).toHaveLength(2);
    expect(once.asked[0].cues[0].hint).toBe('הכול בסדר.');
    expect(once.asked[1].cues.map((c: any) => c.id)).toEqual([1]);
    expect(once.asked[1].cues[0].hint).toBeUndefined();
    const twice = await run('كل شيء בסדר', 'كل شيء בסדר', 'كل شيء بخير');
    expect(twice.out[0]).toBe('كل شيء بخير');
    expect(twice.asked).toHaveLength(3);
    expect(twice.asked[2].cues[0].hint).toBeUndefined();
  });
  it('stops after that extra request', async () => {
    const stuck = await run('كل شيء בסדר', 'كل شيء בסדר', 'كل شيء בסדר');
    expect(stuck.asked).toHaveLength(3);
    expect(stuck.out).toHaveLength(2);
  });
});

describe('TVsubtitles, slow and often unreachable', () => {
  beforeEach(() => _resetTvsubtitlesTls());
  const reset = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
  it('tries a dropped connection once more, but not a refusal', async () => {
    const dropped = vi.fn().mockRejectedValueOnce(reset()).mockResolvedValue('page');
    expect(await tvsubtitlesTried(dropped)).toBe('page');
    expect(dropped).toHaveBeenCalledTimes(2);
    const refused = vi.fn().mockRejectedValue(Error('HTTP 404'));
    await expect(tvsubtitlesTried(refused)).rejects.toThrow('404');
    expect(refused).toHaveBeenCalledOnce();
  });
  it('rests after four network failures in a row, then asks again', async () => {
    vi.useFakeTimers();const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const down = vi.fn(async () => { throw new DOMException('timed out', 'TimeoutError'); });
    for (let i = 0; i < 4; i++) await expect(tvsubtitlesTried(down)).rejects.toThrow('timed out');
    expect(warn.mock.calls.join()).toMatch(/tvsubtitles_resting/);
    await expect(tvsubtitlesTried(down)).rejects.toThrow(/resting/);
    expect(down).toHaveBeenCalledTimes(4);
    vi.advanceTimersByTime(3 * 60_000 + 1);
    expect(await tvsubtitlesTried(async () => 'back')).toBe('back');
  });
  it('does not rest for errors that are not the network', async () => {
    const missing = vi.fn(async () => { throw Error('HTTP 404'); });
    for (let i = 0; i < 6; i++) await expect(tvsubtitlesTried(missing)).rejects.toThrow('404');
    expect(missing).toHaveBeenCalledTimes(6);
  });
});

it('says which field kept an auto-synced subtitle out of the library', () => {
  const file = { owner: 'i', mediaId: 'tt123:1:1', mediaType: 'series' as const, videoHash: '1234567890abcdef', release: 'Show.S01E01.mkv', body: '1\n00:00:50,000 --> 00:00:52,000\nحوار تجريبي\n', agreement: 1, corrected: true };
  const library = new SharedSyncLibrary();
  expect(() => library.publish({ ...file, agreement: .3 })).toThrow('Invalid shared sync file: agreement 0.3');
  expect(() => library.publish({ ...file, agreement: undefined as any })).toThrow('agreement undefined');
  expect(() => library.publish({ ...file, videoHash: 'bad' })).toThrow('video hash');
  expect(() => library.publish({ ...file, mediaId: 'tt123' })).toThrow('media id');
});

it('marks a search that found nothing while a source was down', () => {
  expect(isSourceBusy(markSourceBusy(Error('none')))).toBe(true);
  expect(isSourceBusy(Error('none'))).toBe(false);
});
