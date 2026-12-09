// Fixes from the 2026-12-08 five-model Arabic comparison (Gemini 3.8 Flash, DeepSeek V4.1 Flash, GPT-6 Luna Pro,
// GLM 5.3 Flash, Claude Haiku 5.5 on one 660-line episode).
import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AI_PROMPT_VERSION, misplacedRow, sdhOnlyCue, soundOnlyCue, translateBatch } from '../src/ai/provider.js';
import { arabicProblems, castGenderWords, genderProblems } from '../src/ai/arabic-qa.js';
import { AITranslationService } from '../src/ai/service.js';
import { OPENROUTER_RECOMMENDED_IDS } from '../src/ai-models.js';
import type { AICue } from '../src/ai/subtitles.js';

type Row = { id: number; text: string; src?: string; g?: string; skip?: string };
const orAnswer = (rows: Row[]) => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ translations: rows }) } }] });
const config = { provider: 'openrouter' as const, apiKey: 'k', model: 'test/report-model', sourceLanguage: 'en', targetLanguage: 'ar' };
const cue = (id: number, text: string): AICue => ({ id, start: id * 2000, end: id * 2000 + 1500, text });
const CAST = 'Martha Schmitt (f), Aaron (m), Friedrich (m), Stefan (m)';

describe('lines answered under the wrong ID (Haiku shifted lines 104–157)', () => {
  const cues = [cue(1, 'Look at your mouth, Stefan'), cue(2, 'Why is she bugged?'), cue(3, 'It is complicated.'), cue(4, 'Go home.')];
  it('spots a row whose src starts a neighbouring cue instead of its own', () => {
    expect(misplacedRow('Why', 1, cues)).toBe(true);
    expect(misplacedRow('Look', 1, cues)).toBe(false);
    // a missing, translated or unknown src is no evidence
    expect(misplacedRow(undefined, 1, cues)).toBe(false);
    expect(misplacedRow('انظر', 1, cues)).toBe(false);
    expect(misplacedRow('Banana', 1, cues)).toBe(false);
    // the word is in the cue itself, even past a speaker label or tag
    expect(misplacedRow('mouth', 1, cues)).toBe(false);
    expect(misplacedRow('<i>Look</i>', 1, cues)).toBe(false);
  });
  it('asks again for the shifted rows only, and keeps the rest', async () => {
    const asked: number[][] = [];
    const fetcher = (async (_u: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      const ids: number[] = JSON.parse(body.messages[1].content).cues.map((c: any) => c.id);
      asked.push(ids);
      if (asked.length === 1) return orAnswer([
        { id: 1, src: 'Look', text: 'انظر إلى فمك يا ستيفان' },
        { id: 2, src: 'It', text: 'الأمر معقد' },
        { id: 3, src: 'Go', text: 'اذهب إلى البيت' },
        { id: 4, src: 'Go', text: 'اذهب إلى البيت' },
      ]);
      return orAnswer([{ id: 2, src: 'Why', text: 'لماذا يتنصتون عليها؟' }, { id: 3, src: 'It', text: 'الأمر معقد' }]);
    }) as unknown as typeof fetch;
    const out = await translateBatch(cues, config, { fetch: fetcher, sleep: async () => {} });
    expect(asked).toEqual([[1, 2, 3, 4], [2, 3]]);
    expect(out).toEqual(['انظر إلى فمك يا ستيفان', 'لماذا يتنصتون عليها؟', 'الأمر معقد', 'اذهب إلى البيت']);
  });
  it('asks for src (and g for Arabic) in the prompt, with a new prompt version', async () => {
    let prompt = '';
    const fetcher = (async (_u: string, init: RequestInit) => { prompt = JSON.parse(String(init.body)).messages[0].content; return orAnswer([{ id: 1, src: 'Go', text: 'اذهب' }]); }) as unknown as typeof fetch;
    await translateBatch([cue(1, 'Go.')], config, { fetch: fetcher });
    expect(AI_PROMPT_VERSION).not.toMatch(/v6/);
    expect(prompt).toMatch(/"src" is the first word of that cue's source text/);
    expect(prompt).toMatch(/add "g": the speaker's gender/);
    expect(prompt).toMatch(/Mr\.\/Mrs\.\/Miss\/Ms\., sir, ma'am/);
    expect(prompt).toMatch(/keep it for that person in every later line/);
    expect(prompt).toMatch(/CIA = المخابرات الأمريكية/);
    await translateBatch([cue(1, 'Go.')], { ...config, targetLanguage: 'fr' }, { fetch: fetcher });
    expect(prompt).not.toMatch(/"g"/);
  });
});

describe('letters of another alphabet and Latin acronyms in Arabic', () => {
  it('flags Japanese letters inside an Arabic name', () => {
    expect(arabicProblems('Greta Abstreiter', 'غريتا أبشتراイター').join()).toMatch(/another alphabet \("イター"\)/);
    expect(arabicProblems('Greta Abstreiter', 'غريتا أبشترايتر')).toEqual([]);
  });
  it('flags an acronym copied in Latin letters, not one the source lacks', () => {
    expect(arabicProblems("CIA one's bigger.", 'مخبأ CIA أكبر').join()).toMatch(/acronym CIA/);
    expect(arabicProblems('MI6 and the CIA', 'MI6 و CIA').join()).toMatch(/acronym MI6, CIA/);
    expect(arabicProblems("CIA one's bigger.", 'مخبأ المخابرات الأمريكية أكبر')).toEqual([]);
  });
});

describe('who a line is between ("g" against the cast list)', () => {
  it('reads name words with genders, leaving out titles and shared names', () => {
    const words = castGenderWords('Martha Schmitt (f), Peter Schmitt (m), Colonel Schimmel (f)');
    expect(words.get('Martha')).toBe('f');
    expect(words.get('Schimmel')).toBe('f');
    expect(words.has('Schmitt')).toBe(false);
    expect(words.has('Colonel')).toBe(false);
  });
  it('flags a line that calls Martha by name but was written to a man', () => {
    expect(genderProblems('Martha, where are you going?', 'إلى أين أنتَ ذاهب يا مارثا؟', 'm>m', CAST).join()).toMatch(/Martha, who is addressed.*a woman/);
    expect(genderProblems('Where are you going, Martha?', 'إلى أين أنتَ ذاهب يا مارثا؟', undefined, CAST).join()).toMatch(/written for a man/);
    expect(genderProblems('Martha, where are you going?', 'إلى أين أنتِ ذاهبة يا مارثا؟', 'm>f', CAST)).toEqual([]);
  });
  it('does not take a list of names for a call', () => {
    expect(genderProblems('Martha, Aaron and I went home.', 'ذهبتُ إلى البيت مع مارثا وآرون', 'm>m', CAST)).toEqual([]);
  });
  it('checks the "you" endings against the model’s own g', () => {
    expect(genderProblems('I told you.', 'أخبرتكَ', 'm>f', CAST).join()).toMatch(/written for a man/);
    expect(genderProblems('I told you.', 'أخبرتكِ', 'f>m', CAST).join()).toMatch(/written for a woman/);
    expect(genderProblems('I told you.', 'أخبرتكِ', 'm>f', CAST)).toEqual([]);
    expect(genderProblems('I told you.', 'أخبرتك', 'm>f', CAST)).toEqual([]);
  });
  it('checks the speaker label against g, and leaves two-speaker cues alone', () => {
    expect(genderProblems('MARTHA: I am sure.', 'أنا متأكد', 'm>?', CAST).join()).toMatch(/speaker Martha/);
    expect(genderProblems('- Martha, go!\n- Where?', '- اذهبَ يا مارثا\n- إلى أين؟', 'm>m', CAST)).toEqual([]);
  });
  it('sends a flagged line to the quality pass with its problem, and keeps the better answer', async () => {
    const bodies: any[] = [];
    const fetcher = (async (_u: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)); bodies.push(body);
      if (bodies.length === 1) return orAnswer([{ id: 1, src: 'Martha', text: 'إلى أين أنتَ ذاهب يا مارثا؟', g: 'm>m' }]);
      return orAnswer([{ id: 1, src: 'Martha', text: 'إلى أين أنتِ ذاهبة يا مارثا؟', g: 'm>f' }]);
    }) as unknown as typeof fetch;
    const out = await translateBatch([cue(1, 'Martha, where are you going?')], config, { fetch: fetcher, sleep: async () => {}, context: { characters: CAST }, quality: { terms: [] } });
    expect(bodies).toHaveLength(2);
    expect(JSON.parse(bodies[1].messages[1].content).fix[0].problem).toMatch(/Martha, who is addressed/);
    expect(out).toEqual(['إلى أين أنتِ ذاهبة يا مارثا؟']);
  });
});

describe('sound descriptions the model translated anyway (Haiku kept all 72)', () => {
  it('knows MUSIC: and SFX: lines, brackets and capitals, but not lower-case parentheses', () => {
    expect(sdhOnlyCue('MUSIC: Swan Lake by Tchaikovsky')).toBe(true);
    expect(soundOnlyCue('MUSIC: Swan Lake by Tchaikovsky')).toBe(true);
    expect(soundOnlyCue('[door slams]')).toBe(true);
    expect(soundOnlyCue('(SIGHS)')).toBe(true);
    expect(soundOnlyCue('(I know)')).toBe(false);
    expect(soundOnlyCue('(door slams)')).toBe(false);
    expect(soundOnlyCue('Music is my life.')).toBe(false);
    expect(soundOnlyCue('MUSIC: Swan Lake\nWe should go.')).toBe(false);
  });
  it('drops such a cue from the finished file even when the model translated it', async () => {
    const fetcher = (async () => orAnswer([{ id: 1, src: 'Hello', text: 'مرحباً' }, { id: 2, src: 'MUSIC', text: 'موسيقى: بحيرة البجع لتشايكوفسكي' }])) as unknown as typeof fetch;
    const service = new AITranslationService({ cacheDir: await mkdtemp(join(tmpdir(), 'report-sdh-')), fetch: fetcher, sleep: async () => {} });
    const result = await service.translate({ subtitle: '1\n00:00:01,000 --> 00:00:02,000\nHello.\n\n2\n00:00:03,000 --> 00:00:04,000\nMUSIC: Swan Lake by Tchaikovsky\n', config, scope: 's' });
    expect(result.srt).toContain('مرحباً');
    expect(result.srt).not.toContain('موسيقى');
    expect(result.cueCount).toBe(1);
  });
});

describe('models that refuse "reasoning off"', () => {
  it('are asked with low reasoning from the start once they refused it', async () => {
    const model = { ...config, model: 'test/mandatory-reasoning-' + Date.now() };
    const bodies: any[] = [];
    const fetcher = (async (_u: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)); bodies.push(body);
      if (body.reasoning?.enabled === false) return Response.json({ error: { message: 'Reasoning is mandatory for this endpoint and cannot be disabled.' } }, { status: 400 });
      return orAnswer([{ id: 1, src: 'Go', text: 'اذهب' }]);
    }) as unknown as typeof fetch;
    await translateBatch([cue(1, 'Go.')], model, { fetch: fetcher });
    expect(bodies.map(b => b.reasoning)).toEqual([{ enabled: false }, { effort: 'low' }]);
    await translateBatch([cue(1, 'Go.')], model, { fetch: fetcher });
    expect(bodies.slice(2).map(b => b.reasoning)).toEqual([{ effort: 'low' }]);
  });
});

