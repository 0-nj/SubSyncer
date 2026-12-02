import { afterEach, describe, expect, it, vi } from 'vitest';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AISubtitleHTTP, failureCause } from '../src/ai-http.js';
import { AITranslationService } from '../src/ai/service.js';
import { sdhOnlyCue, translateBatch } from '../src/ai/provider.js';
import { problemOf, providerProblemSubtitle } from '../src/ai/provider-problem.js';
import { loadConfig, type Config } from '../src/config.js';
import { ProviderHub } from '../src/providers.js';
import { stripAds } from '../src/shift/ads.js';
import type { RawSubtitle } from '../src/types.js';
import type { AIConfig } from '../src/ai/types.js';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

// ---------- 1. the real cause behind "Translation failed" ----------
describe('failure cause in the log', () => {
  it('names the error and its code but masks links and tokens', () => {
    const err = Object.assign(new TypeError('fetch failed at https://example.com/x?key=abcdefghijklmnopqrstuvwxyz123456'), { cause: { code: 'ECONNRESET' } });
    const cause = failureCause(err);
    expect(cause).toContain('TypeError');
    expect(cause).toContain('ECONNRESET');
    expect(cause).not.toContain('example.com');
    expect(cause).not.toContain('abcdefghijklmnopqrstuvwxyz123456');
    expect(failureCause(new Error('x'.repeat(500))).length).toBeLessThanOrEqual(200);
  });
});

// ---------- 2. a refused key is not called again for every title ----------
const owner = 'a'.repeat(32);
const subtitle = '1\n00:00:01,000 --> 00:00:02,000\nHello\n\n2\n00:00:03,000 --> 00:00:04,000\nWorld\n';
const config = (apiKey = 'never-return-this-secret'): Config => ({ ...loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example' }), ai: { provider: 'gemini', apiKey, model: 'gemini-test', sourceLanguage: 'en', targetLanguage: 'ar', sharePublic: false } });
async function fixture(status: number) {
  const dir = await mkdtemp(join(tmpdir(), 'subsyncer-keygate-')); dirs.push(dir);
  const current = new Map<string, Config>([[owner, config()]]);
  const aiFetch = vi.fn<typeof fetch>(async () => new Response('{"error":{}}', { status }));
  const provider = new ProviderHub(vi.fn<typeof fetch>());
  provider.download = vi.fn(async () => subtitle);
  const service = new AITranslationService({ cacheDir: dir, fetch: aiFetch, sleep: async () => {} });
  const handler = new AISubtitleHTTP(config(), provider, { service, fetch: vi.fn<typeof fetch>(async () => new Response(subtitle)), resolve: token => current.get(token) ?? null, dailyLimit: 20 });
  return { handler, current, aiFetch };
}
async function call(handler: AISubtitleHTTP, path: string) {
  const req = Readable.from([]) as unknown as IncomingMessage;
  req.method = 'GET'; req.headers = { host: 'subs.example' };
  let status = 0, text = '';
  const res = { setHeader() {}, writeHead: (code: number) => { status = code; }, end: (value?: string) => { text = value ?? ''; } } as unknown as ServerResponse;
  await handler.handle(req, res, new URL(path, 'https://subs.example'));
  return { status, text };
}
function offer(handler: AISubtitleHTTP, c: Config, id: string, media = 'tt123:1:2') {
  const url = 'https://subs.example/file/' + 'c'.repeat(32) + '.srt';
  const raw: RawSubtitle = { id, url, lang: 'eng', releaseName: 'Example.WEB-DL-A', upstream: 'subdl' };
  return new URL(handler.offer(owner, c, [{ id, url }], [raw], { id: media, type: 'series' })[0]!.url).pathname;
}

describe('refused AI key', () => {
  it.each([[401, 'key was rejected'], [402, 'no credit left'], [404, 'model you picked is not available']])('after a %i the next title answers at once without calling the provider', async (status, line) => {
    const f = await fixture(status);
    const first = await call(f.handler, offer(f.handler, config(), 'source-one'));
    expect(first.text).toContain(line);
    const calls = f.aiFetch.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    const second = await call(f.handler, offer(f.handler, config(), 'source-two', 'tt999:1:1'));
    expect(second.status).toBe(200);
    expect(second.text).toContain(line);
    expect(f.aiFetch.mock.calls.length).toBe(calls);
  });
  it('a new key starts clean', async () => {
    const f = await fixture(401);
    await call(f.handler, offer(f.handler, config(), 'source-one'));
    const calls = f.aiFetch.mock.calls.length;
    const fresh = config('a-brand-new-key');
    f.current.set(owner, fresh);
    await call(f.handler, offer(f.handler, fresh, 'source-two', 'tt999:1:1'));
    expect(f.aiFetch.mock.calls.length).toBeGreaterThan(calls);
  });
  it('a busy provider is not held back', async () => {
    const f = await fixture(503);
    await call(f.handler, offer(f.handler, config(), 'source-one'));
    const calls = f.aiFetch.mock.calls.length;
    await call(f.handler, offer(f.handler, config(), 'source-two', 'tt999:1:1'));
    expect(f.aiFetch.mock.calls.length).toBeGreaterThan(calls);
  });
  it('404 reads as an unknown model', () => {
    expect(problemOf(404)).toBe('model');
    expect(providerProblemSubtitle('ar', 'model', 'openrouter')).toContain('اختر نموذجًا آخر');
  });
});

// ---------- 3. a partly broken answer keeps its good cues ----------
const ai: AIConfig = { provider: 'gemini', apiKey: 'test-api-secret', model: 'gemini-test', sourceLanguage: 'en', targetLanguage: 'ar' };
const cues = [
  { id: 1, start: 0, end: 1000, text: 'Where are you going?' },
  { id: 2, start: 1000, end: 2000, text: '[door slams]' },
  { id: 3, start: 2000, end: 3000, text: 'Come back.' },
];
const answer = (rows: unknown[]) => Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ translations: rows }) }] } }] });
const asked = (init: RequestInit | undefined) => JSON.parse(JSON.parse(String(init?.body)).contents[0].parts[0].text).cues.map((cue: { id: number }) => cue.id);

