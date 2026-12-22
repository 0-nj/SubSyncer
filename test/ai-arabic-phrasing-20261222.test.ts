/** Five English-shaped phrases counted in stored AI Arabic on 2026-12-22 (لقد، الخاص بك، بشكل، من أجل، هناك). */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { arabicProblems, dropLaqad } from '../src/ai/arabic-qa.js';
import { AITranslationService } from '../src/ai/service.js';

describe('needless لقد', () => {
  it.each([
    ['You arrived!', 'لقد وصلت!', 'وصلت!'],
    ['No, I added blood.', 'لا، لقد أضفت دماء', 'لا، أضفت دماء'],
    ['- He was here.\n- I saw him.', '- لقد كان هنا\n- لقد رأيته', '- كان هنا\n- رأيته'],
    ['I told you.', 'لقد أخبرتكَ', 'أخبرتكَ'],
  ])('drops it: %s', (source, arabic, out) => expect(dropLaqad(source, arabic)).toBe(out));
  it.each([
    ['They left.', 'لقد غادروا'],          // غادروا alone is an order
    ['He called.', 'لقد اتصل'],
    ['He told us.', 'لقد أخبرنا'],
    ['I did tell you.', 'لقد أخبرتك'],     // stressed in the source
    ['And I heard that.', 'ولقد سمعت ذلك'],
    ['I know you were there', 'أعرف أنك لقد كنت هناك'],
  ])('keeps it: %s', (source, arabic) => expect(dropLaqad(source, arabic)).toBe(arabic));
});

describe('phrases the repair pass asks again', () => {
  it.each([
    ['Your machine is full.', 'جهاز الرد الآلي الخاص بك ممتلئ'],
    ['With my car.', 'بالسيارة الخاصة بي'],
    ['It works better.', 'يعمل بشكل أفضل'],
  ])('flags: %s', (source, arabic) => expect(arabicProblems(source, arabic)[0]).toMatch(/translationese/));
  it.each([
    ['It is private.', 'هذا أمر خاص بي'],
    ['In general, yes.', 'بشكل عام، نعم'],
    ['Somehow.', 'بشكل ما'],
    ['For my dog.', 'من أجل كلبي'],
    ['There he is.', 'ها هو هناك'],
  ])('leaves: %s', (source, arabic) => expect(arabicProblems(source, arabic)).toEqual([]));
});

it('cleans a finished Fusha file and leaves a dialect one as written', async () => {
  const run = async (dialect?: string) => {
    const fetcher = (async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ translations: [{ id: 1, text: 'لقد وصلت إلى هنا' }] }) } }] }))) as unknown as typeof fetch;
    const service = new AITranslationService({ cacheDir: await mkdtemp(join(tmpdir(), 'phrasing-')), fetch: fetcher, sleep: async () => {} });
    const config = { provider: 'openrouter', apiKey: 'sk-or-v1-abcdefghijklmnop', model: 'test/model', sourceLanguage: 'en', targetLanguage: 'ar', ...(dialect ? { dialect } : {}) } as any;
    return (await service.translate({ subtitle: '1\n00:00:01,000 --> 00:00:02,000\nI got here.\n', config, scope: 's' })).srt;
  };
  expect(await run()).not.toContain('لقد');
  expect(await run('sa')).toContain('لقد');
});
