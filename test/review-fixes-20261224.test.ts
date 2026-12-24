import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {aiMarkerLine,aiMarkerKind} from '../src/shift/ai-markers.js';
import {convertSubtitle} from '../src/shift/formats.js';
import {searchRestMs} from '../src/providers.js';
import {ProviderError} from '../src/provider-error.js';
import {publicRejection} from '../src/ai/public-filter.js';
import {parseAISubtitles} from '../src/ai/subtitles.js';
import {resetAdMemory} from '../src/shift/ad-memory.js';
import {stripAds} from '../src/shift/ads.js';
import {SelectionRecheck,type SelectionInput} from '../src/selection-recheck.js';
import {VideoTimingService} from '../src/video-sync/service.js';
import {loadConfig} from '../src/config.js';
import {parseTimeline} from '../src/verify/cues.js';

afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers();});

describe('AI markers left in shared translations (prod 2026-12-24)', () => {
  it('takes every stored form of the marker', () => {
    for (const line of ['skip:', 'skip,', 'skip,sdh', 'skip_sdh', 'skip\\u003dsdh', '[skip]:"sdh"', '[skip]:', 'skip="sdh"', 'skip": "sdh', 'skip":"sdh', '- skip:sdh', '- skip: sdh', '-skip', 'skip: "sdh"'])
      expect(aiMarkerLine(line), line).toBe(true);
  });
  it('keeps the name and the word when said', () => {
    for (const line of ['Skip:', 'Skip,', 'Skip!', 'Skip.', 'Skip, get over here', 'skip the line', '<i>Meskipun kami sintetis,</i>', 'تخطَّ ذلك'])
      expect(aiMarkerLine(line), line).toBe(false);
  });
  it('reads the kind from the new forms', () => {
    expect(aiMarkerKind('skip,sdh')).toBe('sdh');
    expect(aiMarkerKind('skip_ad')).toBe('ad');
    expect(aiMarkerKind('skip\\u003dsdh')).toBe('sdh');
  });
});

describe('large ASS anime tracks (TsukiHime/AniNZB over 2 MB)', () => {
  const head = '[Script Info]\nScriptType: v4.00+\n\n[V4+ Styles]\nFormat: Name, Fontname\nStyle: Default,Arial\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n';
  const clock = (s: number) => `0:${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}.00`;
  it('keeps the dialogue of a track whose typesetting makes it larger than 2 MB', () => {
    const lines: string[] = [];
    for (let i = 0; i < 400; i++) lines.push(`Dialogue: 0,${clock(i * 5)},${clock(i * 5 + 2)},Default,,0,0,0,,Line ${i} said`);
    // signs drawn with \p1 and fat override tags: what made the real tracks large
    const sign = `{\\pos(100,100)\\p1\\blur3\\bord0\\c&H000000&}` + 'm 0 0 l 100 0 100 100 0 100 '.repeat(40);
    for (let i = 0; i < 2600; i++) lines.push(`Dialogue: 1,${clock(i % 2000)},${clock(i % 2000 + 1)},Sign,,0,0,0,,${sign}`);
    const content = head + lines.join('\n') + '\n';
    expect(Buffer.byteLength(content)).toBeGreaterThan(2_000_000);
    const out = convertSubtitle(content).content;
    expect(out).toContain('Line 0 said');
    expect(out).toContain('Line 399 said');
    expect(out).not.toContain('m 0 0 l');
    expect(Buffer.byteLength(out)).toBeLessThan(2_000_000);
  });
  it('still refuses an SRT over 2 MB and anything over 8 MB', () => {
    const srt = Array.from({ length: 30000 }, (_, i) => `${i + 1}\n00:00:01,000 --> 00:00:02,000\n${'x'.repeat(60)}`).join('\n\n');
    expect(() => convertSubtitle(srt)).toThrow(/2 MB/);
    expect(() => convertSubtitle(head + 'Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,' + 'y'.repeat(8_100_000))).toThrow(/2 MB/);
  });
});

