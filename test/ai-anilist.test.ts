import { afterEach, describe, expect, it, vi } from 'vitest';
import { anilistCharacters, animeEntries, matchCharacters, sharedGender, type AnimeCharacter } from '../src/ai/anilist.js';
import { castGenders, mergeGenders, titleFacts } from '../src/ai/characters.js';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
afterEach(() => { vi.unstubAllEnvs(); });

const media = (id: number, format: string, year: number, english: string | null, romaji: string, native: string, more: object = {}) =>
  ({ id, format, status: 'FINISHED', popularity: 1000, startDate: { year }, title: { english, romaji, native }, synonyms: [], ...more });
// as AniList answers «Attack on Titan» (2026-12-16)
const TITAN = [
  media(16498, 'TV', 2013, 'Attack on Titan', 'Shingeki no Kyojin', '進撃の巨人', { synonyms: ['SnK', 'AoT'] }),
  media(110277, 'TV', 2020, 'Attack on Titan Final Season', 'Shingeki no Kyojin: The Final Season', '進撃の巨人 The Final Season'),
  media(20958, 'TV', 2017, 'Attack on Titan Season 2', 'Shingeki no Kyojin Season 2', '進撃の巨人 Season２'),
  media(99147, 'TV', 2018, 'Attack on Titan Season 3', 'Shingeki no Kyojin Season 3', '進撃の巨人 Season３'),
  media(131681, 'TV', 2022, 'Attack on Titan Final Season Part 2', 'Shingeki no Kyojin: The Final Season Part 2', '進撃の巨人 The Final Season Part 2'),
  media(18397, 'OVA', 2013, 'Attack on Titan OVA', 'Shingeki no Kyojin OVA', '進撃の巨人 OVA'),
  media(21281, 'TV', 2015, 'Attack on Titan: Junior High', 'Shingeki! Kyojin Chuugakkou', '進撃！巨人中学校'),
];
const edge = (id: number, gender: string | null, full: string, alternative: string[] = [], alternativeSpoiler: string[] = [], role = 'SUPPORTING') => ({ role, node: { id, gender, name: { full, alternative, alternativeSpoiler } } });
const EREN = edge(1, 'Male', 'Eren Yeager', ['Eren Jaeger', 'Eren Jäger', 'Suicidal Maniac'], ['Attack Titan'], 'MAIN');
const TITAN_CAST = [EREN, edge(2, 'Female', 'Mikasa Ackerman', [], [], 'MAIN'), edge(3, 'Male', 'Armin Arlert', ['Armin Arlelt'], [], 'MAIN'),
  edge(4, 'Male', 'Levi', ['Captain Levi'], ['Levi Ackerman (リヴァイ・アッカーマン)']), edge(5, 'Male', 'Bertolt Hoover', ['Bertholdt']), edge(6, 'Male', 'Hannes'), edge(7, 'Female', 'Carla Yeager'),
  edge(8, 'Female', 'Krista Lenz', ['Christa'], ['Historia Reiss (ヒストリア・レイス)']), edge(9, null, 'Hange Zoe', ['Hange Zoë']), edge(10, 'Female', 'Mikasa no Haha'), edge(11, 'Male', 'Passer Byson', [], [], 'BACKGROUND')];
const ch = (name: string, gender?: 'm' | 'f' | null, ...others: string[]): AnimeCharacter => ({ name, others, gender, background: false });

/** AniList's two answers: the search, then the characters (the first entry's, and later seasons'). */
function anilist(found: unknown[], first: unknown[], later: unknown[] = []) {
  const asked: any[] = [];
  return { asked, answer: (init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)); asked.push(body);
    if (body.query.includes('Page(')) return json({ data: Object.fromEntries(Object.keys(body.variables).map(k => [k, { media: found }])) });
    const ids = [...body.query.matchAll(/(m\d):Media\(id:(\d+)\)/g)];
    return json({ data: Object.fromEntries(ids.map((m, i) => [m[1], i ? { a: { edges: later } } : { a: { edges: first }, b: { edges: [] } }])) });
  } };
}

