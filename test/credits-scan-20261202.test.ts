import { describe, expect, it } from 'vitest';
import { stripAds } from '../src/shift/ads.js';

/** Credit lines that slipped through, from a scan of 3,793 cached downloads (2026-12-02). */
const film = (...cues: Array<[string, string]>) => [...cues, ['00:30:00,000', 'منتصف الفيلم.'] as [string, string], ['01:30:00,000', 'آخر جملة في الفيلم.'] as [string, string]]
  .map(([at, text], i) => `${i + 1}\n${at} --> ${at.replace(/,\d+$/, ',900')}\n${text}`).join('\n\n') + '\n';

describe('credits found in the 2026-12-02 scan', () => {
  it.each([
    'Official YIFY movies site:', 'Mr-Tea :سحب وتعيدل', 'ilovetv :ترجمة وتنقيح', 'ترجمة، توقيت، تدقيق، مراجعة: iTesla', 'ضبط التوقيت/ Alsharif',
    'تعديل الترجمة Zery3a', 'ترجمه :: فهم القحطاني', 'tsg ترجمة أصلية iBelieve7', 'P.P/KH ترجمة', 'Gen!us :ترجمة', 'b r k a n :تدقيق',
    'مع تحيات "محمد مجدي"', 'تقبلوا تحياتي .. مثنى الصقير', 'انتظروا ترجمتي القادمة بإذن الله', 'للمزيد من الترجمات زورونا على الفيس بوك :',
    'ترجماتي خاصة بقناة التليغرام', 'حصرياً على مكسات', 'تابعوني على تويتر', 'مراجعة لغوية وضبط التوقيت', ':تعديل',
    'Fixed & Synced By MoUsTaFa ZaKi', 'Subs cleaned & corrected by Tronar', 'subbed and translated by FAAP', 'Captions by VITAC',
    'WWW..العبدلي..COM', '[ Y2flix.cc - Watch Movies and TV Shows Online for Free ]', '@Ipitonyou @Ahmad8betasi', 'Film content subtitled by @MartinVen99',
    'المزامنة والتصحيحات عن طريق المتفجرات', 'مترجمة بواسطة أغنية يونجونغ', 'تفضلوا بزيارة مدونتي', 'itachi Sama  : إنتاج ورفع', 'بترجمة Dumpish',
  ])('removes at the start: %s', line => {
    expect(stripAds(film(['00:00:05,000', line])).content).not.toContain(line);
  });
  it('takes a translator card that is the first cue after an untranslated cold open', () => {
    const out = stripAds(film(['00:03:35,425', 'ترجمة شـريـف\n@sharifUTD'], ['00:03:50,000', 'أين كنت؟'])).content;
    expect(out).not.toContain('sharifUTD'); expect(out).toContain('أين كنت؟');
  });
  it.each([
    'Corrected by Dad', 'Edited by Maxwell Perkins', 'تعديل التوقيت سيؤثر على الخطة.', 'ترجمة و تعديل هذا الكتاب يستغرق وقتًا.', 'مراجعة: لاحقًا',
    'هل رأيت أيّ شيءٍ مُريب؟', 'أنا جزء من فريق بحث وإنقاذ', 'للمساعدة خارج الولايات المتحدة زوروا FINDAHELPLINE.COM', 'انتقل إلى bbc.co.uk/planetearth3',
  ])('keeps at the start: %s', line => {
    expect(stripAds(film(['00:00:05,000', line])).content).toContain(line);
  });
  it('keeps mid-film lines that look like credits only at the edges', () => {
    for (const line of ['Mr-Tea :سحب وتعيدل', 'تابعوني على تويتر', 'حصرياً على مكسات']) expect(stripAds(film(['00:00:40,000', 'بداية.'], ['00:20:00,000', line])).content).toContain(line);
  });
});

describe('styled subtitles and hearing-impaired choices (2026-12-02)', () => {
  it('keeps an ASS file styled through a shift link unless it carries the s flag', async () => {
    const { rewriteSubtitle } = await import('../src/shift/route.js');
    const ass = '[Script Info]\nScriptType: v4.00+\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:02.50,Default,,0,0,0,,{\\an8}Hello\n';
    const kept = rewriteSubtitle(ass, { url: 'https://x.invalid/a.ass', offset: 1, rate: 1, flags: '0' });
    expect(kept).toContain('Dialogue: 0,0:00:02.00,0:00:03.50'); expect(kept).toContain('{\\an8}Hello');
    const converted = rewriteSubtitle(ass, { url: 'https://x.invalid/a.ass', offset: 1, rate: 1, flags: 's' });
    expect(converted).toContain('00:00:02,000 --> 00:00:03,500'); expect(converted).not.toContain('Dialogue:');
  });
  it('drops SDH files only when the install filters hearing-impaired subtitles', async () => {
    const { applyUserConfig, validateUserConfig } = await import('../src/user-config.js');
    const { loadConfig } = await import('../src/config.js');
    const base = loadConfig({ PUBLIC_MODE: 'true' });
    expect(applyUserConfig(base, validateUserConfig({ language: 'en' })).removeHearingImpaired).toBe(false);
    expect(applyUserConfig(base, validateUserConfig({ language: 'en', filterHearingImpaired: true })).removeHearingImpaired).toBe(true);
    expect(applyUserConfig(base, validateUserConfig({ language: 'en' })).convertAss).toBe(false);
    expect(applyUserConfig(base, validateUserConfig({ language: 'en', convertAss: true })).convertAss).toBe(true);
  });
});