describe('AI answers with missing or broken cues', () => {
  it('asks again only for the cues it left out', async () => {
    const seen: number[][] = [];
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      const ids = asked(init); seen.push(ids);
      return answer(ids.length === 3 ? [{ id: 1, text: 'الى اين؟' }, { id: 2, text: '', skip: 'sdh' }] : [{ id: 3, text: 'عد' }]);
    });
    expect(await translateBatch(cues, ai, { fetch: fetcher, sleep: async () => {} })).toEqual(['الى اين؟', '', 'عد']);
    expect(seen).toEqual([[1, 2, 3], [3]]);
  });
  it('keeps the first answer for a repeated ID and ignores unknown ones', async () => {
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => asked(init).length === 3
      ? answer([{ id: 1, text: 'الى اين؟' }, { id: 1, text: 'مكرر' }, { id: 77, text: 'غريب' }, { id: 2, text: '', skip: 'sdh' }])
      : answer([{ id: 3, text: 'عد' }]));
    expect(await translateBatch(cues, ai, { fetch: fetcher, sleep: async () => {} })).toEqual(['الى اين؟', '', 'عد']);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('drops a sound-label cue the model keeps blanking without the SDH marker', async () => {
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => answer(asked(init).map((id: number) => ({ id, text: id === 2 ? '' : 'نص' }))));
    expect(await translateBatch(cues, ai, { fetch: fetcher, sleep: async () => {} })).toEqual(['نص', '', 'نص']);
  });
  it('still fails when a spoken line keeps coming back empty', async () => {
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => answer(asked(init).map((id: number) => ({ id, text: id === 3 ? '' : 'نص' }))));
    await expect(translateBatch(cues, ai, { fetch: fetcher, sleep: async () => {} })).rejects.toThrow('explicitly mark');
  });
  it('tells sound labels from dialogue', () => {
    expect(['[door slams]', '(SIGHS)', '♪ ♪', '- [gasps]\n- (thud)', 'JOHN:\n[laughs]'].every(sdhOnlyCue)).toBe(true);
    expect(['♪ la la la ♪', '- [gasps]\n- What?', 'Hello', '(whispering) Come here'].some(sdhOnlyCue)).toBe(false);
  });
  it('splits a long batch whose answer keeps losing a spoken cue', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'subsyncer-split-')); dirs.push(dir);
    const long = Array.from({ length: 10 }, (_, i) => `${i + 1}\n00:00:${String(i * 2 + 1).padStart(2, '0')},000 --> 00:00:${String(i * 2 + 2).padStart(2, '0')},000\nLine number ${i + 1} here`).join('\n\n');
    const sizes: number[] = [];
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      const ids: number[] = asked(init); sizes.push(ids.length);
      // the full batch always loses cue 10 and answers its repair with an empty line; halves come back whole
      if (ids.length === 10) return answer(ids.filter(id => id !== 10).map(id => ({ id, text: 'سطر ' + id })));
      if (ids.length === 1 && ids[0] === 10 && sizes.length <= 3) return answer([{ id: 10, text: '' }]);
      return answer(ids.map(id => ({ id, text: 'سطر ' + id })));
    });
    const service = new AITranslationService({ cacheDir: dir, fetch: fetcher, sleep: async () => {} });
    const artifact = await service.translate({ subtitle: long, config: ai, scope: 'test', metadata: { title: 'Long', mediaId: 'tt1', mediaType: 'movie', release: 'x', source: 's' } } as never);
    expect(artifact.srt).toContain('سطر 10');
    expect(sizes.slice(0, 3)).toEqual([10, 1, 1]);
    expect(sizes).toContain(5);
  });
});

