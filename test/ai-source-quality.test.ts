import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

vi.mock('../src/pipeline.js', async importOriginal => ({ ...await importOriginal<typeof import('../src/pipeline.js')>(), runPipeline: vi.fn() }));
vi.mock('../src/ai/source-timing.js', async importOriginal => ({ ...await importOriginal<typeof import('../src/ai/source-timing.js')>(), checkAISource: vi.fn() }));

import { chooseSource, compareEnglishSources, scoreEnglishSource, CLEAN_SOURCE, QUALITY_MARGIN } from '../src/ai/source-quality.js';
import { checkAISource } from '../src/ai/source-timing.js';
import { runPipeline } from '../src/pipeline.js';
import { MediaWorkflow } from '../src/media-workflow.js';
import { AISubtitleHTTP } from '../src/ai-http.js';
import { AITranslationService } from '../src/ai/service.js';
import { ProviderHub } from '../src/providers.js';
import { loadConfig, type Config } from '../src/config.js';

const CLEAN = ['We should leave before the storm gets here.', 'I told you that the bridge was closed.', 'What did he say to you this morning?', 'Nothing. He just looked at the floor.', 'Then we have to find another way in.',
  'My brother knows the man who owns the boat.', 'Is he going to help us?', "He will if you're honest with him.", "I don't think anyone saw the car.", 'There were three of them at the station.', 'Come on, the train is about to leave!', 'You never asked me what I wanted.',
  "That's not how I remember it.", 'She kept every letter he wrote.', "We can't go back there now."];
/** Amateur lines of the kind the Attack on Titan source had. */
const SLOPPY = ['But, It is different between this and that.', 'Nah.. I had a really long dream.', 'Is that so.', 'Eren, Why are you crying?', "It's nothing to be make a fuss about.", "It's not like i'm looking down at them."];
const clock = (s: number) => new Date(Math.round(s * 1000)).toISOString().slice(11, 23).replace('.', ',');
const srt = (texts: string[]) => texts.map((t, i) => `${i + 1}\n${clock(10 + i * 5)} --> ${clock(12 + i * 5)}\n${t}\n`).join('\n');
const lines = (n: number, change: (text: string, i: number) => string = t => t) => Array.from({ length: n }, (_, i) => change(CLEAN[i % CLEAN.length]!, i));
const good = srt(lines(200)), sloppy = srt(lines(200, (t, i) => i % 6 ? t : SLOPPY[(i / 6) % SLOPPY.length]!));
/** About as careless as the real one (which scored 72). */
const hurried = srt(lines(200, (t, i) => i % 12 ? t : SLOPPY[(i / 12) % SLOPPY.length]!));