describe('search rests after refusals', () => {
  it('doubles a 429 rest while it keeps coming back, up to 30 minutes', () => {
    const e = new ProviderError(429);
    expect(searchRestMs(e, false, 0)).toBe(120000);
    expect(searchRestMs(e, false, 1)).toBe(240000);
    expect(searchRestMs(e, false, 3)).toBe(960000);
    expect(searchRestMs(e, false, 9)).toBe(1800000);
  });
  it('waits as long as the service asks', () => {
    expect(searchRestMs(new ProviderError(429, 'upstream_http', 1_000_000 + 600000), false, 0, 1_000_000)).toBe(600000);
  });
  it('rests a refused own key six hours, never the server without a key', () => {
    expect(searchRestMs(new ProviderError(401), true, 0)).toBe(6 * 3600000);
    expect(searchRestMs(new ProviderError(403), true, 0)).toBe(6 * 3600000);
    expect(searchRestMs(new ProviderError(401), false, 0)).toBe(0);
    expect(searchRestMs(new ProviderError(502), true, 0)).toBe(0);
    expect(searchRestMs(new Error('x'), true, 0)).toBe(0);
  });
});

describe('promotion check on public AI files', () => {
  const file = (lines: string[]) => lines.map((t, i) => `${i + 1}\n00:00:${String(10 + i * 3).padStart(2, '0')},000 --> 00:00:${String(11 + i * 3).padStart(2, '0')},000\n${t}`).join('\n\n') + '\n';
  const filler = Array.from({ length: 12 }, (_, i) => `هذا سطر عادي من الحوار رقم ${i}`);
  it('does not hold a line that tells what people did on Facebook', () => {
    const srt = file([...filler.slice(0, 6), '...من الأشخاص الذين انضموا\nإلى مجموعات متطرفة على فيسبوك،', ...filler.slice(6)]);
    expect(publicRejection(srt, parseAISubtitles(srt), 'ar')).toBeUndefined();
  });
  it('still holds a call to join a channel', () => {
    const srt = file([...filler.slice(0, 6), 'انضموا إلى قناتنا على تيليجرام', ...filler.slice(6)]);
    expect(publicRejection(srt, parseAISubtitles(srt), 'ar')).toBe('promotion');
  });
});

describe('credit rules and dialogue at the file edges (prod 2026-12-22/23)', () => {
  beforeEach(() => { resetAdMemory(); });
  const stamp = (s: number) => `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')},000`;
  const cue = (n: number, s: number, text: string, len = 2) => `${n}\n${stamp(s)} --> ${stamp(s + len)}\n${text}`;
  const body = (start: number, count: number) => Array.from({ length: count }, (_, i) => cue(i + 2, start + i * 20, `هذا حوار عادي في منتصف الحلقة ${i}`));

  it('keeps dialogue that shares its cue with a translator stamp on many cues', () => {
    const stampLines = 'ترجمة شريف منذر\n@sharifUTD';
    const cues = [cue(1, 5, 'مرحبا بك في البيت'), ...body(60, 120)];
    const end = 2480;
    cues.push(cue(200, end, `لن تموت\n${stampLines}`));
    cues.push(cue(201, end + 4, `احبك\n${stampLines}`));
    cues.push(cue(202, end + 8, `هذا العمل شاق\n${stampLines}`));
    cues.push(cue(203, end + 12, `سنذهب الى البيت\n${stampLines}`));
    const out = stripAds(cues.join('\n\n') + '\n', { removeCredits: true }).content;
    for (const line of ['لن تموت', 'احبك', 'هذا العمل شاق', 'سنذهب الى البيت']) expect(out, line).toContain(line);
    expect(out).not.toContain('sharifUTD');
  });

  it('a credit card with two names still goes', () => {
    const cues = [cue(1, 5, 'مرحبا بك في البيت'), ...body(60, 120)];
    cues.push(cue(200, 2480, 'ترجمة وتدقيق\nمحمد علي\nاحمد حسن'));
    const out = stripAds(cues.join('\n\n') + '\n', { removeCredits: true }).content;
    expect(out).not.toContain('محمد علي');
  });

  it('a song-translation heading does not take the first lyric as a name', () => {
    const cues = [cue(1, 4, 'A.S Subs :ترجمة'), cue(2, 13, ':ترجمة الشارتين'), cue(3, 16, 'ستلحظ أشكالهما المتغيّرة'), ...body(60, 120).map((c, i) => c.replace(/^\d+/, String(i + 4)))];
    const out = stripAds(cues.join('\n\n') + '\n', { removeCredits: true }).content;
    expect(out).toContain('ستلحظ أشكالهما المتغيّرة');
  });

  it('keeps a "correction:" line that is speech, still removes the label with a name', () => {
    const cues = [cue(1, 5, 'مرحبا بك في البيت'), ...body(60, 40), cue(90, 971, 'تصحيح: وجدت بعض الأدلة الجديدة'), cue(91, 975, 'تصحيح: أعطيتك لي'), ...body(1000, 80).map((c, i) => c.replace(/^\d+/, String(i + 92)))];
    const out = stripAds(cues.join('\n\n') + '\n', { removeCredits: true }).content;
    expect(out).toContain('وجدت بعض الأدلة الجديدة');
    expect(out).toContain('أعطيتك لي');
    const card = stripAds([cue(1, 5, 'تصحيح: محمد علي'), ...body(60, 40)].join('\n\n') + '\n', { removeCredits: true }).content;
    expect(card).not.toContain('محمد علي');
  });
});

