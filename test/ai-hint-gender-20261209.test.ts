// 2026-12-09 cost follow-up: hint verb forms checked by rule, repairs with nearby lines only, flips only logged.
import { describe, expect, it } from 'vitest';
import { hintGender } from '../src/ai/hint-gender.js';
import { arabicProblems, hintProblems } from '../src/ai/arabic-qa.js';
import { translateBatch } from '../src/ai/provider.js';
import type { AICue } from '../src/ai/subtitles.js';

const cue = (id: number, startSeconds: number, text: string, hint?: string): AICue => ({ id, start: startSeconds * 1000, end: (startSeconds + 1) * 1000, text, ...(hint ? { hint } : {}) });
const orText = (content: string) => Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
const config = { provider: 'openrouter' as const, apiKey: 'k', model: 'test/hint-model', sourceLanguage: 'en', targetLanguage: 'ar' };

describe('hint gender', () => {
  it('reads only forms that cannot mean anything else', () => {
    const cases: Array<[string, object]> = [
      ['אתה יודע את זה?', { addressee: 'm' }], ['את יודעת מה?', { addressee: 'f' }], ['ראיתי את הבית', {}], ['שאתה בא', { addressee: 'm' }],
      ['Zrobiłeś to?', { addressee: 'm' }], ['Zrobiłaś to.', { addressee: 'f' }], ['Byłem tam', { speaker: 'm' }], ['Byłam tam', { speaker: 'f' }],
      ['Ты знала об этом?', { addressee: 'f' }], ['Я уже знал.', { speaker: 'm' }], ['Ти зробив це', { addressee: 'm' }], ['Я була там', { speaker: 'f' }],
      ['Rekao si mi.', { addressee: 'm' }], ['Rekla sam ti.', { speaker: 'f' }], ['Udělala jsem to.', { speaker: 'f' }],
      // Czech "si" is "for oneself": no addressee
      ['Koupil si auto.', {}],
      // two speakers, or both genders for one side: nothing
      ['- Zrobiłeś?\n- Zrobiłam.', {}], ['Zrobiłeś? Zrobiłaś?', {}], ['Hello there', {}], [' ', {}],
    ];
    for (const [hint, want] of cases) expect(hintGender(hint), hint).toEqual(want);
  });
  it('flags a "g" or a "you" the hint contradicts', () => {
    expect(hintProblems('You knew.', 'كنتِ تعرفين', 'Wiedziałeś.', 'm>f')).toEqual([expect.stringContaining('addressed is a man')]);
    expect(hintProblems('I was there.', 'كنت هناك', 'Byłam tam.', 'm>m')).toEqual([expect.stringContaining('speaker is a woman')]);
    expect(hintProblems('You knew.', 'كنتَ تعرف', 'Ты знала.', undefined)).toEqual([expect.stringContaining('written for a man')]);
    expect(hintProblems('You knew.', 'كنتَ تعرف', 'Ты знал.', 'f>m')).toEqual([]);
    expect(hintProblems('- You knew?\n- Yes.', 'كنتِ تعرفين', 'Wiedziałeś?', 'm>f')).toEqual([]);
    // through arabicProblems, once per line
    expect(arabicProblems('You knew.', 'كنتِ تعرفين', { gender: 'm>f', hint: 'אתה יודע.' })).toHaveLength(1);
  });
});

describe('repairs', () => {
  it('sends a hint contradiction back with five lines either side, and never a flip alone', async () => {
    const cues = Array.from({ length: 30 }, (_, i) => cue(i + 1, i * 1.2, `Line number ${i + 1}, said here.`, i === 19 ? 'אתה יודע.' : undefined));
    const bodies: any[] = [];
    const fetcher = (async (_u: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)); bodies.push(body);
      const input = JSON.parse(body.messages[1].content);
      // every line alternates m>f / m>m: flips everywhere, which no longer ask for a repair
      return orText(JSON.stringify({ translations: input.cues.map((c: any) => ({ id: c.id, text: c.id === 20 && bodies.length === 1 ? 'أنتِ تعرفين' : 'السطر هنا', g: c.id === 20 ? (bodies.length === 1 ? 'm>f' : 'm>m') : c.id % 2 ? 'm>f' : 'm>m' })) }));
    }) as unknown as typeof fetch;
    const out = await translateBatch(cues, config, { fetch: fetcher, sleep: async () => {}, quality: { terms: [] } });
    expect(bodies).toHaveLength(2);
    const repair = JSON.parse(bodies[1].messages[1].content);
    expect(repair.cues.map((c: any) => c.id)).toEqual([20]);
    expect(repair.sourceContext.map((c: any) => c.id)).toEqual([15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25]);
    expect(repair.fix[0].problem).toContain('hint');
    expect(out[19]).toBe('السطر هنا');
  });
});