describe('scoreEnglishSource', () => {
  it('finds nothing in an edited file and calls a hurried one clearly worse', () => {
    expect(scoreEnglishSource(good)).toEqual({ score: 100, cues: 200, issues: {} });
    const worse = scoreEnglishSource(sloppy);
    expect(worse.score).toBeLessThan(CLEAN_SOURCE - QUALITY_MARGIN);
    expect(scoreEnglishSource(hurried).score).toBeLessThanOrEqual(CLEAN_SOURCE - QUALITY_MARGIN);
    expect(Object.keys(worse.issues)).toEqual(expect.arrayContaining(['sloppy', 'flatQuestions', 'grammar']));
  });
  it.each<[string, (text: string, i: number) => string]>([
    ['ocr', (t, i) => i % 8 ? t : "l'm sure he wiII come."],
    ['mojibake', (t, i) => i % 8 ? t : 'Donâ€™t go to the cafÃ©.'],
    ['garbled', (t, i) => i % 8 ? t : 'We shld lv bfr thn strm gts hr.'],
    ['allCaps', t => t.toUpperCase()],
    ['noPunctuation', t => t.replace(/[.?!]$/, '')],
    ['noCapitals', t => t.toLowerCase()],
    ['machine', (t, i) => i ? t : 'Translated by Google'],
    ['aiMarkers', (t, i) => i % 20 ? t : '[SKIP]'],
    ['foreignScript', (t, i) => i % 4 ? t : 'Нам нужно уходить.'],
    ['notEnglish', () => 'Nous devons partir avant que la pluie arrive ici.'],
    ['notDialogue', (t, i) => i % 5 ? '[DOOR SLAMS]' : t],
    ['notDialogue', (t, i) => i % 5 ? '♪ I will follow the river home ♪' : t],
  ])('marks %s', (issue, change) => {
    const found = scoreEnglishSource(srt(lines(200, change)));
    expect(found.issues[issue]).toBeGreaterThan(0);
    expect(found.score).toBeLessThanOrEqual(100 - QUALITY_MARGIN);
  });
  it('keeps speech that only looks wrong: dialect, interjections, speaker labels, one long ellipsis', () => {
    const spoken = ["He don't know nothing.", 'You was there, right?', 'Hmm. Shh!', 'DOCTOR: Sit down, please.', 'Well... I guess so.', "Why don't you sit down.", "Don't you worry.", 'What she did made me sad.', "I'm doing all I can to help."];
    expect(scoreEnglishSource(srt(lines(200, (t, i) => i % 4 ? t : spoken[(i / 4) % spoken.length]!))).score).toBeGreaterThanOrEqual(97);
  });
  it('marks a handful of lines over a whole episode, repeated captions, and takes an empty file', () => {
    const few = Array.from({ length: 20 }, (_, i) => `${i + 1}\n${clock(i * 120)} --> ${clock(i * 120 + 3)}\n${CLEAN[i % CLEAN.length]}\n`).join('\n');
    expect(scoreEnglishSource(few).issues.fewCues).toBeGreaterThan(30);
    const twice = lines(100).flatMap((t, i) => [0, 1].map(k => `${i * 2 + k + 1}\n${clock(10 + i * 5 + k * 2)} --> ${clock(12 + i * 5 + k * 2)}\n${t}\n`)).join('\n');
    expect(scoreEnglishSource(twice).issues.repeated).toBe(30);
    expect(scoreEnglishSource('')).toMatchObject({ score: 0, cues: 0 });
  });
});

describe('compareEnglishSources', () => {
  it('charges a file for dialogue the others have', () => {
    const half = good.split('\n\n').filter((_, i) => i < 120).join('\n\n');
    const [full, short] = compareEnglishSources([good, half]);
    expect(full!.issues).toEqual({});
    expect(short!.issues.missing).toBeGreaterThan(20);
  });
  it('does not call two files on different clocks short of dialogue', () => {
    const sparse = (shift: number) => Array.from({ length: 100 }, (_, i) => `${i + 1}\n${clock(10 + shift + i * 10)} --> ${clock(11 + shift + i * 10)}\n${CLEAN[i % CLEAN.length]}\n`).join('\n');
    expect(compareEnglishSources([sparse(0), sparse(5)]).map(q => q.issues.missing)).toEqual([undefined, undefined]);
  });
  it('judges an odd spelling only when two others agree against it', () => {
    const swaps: Array<[RegExp, string]> = [[/\bbridge\b/, 'bridqe'], [/\bmorning\b/, 'rnorning'], [/\bfloor\b/, 'fioor'], [/\bbrother\b/, 'brolher'], [/\bhonest\b/, 'honesl'], [/\bstation\b/, 'statlon'], [/\btrain\b/, 'traln'], [/\bletter\b/, 'letler'], [/\bstorm\b/, 'slorm'], [/\bremember\b/, 'remernber'], [/\banother\b/, 'anolher']];
    const garbled = srt(lines(100, t => swaps.reduce((out, [from, to]) => out.replace(from, to), t))), clean = srt(lines(100));
    expect(compareEnglishSources([garbled, clean])[0]!.issues.disagrees).toBeUndefined();
    const [bad, a, b] = compareEnglishSources([garbled, clean, clean]);
    expect(bad!.issues.disagrees).toBeGreaterThan(10);
    expect([a!.issues.disagrees, b!.issues.disagrees]).toEqual([undefined, undefined]);
  });
});

