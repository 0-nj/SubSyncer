import { afterEach, describe, expect, it, vi } from 'vitest';
import { adScore, stripAds } from '../src/shift/ads.js';
import { resetAdMemory } from '../src/shift/ad-memory.js';
import { libraryBody } from '../src/shared-sync.js';

// Cases from the prod log review of 2026-12-18 (187ffb9, 25 h of logs and the files saved that day).
const ts = (s: number) => {
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = Math.floor(s % 60), ms = Math.round((s % 1) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
};
const ARABIC = ['أين كنت طوال الليل؟', 'لا أعرف ما الذي تتحدث عنه', 'يجب أن نذهب الآن قبل أن يصلوا', 'هل رأيت السيارة الحمراء؟', 'سأعود بعد قليل، انتظرني هنا'];
/** An Arabic file of `count` dialogue cues every 20 s, with extra cues at given times. */
function file(extra: Array<[number, string]>, count = 150): string {
  const cues: Array<[number, string]> = [];
  for (let i = 0; i < count; i++) cues.push([60 + i * 20, ARABIC[i % ARABIC.length]!]);
  cues.push(...extra);
  cues.sort((a, b) => a[0] - b[0]);
  return cues.map(([s, text], i) => `${i + 1}\n${ts(s)} --> ${ts(s + 2)}\n${text}`).join('\n\n') + '\n';
}
const last = 60 + 149 * 20;

afterEach(() => { resetAdMemory(); vi.restoreAllMocks(); });

describe('credits that stayed in shared files', () => {
  it('removes a right-to-left "name :ترجمة" card as the first and the last cue', () => {
    const out = stripAds(file([[0, 'بيوري - CAPA :ترجمة'], [last + 30, 'hash137 هاشم :ترجمة']])).content;
    expect(out).not.toContain('CAPA');
    expect(out).not.toContain('hash137');
    expect(out).toContain('أين كنت طوال الليل؟');
  });
  it('removes a card signed with ® mid-film', () => {
    const out = stripAds(file([[527, ': ترجمة\nT R O J A N® زياد إبراهــيم']])).content;
    expect(out).not.toContain('T R O J A N');
  });
  it('sees a handle behind an ASS line break and colour tags', () => {
    const out = stripAds(file([[10, '{\\c}\\N{\\c&HC48338&}@wahab_94{\\c}']])).content;
    expect(out).not.toContain('wahab_94');
  });
  it('still removes dialogue-free card text that used to go', () => {
    const out = stripAds(file([[5, 'ترجمة: منذر'], [last + 30, 'Translated by KhaLeD OrFhLe']])).content;
    expect(out).not.toContain('منذر');
    expect(out).not.toContain('KhaLeD');
  });
});

describe('lines that were removed as credits but are not', () => {
  it('keeps sound and song captions at the edges of an Arabic file, coloured or not', () => {
    const out = stripAds(file([
      [last + 20, '<font color="#ffff00">[Just Got Lucky playing]</font>'],
      [last + 25, '<font color="#ffff00">The sunshine in</font>'],
      [17, '♪ Dexter 8x07 ♪'],
    ])).content;
    expect(out).toContain('[Just Got Lucky playing]');
    expect(out).toContain('The sunshine in');
    expect(out).toContain('♪ Dexter 8x07 ♪');
  });
  it('keeps an everyday word after a translator heading', () => {
    const out = stripAds(file([[10, 'ترجمة وتعديل د.علي طلال & فؤاد الخفاجي'], [13, 'معا']])).content;
    expect(out).not.toContain('علي طلال');
    expect(out).toContain('معا');
  });
  it('keeps quoted speech and a music caption next to a credit card', () => {
    // In the closing credit window but before the last 90 s, as on prod (a whole card there goes in one piece).
    const quoted = stripAds(file([[last - 150, 'Translated by KhaLeD OrFhLe\n"انه اثبات"']])).content;
    expect(quoted).not.toContain('KhaLeD');
    expect(quoted).toContain('انه اثبات');
    const music = stripAds(file([[last - 150, 'ترجمة: منذر\nتعديل التوقيت: سامي\n[موسيقى الشارة تعزف]']])).content;
    expect(music).not.toContain('منذر');
    expect(music).toContain('[موسيقى الشارة تعزف]');
  });
  it('still removes a quoted name under a heading', () => {
    const out = stripAds(file([[last - 150, 'Translated by KhaLeD OrFhLe\n"يوسف فريد"']])).content;
    expect(out).not.toContain('يوسف فريد');
  });
  it('needs more than an AI flag and the edge for a title with no credit word', () => {
    const memory = resetAdMemory();
    for (const line of ['THE WARM-UP IS OVER', 'Job Quest', 'Previously', 'Translation', 'Translation: Sho Stifler']) memory.aiAd(line);
    for (const line of ['THE WARM-UP IS OVER', 'Job Quest', 'Previously'])
      expect(adScore(line, { edge: true, script: 'arabic' }).score).toBeLessThan(3);
    // A credit word keeps the AI's call.
    expect(adScore('Translation', { edge: true, script: 'arabic' }).score).toBeGreaterThanOrEqual(3);
    expect(adScore('Translation: Sho Stifler', { edge: true, script: 'arabic' }).score).toBeGreaterThanOrEqual(3);
    // So does a credit card around it.
    memory.aiAd('NESTED');
    const card = stripAds(file([[25, '{\\an8}NESTED\nProudly presents'], [30, 'Job Quest'], [40, '{\\an8}::. Persian translation: Morteza Raki .::']])).content;
    expect(card).not.toContain('Proudly');
    expect(card).not.toContain('Morteza');
    expect(card).not.toContain('NESTED');
    expect(card).toContain('Job Quest');
  });
  it('logs a translator marker as ai_marker, not as a scored credit', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const out = stripAds(file([[900, 'skip:sdh']])).content;
    expect(out).not.toContain('skip:sdh');
    const rules = log.mock.calls.map(c => JSON.parse(String(c[0]))).filter(e => e.text === 'skip:sdh').map(e => e.rule);
    expect(rules).toEqual(['ai_marker']);
  });
});