it('does not recommend Claude Haiku 5.5 for translation', () => {
  expect(OPENROUTER_RECOMMENDED_IDS).not.toContain('anthropic/claude-haiku-5.5');
});

describe('lines one place off with every ID and src right (GLM, Spanish source, 2026-12-09)', () => {
  // varied line lengths, as in real dialogue
  const words = ['Yes.', 'Where were you last night?', 'I told you, I was at home with my mother.', 'No.', 'Then why is your car still warm?',
    'Because I drove to the shop.', 'Which shop?', 'The one by the station, the one that never closes.', 'Fine.', 'Sit down, we need to talk about Martha.'];
  const source = Array.from({ length: 60 }, (_, i) => cue(i + 1, words[(i * 7) % words.length]! + (i % 3 ? '' : ' Right now.')));
  const arabic = (text: string) => 'ع'.repeat(Math.round(text.length * 0.9));
  const aligned = source.map(c => arabic(c.text));
  const shifted = aligned.map((t, i) => i >= 20 && i < 45 ? aligned[i - 1]! : t);
  it('finds the shifted run and nothing in an aligned batch', async () => {
    const { shiftedRanges } = await import('../src/ai/alignment.js');
    expect(shiftedRanges(source, aligned)).toEqual([]);
    const ranges = shiftedRanges(source, shifted);
    expect(ranges.length).toBeGreaterThan(0);
    expect(ranges[0]![0]).toBeGreaterThanOrEqual(10);
    expect(ranges.at(-1)![1]).toBeLessThanOrEqual(54);
    expect(shiftedRanges(source.slice(0, 15), shifted.slice(0, 15))).toEqual([]);
  });
  it('translates the run again and keeps the realigned lines', async () => {
    const requests: number[] = [];
    const fetcher = (async (_u: string, init: RequestInit) => {
      const cues: Array<{ id: number; text: string }> = JSON.parse(JSON.parse(String(init.body)).messages[1].content).cues;
      requests.push(cues.length);
      const first = requests.length === 1;
      return orAnswer(cues.map(c => ({ id: c.id, src: c.text.split(' ')[0]!, text: first ? shifted[c.id - 1]! : aligned[c.id - 1]! })));
    }) as unknown as typeof fetch;
    const service = new AITranslationService({ cacheDir: await mkdtemp(join(tmpdir(), 'report-shift-')), fetch: fetcher, sleep: async () => {} });
    const srt = source.map((c, i) => `${i + 1}\n00:00:${String(i).padStart(2, '0')},000 --> 00:00:${String(i).padStart(2, '0')},900\n${c.text}`).join('\n\n') + '\n';
    const result = await service.translate({ subtitle: srt, config: { ...config, targetLanguage: 'fr' }, scope: 's' });
    expect(requests[0]).toBe(60);
    expect(requests.length).toBeGreaterThan(1);
    const lines = result.srt.trim().split(/\n\s*\n/).map(block => block.split('\n').slice(2).join('\n'));
    expect(lines).toEqual(aligned);
  });
});
