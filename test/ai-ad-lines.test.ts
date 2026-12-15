import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AITranslationService, type AIConfig, type AITranslateRequest } from '../src/ai/service.js';
import { parseAISubtitles } from '../src/ai/subtitles.js';
import { aiAdCandidate } from '../src/ai/provider.js';
import { resetAdMemory, adMemory } from '../src/shift/ad-memory.js';
import { adScore } from '../src/shift/ads.js';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
beforeEach(() => { resetAdMemory(); });
const config: AIConfig = { provider: 'gemini', apiKey: 'test-api-secret', model: 'gemini-test', sourceLanguage: 'en', targetLanguage: 'ar' };
const srt = (...lines: string[]) => lines.map((l, i) => `${i + 1}\n00:00:0${i + 1},000 --> 00:00:0${i + 1},900\n${l}`).join('\n\n') + '\n';
const answer = (rows: object[]) => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ translations: rows }) }] } }] });

it('the translator drops cues it answers as ads and teaches the ad memory', async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'subsyncer-ai-ad-')); dirs.push(cacheDir);
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
    const prompt = JSON.parse(String(init?.body)).systemInstruction.parts[0].text;
    expect(prompt).toContain('skip "ad"');
    return answer([{ id: 1, text: 'مرحبا' }, { id: 2, text: '', skip: 'ad' }, { id: 3, text: 'وداعا' }]);
  });
  const request: AITranslateRequest = { subtitle: srt('Hello', 'Subtitles by Zorblax - www.zorblax.example', 'Goodbye'), config, scope: 'a', metadata: { title: 'X', mediaId: 'tt1', mediaType: 'movie', release: 'WEB', source: 'subdl' } };
  const artifact = await new AITranslationService({ cacheDir, fetch: fetcher }).translate(request);
  expect(parseAISubtitles(artifact.srt).map(c => c.text)).toEqual(['مرحبا', 'وداعا']);
  expect(adMemory().aiFlagged('Subtitles by Zorblax - www.zorblax.example')).toBe(true);
  expect(adMemory().aiFlagged('Hello')).toBe(false);
});

it('an "ad" answer for a question or a long line is repaired, never dropped', async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'subsyncer-ai-ad-')); dirs.push(cacheDir);
  let calls = 0;
  const fetcher = vi.fn<typeof fetch>(async () => (++calls === 1 ? answer([{ id: 1, text: '', skip: 'ad' }]) : answer([{ id: 1, text: 'هل زرت الموقع؟' }])));
  const request: AITranslateRequest = { subtitle: srt('Did you visit zorblax.com?'), config, scope: 'a', metadata: { title: 'X', mediaId: 'tt1', mediaType: 'movie', release: 'WEB', source: 'subdl' } };
  const artifact = await new AITranslationService({ cacheDir, fetch: fetcher }).translate(request);
  expect(parseAISubtitles(artifact.srt).map(c => c.text)).toEqual(['هل زرت الموقع؟']);
  expect(adMemory().aiFlagged('Did you visit zorblax.com?')).toBe(false);
});

it('ad candidates are short non-questions', () => {
  expect(aiAdCandidate('Translated by Zorblax')).toBe(true);
  expect(aiAdCandidate('Where is it?')).toBe(false);
  expect(aiAdCandidate('one two three four five six seven eight nine ten eleven twelve thirteen')).toBe(false);
});

it('an AI-flagged line scores 2 and needs one more sign to be removed; sound tags never count', () => {
  adMemory().aiAd('Zorblax Team\n[door slams]');
  expect(adScore('Zorblax Team', { edge: false })).toMatchObject({ score: 2, reasons: ['ai'] });
  expect(adScore('Zorblax Team', { edge: true }).score).toBe(3);
  expect(adMemory().aiFlagged('[door slams]')).toBe(false);
});

it('a "skip:sdh" or "PLACEHOLDER" written as text never reaches the file; dialogue answered so is repaired', async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'subsyncer-ai-ad-')); dirs.push(cacheDir);
  let calls = 0;
  const fetcher = vi.fn<typeof fetch>(async () => (++calls === 1
    ? answer([{ id: 1, text: 'skip:sdh' }, { id: 2, text: 'skip' }, { id: 3, text: 'PLACEHOLDER' }, { id: 4, text: 'وداعا\nskip: sdh' }])
    : answer([{ id: 3, text: 'أين هو الآن يا صديقي؟' }])));
  const request: AITranslateRequest = { subtitle: srt('[door slams]', 'Subtitles by Zorblax', 'where is he now, my friend?', 'Goodbye'), config, scope: 'a', metadata: { title: 'X', mediaId: 'tt1', mediaType: 'movie', release: 'WEB', source: 'subdl' } };
  const artifact = await new AITranslationService({ cacheDir, fetch: fetcher }).translate(request);
  expect(parseAISubtitles(artifact.srt).map(c => c.text)).toEqual(['أين هو الآن يا صديقي؟', 'وداعا']);
  expect(calls).toBe(2);
  expect(adMemory().aiFlagged('Subtitles by Zorblax')).toBe(true);
});

it('marker lines left in older files are removed; said "Skip." / "Skip!" stays', async () => {
  const { aiMarkerLine } = await import('../src/shift/ai-markers.js');
  for (const line of ['skip', 'skip:sdh', 'skip: sdh', 'SKIP: AD', '{"skip":"sdh"}', '[skip]', 'PLACEHOLDER', '‫skip:sdh', '<i>skip</i>']) expect(aiMarkerLine(line), line).toBe(true);
  for (const line of ['Skip.', 'Skip!', 'Skip', 'skip it', 'Skip: the dog', 'advertisement']) expect(aiMarkerLine(line), line).toBe(false);
  expect(adScore('skip:sdh', { edge: false })).toMatchObject({ score: 3, reasons: ['ai-marker'] });
});
