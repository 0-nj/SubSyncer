// 2026-12-10 Honey S01E03 comparison (SubSyncer vs another prompt vs a finished file): polite "you" in Slavic hints,
// {\anN} positions kept, speech beside a capitals sound line never dropped as SDH.
import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AITranslationService, type AIConfig, type AITranslateRequest } from '../src/ai/service.js';
import { parseAISubtitles } from '../src/ai/subtitles.js';
import { AI_PROMPT_VERSION, plainSentenceCue } from '../src/ai/provider.js';
import { normalizeSubtitle } from '../src/shift/formats.js';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const config: AIConfig = { provider: 'gemini', apiKey: 'test-api-secret', model: 'gemini-test', sourceLanguage: 'en', targetLanguage: 'ar' };
const srt = (...lines: string[]) => lines.map((l, i) => `${i + 1}\n00:00:0${i + 1},000 --> 00:00:0${i + 1},900\n${l}`).join('\n\n') + '\n';
const answer = (rows: object[]) => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ translations: rows }) }] } }] });
const request = (subtitle: string): AITranslateRequest => ({ subtitle, config, scope: 'a', metadata: { title: 'Honey', mediaId: 'tt36329495:1:3', mediaType: 'series', release: 'WEB', source: 'subdl' } });

it('speech beside a capitals sound line or under dialogue dashes is never an sdh skip', () => {
  expect(plainSentenceCue('HE LAUGHS\nNo, no, no!')).toBe(true);
  expect(plainSentenceCue('- Ugh!\n- Ugh!')).toBe(true);
  expect(plainSentenceCue('SHE SIGHS. Come on!')).toBe(false); // one line, mixed: the model decides, as before
  for (const sound of ['DOG WHIMPERS', 'HE SIGHS', '[door slams]', '(sighs)', 'Swan Lake\nby Tchaikovsky', 'Camerasong by The Inner Space', '{\\an8}SHOUTING, CLATTER'])
    expect(plainSentenceCue(sound)).toBe(false);
});

it('the prompt says the polite Slavic "you" is one person', async () => {
  expect(AI_PROMPT_VERSION).toContain('v10');
  const cacheDir = await mkdtemp(join(tmpdir(), 'subsyncer-honey-')); dirs.push(cacheDir);
  let prompt = '';
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => { prompt = JSON.parse(String(init?.body)).systemInstruction.parts[0].text; return answer([{ id: 1, src: 'You', text: 'أنت من مكافحة التجسس، صحيح؟' }]); });
  await new AITranslationService({ cacheDir, fetch: fetcher }).translate(request(srt("You're counterespionage, right?")));
  expect(prompt).toContain('Вы/Ви');
  expect(prompt).toContain('never makes a line plural');
});

it('keeps {\\an8} on the translated line without showing it to the model', async () => {
  expect(normalizeSubtitle(srt('{\\an8}Very handsome.'))).toContain('{\\an8}Very handsome.');
  expect(normalizeSubtitle(srt('{\\fad(100,100)\\an8}Very handsome.'))).toContain('{\\an8}Very handsome.');
  expect(normalizeSubtitle(srt('{\\b1}Very handsome.'))).not.toContain('{\\');
  const cacheDir = await mkdtemp(join(tmpdir(), 'subsyncer-honey-')); dirs.push(cacheDir);
  const seen: string[] = [];
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
    for (const c of JSON.parse(JSON.parse(String(init?.body)).contents[0].parts[0].text).cues) seen.push(c.text);
    return answer([{ id: 1, src: 'Very', text: 'وسيم جدًا.' }, { id: 2, src: 'Good', text: 'صباح الخير.' }]);
  });
  const artifact = await new AITranslationService({ cacheDir, fetch: fetcher }).translate(request(srt('{\\an8}Very handsome.', 'Good morning.')));
  expect(seen).toEqual(['Very handsome.', 'Good morning.']);
  const out = parseAISubtitles(artifact.srt).map(c => c.text);
  expect(out[0]!.startsWith('{\\an8}')).toBe(true);
  expect(out[0]).toContain('وسيم');
  expect(out[1]!.startsWith('{')).toBe(false);
});