describe('shared library bodies', () => {
  it('turns an Aegisub script into SRT and removes credits', () => {
    const ass = `[Script Info]
; Script generated by Aegisub 3.4.2
; http://www.aegisub.org/
Title: Default Aegisub file
ScriptType: v4.00+

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,2,2,10,10,10,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,بيوري - CAPA :ترجمة
${ARABIC.map((t, i) => `Dialogue: 0,0:0${1 + i}:00.00,0:0${1 + i}:02.00,Default,,0,0,0,,${t}`).join('\n')}
`;
    const out = libraryBody(ass);
    expect(out).toContain('-->');
    expect(out).not.toContain('[Script Info]');
    expect(out).not.toContain('Aegisub');
    expect(out).not.toContain('CAPA');
    expect(out).toContain('هل رأيت السيارة الحمراء؟');
  });
  it('leaves a clean SRT as it is', () => {
    const srt = file([]);
    expect(libraryBody(srt)).toBe(srt);
  });
});

describe('TVsubtitles pages', () => {
  it('asks the slow site for a season page once and keeps it for the next episode', async () => {
    const { tvsubtitlesSearch, _resetTvsubtitlesPages } = await import('../src/tvsubtitles.js');
    _resetTvsubtitlesPages();
    const asked: string[] = [];
    const rows = '<tr><td>1x01</td><td><a href="subtitle-11.html"><img src="images/flags/ar.gif"></a></td></tr><tr><td>1x02</td><td><a href="subtitle-12.html"><img src="images/flags/ar.gif"></a></td></tr>';
    const fetcher = (async (url: string | URL | Request) => {
      const u = String(url); asked.push(u.replace(/^https?:\/\/[^/]+/, ''));
      if (u.includes('cinemeta')) return new Response(JSON.stringify({ meta: { name: 'Slow Show' } }), { headers: { 'content-type': 'application/json' } });
      if (u.endsWith('/search2.php')) return new Response('<a href="/tvshow-9.html">Slow Show (2001-2003)</a>');
      if (u.endsWith('/tvshow-9-1.html')) return new Response(rows);
      return new Response('', { status: 404 });
    }) as typeof fetch;
    expect((await tvsubtitlesSearch(fetcher, 'series', 'tt0000009', '1', '1', ['ar'])).map(r => r.id)).toEqual(['11']);
    expect((await tvsubtitlesSearch(fetcher, 'series', 'tt0000009', '1', '2', ['ar'])).map(r => r.id)).toEqual(['12']);
    expect(asked.filter(p => p === '/tvshow-9-1.html')).toHaveLength(1);
  });
  it('does not keep a page that failed', async () => {
    const { tvsubtitlesSearch, _resetTvsubtitlesPages } = await import('../src/tvsubtitles.js');
    _resetTvsubtitlesPages();
    let fail = true;
    const fetcher = (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes('cinemeta')) return new Response(JSON.stringify({ meta: { name: 'Flaky Show' } }), { headers: { 'content-type': 'application/json' } });
      if (u.endsWith('/search2.php')) return new Response('<a href="/tvshow-8.html">Flaky Show</a>');
      if (u.endsWith('/tvshow-8-1.html')) { if (fail) throw new Error('ECONNRESET'); return new Response('<tr><td>1x01</td><td><a href="subtitle-5.html"><img src="images/flags/ar.gif"></a></td></tr>'); }
      return new Response('', { status: 404 });
    }) as typeof fetch;
    await expect(tvsubtitlesSearch(fetcher, 'series', 'tt0000008', '1', '1', ['ar'])).rejects.toThrow();
    fail = false;
    expect((await tvsubtitlesSearch(fetcher, 'series', 'tt0000008', '1', '1', ['ar'])).map(r => r.id)).toEqual(['5']);
  });
});