describe('chooseSource', () => {
  const row = (rank: number, score: number, aligned = true, agreement = .9) => ({ rank, aligned, agreement, quality: { score, cues: 300, issues: {} } });
  it('keeps the ranking unless the lead is clear and the timing as good', () => {
    expect(chooseSource([])).toBeUndefined();
    expect(chooseSource([row(1, 89), row(0, 80)])!.rank).toBe(0);
    expect(chooseSource([row(0, 80), row(1, 90), row(2, 95)])!.rank).toBe(2);
    expect(chooseSource([row(0, 60), row(1, 100, true, .6)])!.rank).toBe(0);
    expect(chooseSource([row(0, 100, false), row(1, 40)])!.rank).toBe(1);
    expect(chooseSource([row(0, 75, false), row(1, 100, false)])!.rank).toBe(0);
    expect(chooseSource([row(0, 60, false), row(1, 100, false)])!.rank).toBe(1);
  });
});

describe('the queued source search', () => {
  const dirs: string[] = [];
  afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
  type File = { body?: string; status?: string; delay?: number; fail?: boolean; limited?: boolean };
  async function search(files: File[], { lang = 'en', reference = true } = {}) {
    const dir = await mkdtemp(join(tmpdir(), 'subsyncer-source-quality-')); dirs.push(dir);
    const c: Config = { ...loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example' }), verify: true, autoShift: true, ai: { provider: 'gemini', apiKey: 'secret-key', model: 'gemini-test', sourceLanguage: 'en', targetLanguage: 'ar', sharePublic: false } };
    const service = new AITranslationService({ cacheDir: dir, fetch: vi.fn<typeof fetch>() }), hub = new ProviderHub(vi.fn<typeof fetch>());
    const ai = new AISubtitleHTTP(c, hub, { service, stateDir: join(dir, 'state'), resolve: () => c });
    const workflow = new MediaWorkflow(c, hub, ai, () => c, { service, metadata: { resolve: async () => ({ title: 'Film', originalLanguage: lang }) } as any, syncBudgetDir: join(dir, 'sync'), requestsDir: join(dir, 'requests') });
    (workflow as any).timing = { prepare: async () => reference ? { reference: { timeline: [1] } } : null };
    const rows = files.map((_, i) => ({ id: 's' + i, url: `https://x.example/${i}.srt`, lang, ...(files[i]!.limited ? { upstream: 'subdl', downloadLimited: true } : {}) }));
    vi.spyOn(workflow as any, 'searchSources').mockResolvedValue([{ subtitles: rows, ok: [], failed: [], resolvedPath: null }, { subtitles: [], errors: [] }]);
    vi.mocked(runPipeline).mockReset().mockResolvedValue({ subtitles: rows, origins: {} } as any);
    // Each body carries its number, so the timing mock and the assertions know which file it was.
    const body = (i: number) => (files[i]!.body ?? good) + `\n999\n00:59:00,000 --> 00:59:01,000\nFile number ${i}.\n`, number = (text: string) => Number(/File number (\d)/.exec(text)![1]);
    const load = vi.spyOn(ai, 'sourceContent').mockImplementation(async url => {
      const i = Number(/(\d)\.srt/.exec(url)![1]), file = files[i]!;
      if (file.delay) await new Promise(resolve => setTimeout(resolve, file.delay));
      if (file.fail) throw Error('gone');
      return body(i);
    });
    vi.mocked(checkAISource).mockReset().mockImplementation(async text => ({ body: text, status: files[number(text)]!.status ?? 'confirmed', agreement: .9, offset: 0, rate: 1 }));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const started = Date.now();
    const done = (workflow as any).queueSource(c, { mediaId: 'tt1', type: 'movie', extras: { videoHash: '0123456789abcdef' } })
      .then((found: any) => ({ found, pick: number(found.subtitle), ms: Date.now() - started }), (error: Error) => ({ error }));
    await vi.advanceTimersByTimeAsync(60_000);
    const result = await done, event = log.mock.calls.map(call => String(call[0])).find(line => line.includes('"ai_source_quality"'));
    return { ...result, loads: load.mock.calls.length, order: load.mock.calls.map(call => Number(/(\d)\.srt/.exec(call[0])![1])), event: event && JSON.parse(event), raw: event };
  }

  it('takes the clearly better-written of two aligned files and logs the scores without addresses', async () => {
    const result = await search([{ body: sloppy }, {}]);
    expect(result).toMatchObject({ pick: 1, found: { trusted: false, timing: { status: 'confirmed', agreement: .9, offset: 0, rate: 1 } }, event: { mediaId: 'tt1', chosen: 1, aligned: true } });
    expect(result.event.candidates).toHaveLength(2);
    expect(result.event.candidates[0].score).toBeLessThan(result.event.candidates[1].score);
    expect(result.raw).not.toMatch(/https?:|secret-key/);
  });
  it('spends no quota while a free file is good enough', async () => {
    expect(await search([{ limited: true }, { limited: true }, {}])).toMatchObject({ pick: 2, order: [2] });
  });
  it('falls back to limited files one at a time when there is no free one', async () => {
    expect(await search([{ limited: true }, { limited: true }, { limited: true }])).toMatchObject({ pick: 0, order: [0] });
    expect(await search([{ limited: true, status: 'mismatch' }, { limited: true }, { limited: true }])).toMatchObject({ pick: 1, order: [0, 1] });
  });
  it('falls back when the free file fails, fits another cut or is badly written', async () => {
    for (const bad of [{ fail: true }, { status: 'mismatch' }, { body: sloppy }]) expect(await search([bad, { limited: true }, { limited: true }])).toMatchObject({ pick: 1, order: [0, 1] });
  });
  it('without video timing prefers a free file near the top, and does not dig for one far down', async () => {
    expect(await search([{ limited: true }, {}], { reference: false })).toMatchObject({ order: [1] });
    expect(await search([...Array.from({ length: 5 }, () => ({ limited: true })), {}], { reference: false })).toMatchObject({ order: [0] });
  });
  it('keeps the first file when the others are no better, and does not wait for slow ones', async () => {
    const result = await search([{}, { delay: 9000 }, { delay: 9000 }, {}]);
    expect(result).toMatchObject({ pick: 0, loads: 3 });
    expect(result.ms).toBeLessThanOrEqual(1000);
  });
  it('waits a few seconds for a better one when the first is poor, not for the whole phase', async () => {
    expect(await search([{ body: sloppy }, { delay: 3000 }])).toMatchObject({ pick: 1, ms: 3000 });
    const late = await search([{ body: sloppy }, { delay: 9000 }]);
    expect(late.pick).toBe(0); expect(late.ms).toBeLessThanOrEqual(4500);
  });
  it('never trades timing for wording: aligned before unaligned, and no mismatch', async () => {
    expect((await search([{ status: 'unconfirmed' }, { body: sloppy }, { status: 'mismatch' }])).pick).toBe(1);
    const fallback = await search([{ status: 'mismatch' }, { status: 'unconfirmed', body: hurried }, { status: 'partial' }]);
    expect(fallback.pick).toBe(1); expect(fallback.found.timing).toBeUndefined();
    expect((await search([{ status: 'mismatch' }, { status: 'mismatch' }])).error.message).toMatch(/No subtitle matches/);
  });
  it('looks at ranks four and five only when the first three are poor', async () => {
    expect(await search([{ body: sloppy }, { body: sloppy }, { fail: true }, { body: sloppy }, {}, {}])).toMatchObject({ pick: 4, loads: 5 });
  });
  it('starts the files together: a dead first one costs its own limit, once', async () => {
    const result = await search([{ delay: 50_000 }, { delay: 50_000 }, {}]);
    expect(result.pick).toBe(2); expect(result.ms).toBeLessThanOrEqual(12_500);
  });
  it('without video timing keeps the ranking unless the first file is broken', async () => {
    expect((await search([{ body: hurried }, {}], { reference: false })).pick).toBe(0);
    expect((await search([{ body: srt(lines(200, (t, i) => i % 4 ? t : "l'm sure he wiII come.")) }, {}], { reference: false })).pick).toBe(1);
  });
  it('leaves other languages as they were: one file at a time, first aligned one wins', async () => {
    expect(await search([{ body: sloppy }, {}], { lang: 'fr' })).toMatchObject({ pick: 0, loads: 1, event: undefined });
  });
});