describe('AniList genders for anime', () => {
  it('takes the entry with this title and year, and its latest seasons', () => {
    const wanted = { type: 'series' as const, title: 'Attack on Titan', original: '進撃の巨人', year: 2013 };
    expect(animeEntries(TITAN, wanted)).toEqual([16498, 110277, 99147]);
    expect(animeEntries([...TITAN, media(5, 'TV', 2027, 'Attack on Titan Season 9', 'x', 'y', { status: 'NOT_YET_RELEASED' })], wanted)).toEqual([16498, 110277, 99147]);
    expect(animeEntries(TITAN, { ...wanted, type: 'movie' })).toEqual([]);
    expect(animeEntries(TITAN, { ...wanted, title: 'Titan', original: 'タイタン' })).toEqual([]);
    expect(animeEntries(TITAN, { ...wanted, title: undefined, original: undefined })).toEqual([]);
  });
  it('tells a remake by its year and reads × as x; never guesses', () => {
    const hunter = [media(136, 'TV', 1999, 'Hunter x Hunter', 'HUNTER×HUNTER', 'ハンター×ハンター'), media(11061, 'TV', 2011, 'Hunter x Hunter (2011)', 'HUNTER×HUNTER (2011)', 'ハンター×ハンター (2011)')];
    expect(animeEntries(hunter, { type: 'series', title: 'Hunter x Hunter', year: 2011 })).toEqual([11061]);
    expect(animeEntries(hunter, { type: 'series', title: 'Hunter × Hunter', year: 1999 })).toEqual([136]);
    expect(animeEntries(hunter, { type: 'series', title: 'Hunter x Hunter', year: 2005 })).toEqual([]);
    expect(animeEntries(hunter, { type: 'series', title: 'Hunter x Hunter' })).toEqual([]);
    const fma = [media(121, 'TV', 2003, 'Fullmetal Alchemist', 'Hagane no Renkinjutsushi', '鋼の錬金術師'), media(5114, 'TV', 2009, 'Fullmetal Alchemist: Brotherhood', 'Hagane no Renkinjutsushi: FULLMETAL ALCHEMIST', '鋼の錬金術師 FULLMETAL ALCHEMIST')];
    expect(animeEntries(fma, { type: 'series', title: 'Fullmetal Alchemist', year: 2003 })).toEqual([121]);
  });
  it('matches spellings, name order and single names', () => {
    const cast = [ch('Eren Yeager', 'm', 'Eren Jaeger'), ch('Zeke Yeager', 'm'), ch('Carla Yeager', 'f'), ch('Bertolt Hoover', 'm', 'Bertholdt'), ch('Yuuri Briar', 'm'), ch('Ling Yao', 'm', 'Greed'), ch('Greed')];
    const names = (name: string) => matchCharacters(name, cast).map(c => c.name);
    expect(names('Eren Jaeger')).toEqual(['Eren Yeager']);
    expect(names('Yeager Eren')).toEqual(['Eren Yeager']);
    expect(names('Zeke')).toEqual(['Zeke Yeager']);
    expect(names('Bertholdt Hoover')).toEqual(['Bertolt Hoover']);
    expect(names('Yuri Briar')).toEqual(['Yuuri Briar']);
    expect(names('Greed')).toEqual(['Greed']); // his own name before another's alternative
    expect(names('Grisha Yeager')).toEqual([]);
    expect(names('Yeagerist')).toEqual([]);
    expect(sharedGender(matchCharacters('Yeager', cast))).toBeNull();
    expect(sharedGender([])).toBeUndefined();
  });
  it('merges with the wiki: either source fills, a conflict is left out, AniList-only names follow', () => {
    const cast = [ch('Anna Lee', 'f'), ch('Ben Ray', 'm'), ch('Cleo', undefined), ch('Envy', null), ch('Dora Kim', 'f')];
    expect(mergeGenders(['Ben Ray', 'Anna Lee', 'Cleo', 'Envy', 'Finn'], new Map([['Anna Lee', 'm'], ['Cleo', 'f'], ['Envy', 'm'], ['Finn', 'm']] as const), cast))
      .toEqual([['Ben Ray', 'm'], ['Cleo', 'f'], ['Finn', 'm'], ['Dora Kim', 'f']]);
  });
  it('puts leading characters TMDB bills late or not at all before the bit parts', () => {
    const roles = Array.from({ length: 35 }, (_, i) => 'Role ' + String.fromCharCode(65 + i % 26) + 'x'.repeat(2 + i));
    const list = mergeGenders([...roles, 'Hannes'], new Map(roles.map(r => [r, 'm'] as const)), [ch('Carla Yeager', 'f'), ch('Hannes', 'm')]).map(([name]) => name);
    expect(list.slice(19, 23)).toEqual([roles[19], 'Hannes', 'Carla Yeager', roles[20]]);
    expect(list.length).toBe(37);
  });
  it('gives Attack on Titan its list without a useful wiki, once per show', async () => {
    vi.stubEnv('TMDB_API_KEY', 'tmdb-test');
    const server = anilist(TITAN, TITAN_CAST, [EREN, edge(20, 'Female', 'Gabi Braun')]);
    const role = (character: string) => ({ gender: 1, roles: [{ character: character + ' (voice)' }] });
    const fetcher = (async (raw: string, init?: RequestInit) => {
      const u = new URL(raw);
      if (u.pathname === '/3/find/tt2560140') return json({ tv_results: [{ id: 1429 }] });
      if (u.pathname === '/3/tv/1429') return json({ name: 'Attack on Titan', original_name: '進撃の巨人', original_language: 'ja', first_air_date: '2013-04-07', genres: [{ id: 16, name: 'Animation' }],
        aggregate_credits: { cast: ['Armin Arlert', 'Eren Jaeger', 'Mikasa Ackerman', 'Hange Zoë', 'Levi', 'Historia Reiss', 'Bertholdt Hoover', 'Marleyan Soldier'].map(role) } });
      if (u.href === 'https://graphql.anilist.co/') { expect(init?.method).toBe('POST'); expect([...new Headers(init?.headers).keys()]).toEqual(['accept', 'content-type']); return server.answer(init); }
      throw Error('unexpected ' + raw); // the wiki is down
    }) as typeof fetch;
    expect(await castGenders('tt2560140:1:1', 'series', fetcher)).toBe('Armin Arlert (m), Eren Jaeger (m), Mikasa Ackerman (f), Levi (m), Historia Reiss (f), Bertholdt Hoover (m), Hannes (m), Carla Yeager (f), Gabi Braun (f)');
    expect(await castGenders('tt2560140:1:2', 'series', fetcher)).toContain('Mikasa Ackerman (f)');
    expect(server.asked.length).toBe(2);
    expect(server.asked[0].variables).toEqual({ s0: 'Attack on Titan', s1: '進撃の巨人' });
  });
  it('asks nothing for animation that is not Japanese', async () => {
    vi.stubEnv('TMDB_API_KEY', 'tmdb-test');
    const hosts: string[] = [];
    const fetcher = (async (raw: string) => {
      const u = new URL(raw); hosts.push(u.host);
      if (u.pathname === '/3/movie/77') return json({ title: 'Some Toon', original_language: 'en', genres: [{ id: 16 }], credits: { cast: [{ character: 'Anna Lee' }, { character: 'Ben Ray' }] } });
      throw Error('unexpected ' + raw);
    }) as typeof fetch;
    expect(await castGenders('tmdb:77', 'movie', fetcher)).toBeUndefined();
    expect(hosts).not.toContain('graphql.anilist.co');
  });
  it('gives nothing on a 429, an error or a bad answer, and never waits past its budget', async () => {
    const wanted = { type: 'series' as const, title: 'Attack on Titan', year: 2013 };
    let calls = 0;
    expect(await anilistCharacters(wanted, (async () => { calls++; return json({ errors: [{ status: 429 }] }, 429); }) as typeof fetch)).toBeUndefined();
    expect(calls).toBe(1);
    expect(await anilistCharacters(wanted, (async () => { throw Error('down'); }) as typeof fetch)).toBeUndefined();
    for (const body of [{}, { data: null }, { data: { s0: null } }, { data: { s0: { media: [null, {}, 5] } } }]) expect(await anilistCharacters(wanted, (async () => json(body)) as typeof fetch)).toBeUndefined();
    const started = Date.now();
    expect(await anilistCharacters(wanted, (async () => new Promise<Response>(() => {})) as typeof fetch, 200)).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(2000);
  });
  it('does not hold up the title facts', async () => {
    vi.stubEnv('TMDB_API_KEY', 'tmdb-test');
    const fetcher = (async (raw: string) => new URL(raw).host === 'api.themoviedb.org'
      ? json({ title: 'Slow Anime', original_language: 'ja', release_date: '2020-01-01', genres: [{ id: 16, name: 'Animation' }], credits: { cast: [] } }) : new Promise<Response>(() => {})) as typeof fetch;
    const started = Date.now();
    expect(await titleFacts('tmdb:78', 'movie', fetcher)).toEqual({ genres: ['Animation'], year: 2020, anime: true });
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
