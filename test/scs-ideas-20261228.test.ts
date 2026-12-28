import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockNetwork } from './mock-network.js';
import { fetchUpstreams, rememberKey, resetUpstreamMemory } from '../src/upstream/fetch.js';
import { INCLUDED_OPENSUBTITLES } from '../src/included-sources.js';
import { compareNumbering, flatEpisode, placeOf, resetSiteSeasons, siteNumbering, withoutClash } from '../src/site-seasons.js';
import { napisy24Rows, napisy24Search, withoutStyleCodes } from '../src/napisy24.js';
import { openSubtitlesLanguages, canonicalLanguage } from '../src/languages.js';
import { thesubtitledbSearch } from '../src/thesubtitledb.js';
import { existsSync } from 'node:fs';
import { activeBuiltinPosters, builtinPosters, landingPosters } from '../src/landing-posters.js';
import { configurePage } from '../src/configure.js';
import { episodeMatch } from '../src/score/score.js';

const json = (value: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(value), { status, headers });
const row = (id: string) => ({ subtitles: [{ id, url: `https://cdn.example/${id}.srt`, lang: 'eng' }] });
const film = (id: string, file = '') => `/subtitles/movie/${id}${file ? '/filename=' + file : ''}.json`;

describe('free OpenSubtitles addon: remembered lists and rest after 429', () => {
  beforeEach(() => { resetUpstreamMemory(); vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  const ask = (path: string) => fetchUpstreams([INCLUDED_OPENSUBTITLES], path);

  it('uses one request for viewers with different files, and keeps file hashes apart', async () => {
    const net = vi.fn(async () => json(row('a'))); mockNetwork(net);
    await ask(film('tt1', 'A.mkv')); expect((await ask(film('tt1', 'B.mkv'))).subtitles).toHaveLength(1);
    expect(net).toHaveBeenCalledTimes(1);
    expect(rememberKey('/subtitles/movie/tt1/videoHash=x&filename=a.mkv.json')).not.toBe(rememberKey(film('tt1')));
  });
  it('asks nothing while it rests, serves the older list meanwhile, then asks again', async () => {
    let limited = false; const net = vi.fn(async () => limited ? json({}, 429, { 'retry-after': '600' }) : json(row('a'))); mockNetwork(net);
    await ask(film('tt1'));
    await vi.advanceTimersByTimeAsync(7 * 3600_000); limited = true;
    expect((await ask(film('tt1'))).subtitles).toHaveLength(1); expect(net).toHaveBeenCalledTimes(2);
    expect((await ask(film('tt2'))).failed).toEqual([{ base: INCLUDED_OPENSUBTITLES, error: 'HTTP 429' }]);
    expect(net).toHaveBeenCalledTimes(2);
    // another file of the title known: its list is better than none
    expect((await ask('/subtitles/movie/tt1/videoHash=abc.json')).subtitles).toHaveLength(1); expect(net).toHaveBeenCalledTimes(2);
    limited = false; await vi.advanceTimersByTimeAsync(601_000);
    expect((await ask(film('tt2'))).subtitles).toHaveLength(1); expect(net).toHaveBeenCalledTimes(3);
  });
  it('does not remember the lists of a viewer\'s own addon', async () => {
    const net = vi.fn(async () => json(row('a'))); mockNetwork(net);
    await fetchUpstreams(['https://own.example'], film('tt1')); await vi.advanceTimersByTimeAsync(31_000);
    await fetchUpstreams(['https://own.example'], film('tt1')); expect(net).toHaveBeenCalledTimes(2);
  });
});

describe('anime seasons as the subtitle sites cut them', () => {
  const own = { 1: 170, 2: 13 }, site = { 1: 51, 2: 51, 3: 52, 4: 16, 5: 13 };
  it('finds the sites\' place of an episode of one long season', () => {
    expect(compareNumbering(own, site, 1, 119)).toEqual({ running: 119, alternate: { season: 3, episode: 17 } });
    expect(compareNumbering(own, site, 1, 155).alternate).toEqual({ season: 4, episode: 1 });
    expect(compareNumbering(own, site, 1, 40)).toEqual({});
  });
  it('sees that the requested number is another episode there', () => {
    expect(compareNumbering(own, site, 2, 8)).toEqual({ running: 178, alternate: { season: 5, episode: 8 }, clash: 59 });
  });
  it('gives nothing when the counts only drift, or a season is missing', () => {
    expect(compareNumbering({ 1: 12, 2: 12 }, { 1: 13, 2: 12 }, 2, 1)).toEqual({});
    expect(compareNumbering({ 1: 13, 2: 12 }, { 1: 12, 2: 12 }, 1, 13)).toEqual({});
    expect(compareNumbering({ 2: 12 }, site, 2, 1)).toEqual({});
    expect(placeOf({ 1: 24, 2: 23, 3: 12 }, 60)).toBeUndefined();
  });
  it('drops the other episode\'s files, keeps the requested one\'s', () => {
    const names = ['Black Clover - 059 [BD]', '[HorribleSubs] Black Clover - 59 [1080p]', 'Black Clover (TV) - S01E59 [720p]', '[Judas] Black Clover - S02E08 (059)', 'WEB', 'Black.Clover.S02E08.1080p.CR.WEB-DL.AAC2.0', 'Black Clover - 178'];
    expect(withoutClash(names, { running: 178, clash: 59 }, 2, 8, n => n)).toEqual(names.slice(5));
    expect(withoutClash(['WEB', 'Show S02E08'], { running: 178, clash: 59 }, 2, 8, n => n)).toHaveLength(2);
    expect(withoutClash(names, {}, 2, 8, n => n)).toHaveLength(names.length);
  });
  it('matches a file named by either numbering', () => {
    const p = (season: number | undefined, episode: number) => ({ parser: 'general' as const, season, episode });
    expect(episodeMatch(p(3, 17), { season: 1, episode: 119 }, undefined, { season: 3, episode: 17 })).toBe('match');
    expect(episodeMatch(p(2, 17), { season: 1, episode: 119 }, undefined, { season: 3, episode: 17 })).toBe('mismatch');
    expect(episodeMatch(p(1, 57), { season: 3, episode: 10 }, 57)).toBe('match');
    expect(episodeMatch(p(1, 56), { season: 3, episode: 10 }, 57)).toBe('mismatch');
  });
  it('reads both lists for anime only', async () => {
    resetSiteSeasons();
    const videos = [...Array.from({ length: 170 }, (_, i) => ({ season: 1, episode: i + 1 })), ...Array.from({ length: 13 }, (_, i) => ({ season: 2, episode: i + 1 }))];
    const net = vi.fn(async (url: any) => String(url).includes('cinemeta') ? json({ meta: { name: 'Black Clover', videos } })
      : json({ seasons: Object.entries(site).map(([s, n]) => ({ season: Number(s), episodes: Array.from({ length: n }, (_, i) => ({ episode: i + 1 })) })) })) as any;
    expect((await siteNumbering(net, 'tt7441658', 1, 119)).alternate).toEqual({ season: 3, episode: 17 });
    const calls = net.mock.calls.length;
    expect(await siteNumbering(net, 'tt0903747', 1, 5)).toEqual({}); expect(net.mock.calls.length).toBe(calls);
    // listed as one season by a TMDB addon, past Cinemeta's first season
    expect(await flatEpisode(net, 'tt7441658', 1, 172)).toEqual({ season: 2, episode: 2 });
    expect(await flatEpisode(net, 'tt7441658', 1, 119)).toBeUndefined();
  });
});

describe('Napisy24', () => {
  const item = (o: Record<string, string>) => '<subtitle>' + Object.entries(o).map(([k, v]) => `<${k}>${v}</${k}>`).join('<br>') + '</subtitle>';
  it('reads a film: Polish, one disc, the right film', () => {
    const base = { id: '1', title: 'Film', imdb: 'tt1', release: 'A.720p; B.1080p', language: 'pl', cd: '1' };
    const rows = napisy24Rows([item(base), item({ ...base, id: '2', language: 'en' }), item({ ...base, id: '3', cd: '2' }), item({ ...base, id: '4', imdb: 'tt2' })].join('\n'), 'tt1');
    expect(rows).toEqual([{ id: '1', language: 'pl', release: 'Film A.720p / B.1080p', url: 'https://napisy24.pl/run/pages/download.php?napisId=1&typ=sr' }]);
  });
  it('reads an episode filed under the episode\'s own IMDb id, not another show of a similar name', () => {
    const base = { id: '1', title: 'Game of Thrones 5x03', season: '5', episode: '3', imdb: 'tt3866836', year: '2015', release: 'HDTV', language: 'pl', cd: '1' };
    const show = { name: 'Game of Thrones', year: 2011, season: 5, episode: 3 };
    expect(napisy24Rows([item(base), item({ ...base, id: '2', title: 'My Game of Thrones 5x03' }), item({ ...base, id: '3', year: '1999' }), item({ ...base, id: '4', title: 'Game of Thrones 5x04', episode: '4' })].join(''), 'tt0944947', show).map(r => r.id)).toEqual(['1']);
  });
  it('removes style codes, keeps the text', () => expect(withoutStyleCodes('{y:u}<i>GRA O TRON</i> {\\an8}{ok}')).toBe('<i>GRA O TRON</i> {\\an8}{ok}'));
  it('asks nothing for other languages', async () => { const net = vi.fn(); expect(await napisy24Search(net as any, 'movie', 'tt1', undefined, undefined, ['ar'])).toEqual([]); expect(net).not.toHaveBeenCalled(); });
});

describe('Latin American Spanish', () => {
  it('is asked for and listed as Spanish', async () => {
    expect(openSubtitlesLanguages('es')).toEqual(['ea', 'es', 'sp']); expect(openSubtitlesLanguages('ar')).toEqual(['ar']); expect(canonicalLanguage('ea')).toBe('es');
    const net = vi.fn(async (url: any) => { const lang = new URL(String(url)).searchParams.get('lang')!; return json({ subtitles: { items: [{ id: lang === 'ea' ? 2 : 1, language: lang, format: 'srt', release_name: lang }] } }); });
    expect((await thesubtitledbSearch(net as any, 'movie', 'tt777001', undefined, undefined, ['es'])).map(r => [r.id, r.language])).toEqual([['1', 'es'], ['2', 'es']]);
  });
});

describe('built-in sources on the Setup page', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('has a poster file for every source, and shows only the ones searched here', () => {
    for (const p of [...landingPosters, ...builtinPosters]) expect(existsSync('assets/landing-posters/' + p.poster.split('/').at(-1)), p.poster).toBe(true);
    vi.stubEnv('DISABLED_SOURCES', 'gestdown'); vi.stubEnv('YIFY_SOURCE', ''); vi.stubEnv('COMMUNITY_SUBTITLES_BASE', '');
    const names = activeBuiltinPosters().map(p => p.source);
    expect(names).toContain('napisy24'); for (const off of ['gestdown', 'yify', 'community']) expect(names).not.toContain(off);
  });
  it('explains them in both languages, with one readable copy of the posters', () => {
    const html = configurePage({} as any);
    expect(html).toContain('data-i="builtinTitle">Built-in sources'); expect(html).toContain("builtinTitle:'المصادر المدمجة'");
    expect(html.match(/alt="TheSubtitleDB"/g)).toHaveLength(1);
  });
});