// ---------- credit lines that used to get through (scan of 3,600 cached downloads, 2026-11-11) ----------
const at = (n: number) => { const s = n * 37; return `00:${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')},000`; };
/** The credit sits mid-file (minute 30) between two dialogue cues, where the edge windows do not reach. */
function midFile(line: string): string {
  const cues = ['Opening line.', 'More dialogue.', line, 'Still talking.'];
  const body = cues.map((text, i) => `${i + 1}\n${i === 2 ? '00:30:00,000 --> 00:30:03,000' : `${at(i + 1)} --> ${at(i + 1).replace(',000', ',900')}`}\n${text}`);
  return body.join('\n\n') + `\n\n5\n01:40:00,000 --> 01:40:02,000\nThe end.\n`;
}
const CREDITS = [
  // 1. sync and corrections
  'Sync & corrections by emeline-whovian', 'Sync & corrected by honeybunny', 'synced & corrected by PopcornAWH',
  '== sync, corrected by elderman ==', 'Sync by n17t01', '-- Sync by Rafael UPD, corrected by gloriabg --', 'Sync by YYeTs, corrections by Alex1969',
  'Synchro: Travis Transcript: Raceman', 'Extracted & Re-sync By: Abdalah Moahmed', 'Extracted By: Jutem Re-Synced By: Mr_Rachid',
  'sync and corrections: othelo', 'Ripped and synced by TTEOKBOKKIsubs', 'Translating and time modifying By: Engineer Osama Naser Al-Omari.',
  // 2. English caption cards
  'Closed-Captioned By J.R. Media Services, Inc. Burbank, CA', 'Subtitles (English SDH): Pixelogic Media', 'Visiontext Subtitles: Sally Lewis',
  'Original Subtitles by Red Bee Media Ltd.', 'Subtitle translation by: someone', 'Subtitle : mrmesgari', 'ENGLISH SDH',
  'Sherlock.1x02.The_Blind_Banker.HDTV_XviD-FoV English SRT Subtitles - UF (v1.00)',
  // 3. handles, mail, links
  'Twitter: ASsubs1', 'Twitter X: Rydawee', 'Twitter : @MDX619', 'E-Mail: acondition@hotmail.com', 'Email: m.abdallahp@yahoo.com', 'eng_kareem_85@yahoo.com',
  'Confederate قام بالتعديل لهذه النسخة designer_pc@hotmail.com', 'https://www.facebook.com/ahmedovic22', 'kaiyou-fansubs.blogspot.com',
  '-=http://sfile.ydy.com=- proudly presents', '-=http://sfile.ydy.com=- sync:كابتن',
  // 4. site and forum banners
  'WWW.MY-SUBS.CO', 'www.MY-SUBS.com', 'MoreHDMovies TWITTER : MoreHDMovies', 'منتديات شبكة الاقلاع http://vb.eqla3.com', 'حصريا على منتدى سينما العرب wWw.ArbCinema.CoM',
  'ترجمة حصرية لموقع CimaClub.Com', 'تم التحميل من WWW.AWAFIM.TV', 'الترجمة الاصلية اعداد فريق عمل arbwarez.com',
  'منتدى المسلسلات الاجنبية بستار تايمز SUPERNATURAL نادي cats', 'تم التنزيل من',
  // 5. Arabic translator cards
  'ترجمة وتعديل "محمد النعيمي ! د. علي طلال ! فؤاد الخفاجي"', 'تمت الترجمة في معامل A CoNDiTiON ((فهد))', 'تمت الترجمة في معامل A CoN',
  'CATS ترجمة', 'X MAN تعديل التوقيت', 'CATS ترجمة 19messidona تعديل التوقيت', 'hash137 ترجمة: هاشم', 'Lo Sam تمت الترجمه بواسطة @LSZ_BS صفحتي على تويتر',
  'ترجمة | داليا نبيل - زينة الشيخلي |', 'ترجمة و تدقيق: فؤاد داكير', 'قام بالترجمة: حسين محمود', 'الاصلاح والمزامنة بواسطة',
  'ترجمة الشارتين', 'ترجمة الشارتين: Sawada', 'ترجمة (م!يكل ممدوح)', '((الموسم الثالث - الحلقة الثالثة)) ((بعنوان: زير نساء)) ((ترجمة: عماد عبدالله))',
  '(ترجمة: (شاكر حمدي احمد (sheko_elanteko)', 'تم تعديل الترجمة بواسطة:عماد فيصل السليماني', 'فريق الاقلاع للترجمة :يقدم',
  'ترجمة المؤسسة العربية للانتاج والتوزيع الفني (عمان - الاردن)', '"تمت الترجمة بواسطة كابتيفيت ارابيا عمان، الاردن"', 'ترجمة استوديو هارون، لبنان',
  // 6. Netflix card
  '"مسلسلات NETFLIX"', '"مسلسلات NETFLIX الاصلية"',
];
/** Dialogue seen next to those credits in the same files: it must stay. */
const DIALOGUE = [
  "Let's sync up.", 'Then we are in sync, Mother.', '(LIP-SYNCING TO SONG)', 'Is he a Twitter panty-flasher?', 'I can sync enough energy for a recharge.',
  'jennie.pink@mephone.org.uk.', 'My email is john@gmail.com', 'Well, two words have already been translated. Here.', 'she started to translate the code.',
  'ابلغ امك تحياتي.', 'تحياتي للجميع', 'ربما شاهدته على فيسبوك قبل ان اشاهده انا.', 'كنت في افغانستان ، صحيح ؟', 'هذه مدرسة خاصة حصرية',
  'لقد تم التحميل من الشاحنة الى المخزن', 'ما الذي تتحدث عنه؟ لقد قمت برعاية طفل من قبل', '♪ Donatello does machines ♪', 'Previously on Lost...',
  'ترجمة هذا الكتاب اخذت سنوات', 'قام بالترجمة لنا في الاجتماع امس وكان رائعا',
];
describe('credit lines removed anywhere in the file', () => {
  it.each(CREDITS)('removes %s', line => {
    const out = stripAds(midFile(line)).content;
    expect(out).not.toContain(line.replace(/^[-=\s"]+|[-=\s"]+$/g, '').slice(0, 12));
    expect(out).toContain('Still talking.');
  });
  it.each(DIALOGUE)('keeps %s', line => {
    expect(stripAds(midFile(line)).content).toContain(line);
  });
  it('keeps dialogue sharing the cue with a credit', () => {
    const out = stripAds(midFile('Sync & corrections by emeline-whovian\nWhere is she?')).content;
    expect(out).toContain('Where is she?');
    expect(out).not.toContain('emeline');
  });
});