describe('a pick whose download is slow', () => {
  let time = 10, seed = 314159;
  const timeline = Array.from({ length: 90 }, () => { seed = seed * 16807 % 2147483647; time += 2 + seed % 500 / 100; return time; });
  const stamp = (t: number) => { const ms = Math.round(t * 1000); return [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60].map(n => String(n).padStart(2, '0')).join(':') + ',' + String(ms % 1000).padStart(3, '0'); };
  const srt = () => timeline.map((t, i) => `${i + 1}\n${stamp(t)} --> ${stamp(t + 1)}\nحوار عربي ${i}`).join('\n\n');
  const config = { ...loadConfig({ PUBLIC_MODE: 'true' }), torboxApiKey: 'private-key' };
  const input: SelectionInput = { owner: 'a'.repeat(32), mediaId: 'tt1:1:1', type: 'series', extras: {}, original: '', fallback: { offset: 0, rate: 1, flags: 'a' }, filename: 'Show.S01E01.srt', language: 'ar' };
  const id = (path: string) => path.split('/')[2]!.replace('.srt', '');
  async function run(slowMs: number, backups: string[]) {
    const timing = new VideoTimingService();
    vi.spyOn(timing, 'cached').mockImplementation(() => null);
    vi.spyOn(timing, 'prepare').mockImplementation(async () => ({ extras: {}, reference: null, status: 'unavailable' as const }));
    const { inspectContent, DEFAULT_FETCH_OPTIONS } = await import('../src/verify/fetch.js');
    const tried: string[] = [];
    const load = async (url: string) => {
      tried.push(url);
      if (url.includes('slow')) await new Promise(resolve => setTimeout(resolve, slowMs));
      if (url.includes('down')) return { verification: { ok: false, status: 502, providerStatus: 502 }, timeline: [] } as any;
      return inspectContent(Buffer.from(srt()), { ...DEFAULT_FETCH_OPTIONS, languageHint: 'ar' });
    };
    const store = new SelectionRecheck(timing, () => config, mkdtempSync(join(tmpdir(), 'select-slow-')), undefined, load);
    const path = store.ticket({ ...input, sourceUrl: 'https://subs.example/file/slow.srt', backupUrls: backups })!;
    return { result: await store.download(id(path)), tried };
  }
  it('takes a picked file that arrives after 5 s when no backup has it', async () => {
    const { result, tried } = await run(7000, ['https://subs.example/file/down.srt']);
    expect(tried).toEqual(['https://subs.example/file/slow.srt', 'https://subs.example/file/down.srt']);
    expect(parseTimeline(result!.body).length).toBe(timeline.length);
  }, 20000);
  it('starts the backup beside a slow pick and takes whichever comes first', async () => {
    const started = Date.now();
    const { result, tried } = await run(12000, ['https://subs.example/file/backup.srt']);
    expect(tried).toEqual(['https://subs.example/file/slow.srt', 'https://subs.example/file/backup.srt']);
    expect(parseTimeline(result!.body).length).toBe(timeline.length);
    expect(Date.now() - started).toBeLessThan(9000);
  }, 20000);
});
