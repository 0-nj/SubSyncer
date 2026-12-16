import { publicFetch } from '../public-fetch.js';
import { anilistCharacters, matchCharacters, sharedGender, type AnimeCharacter, type AnimeTitle } from './anilist.js';
import { fandomGenders } from './fandom.js';

/**
 * A short cast list with genders for the AI ("Walter White (m), Skyler White (f)"): Arabic (and every gendered
 * language) needs to know whether a person named in a line is a man or a woman. TMDB gives the character name and
 * the actor's gender (1 female, 2 male); for live action that is the character's. Animation does not use the actor's:
 * voice actors often play the other gender (Bart Simpson, Naruto); its genders come from the show's Fandom wiki
 * instead (fandom.ts, after AMS Localization, MIT) and, for anime, from AniList (anilist.ts), cached per show.
 * Unnamed roles ("Nurse", "Guard #2") are left out.
 * One title costs two or three TMDB requests, cached for a day; any failure means no list (the job goes on without it).
 */
export const MAX_CHARACTERS = 30, MAX_CHARACTER_TEXT = 800;
const TTL = 24 * 3600_000, FAILED_TTL = 10 * 60_000, ANIMATION = 16;
// Animation's list waits on Fandom and AniList, so it is a promise of its own: the title facts never wait for it.
type TitleInfo = { characters?: string; animatedCharacters?: Promise<string | undefined>; facts?: import('./terms/genre-terms.js').TitleFacts };
type ShowCache<T> = Map<string, { expires: number; value: Promise<T> }>;
const cache = new Map<string, { expires: number; value: Promise<TitleInfo | undefined> }>();
const fandomCache: ShowCache<Map<string, Gender>> = new Map(), anilistCache: ShowCache<AnimeCharacter[] | undefined> = new Map();

export type Gender = 'm' | 'f';
/** Role words that are not names: a character made only of these is an unnamed role. */
const GENERIC = new Set(('man woman men women boy girl kid child children baby guy lady old young little big older younger ' +
  'nurse doctor officer police cop guard soldier agent detective sergeant captain lieutenant waiter waitress bartender ' +
  'driver reporter patient student teacher customer clerk receptionist neighbor neighbour stranger passenger pilot ' +
  'priest judge lawyer prisoner inmate thug henchman security bouncer worker man\'s woman\'s mother father husband wife ' +
  'son daughter friend dancer singer host announcer narrator voice self himself herself themselves various additional ' +
  'background crowd member members girlfriend boyfriend messenger jock student bus emt paramedic the a an of at in on and #').split(' '));
export function characterName(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const name = raw.replace(/\((?:voice|uncredited|archive footage|credit only)[^)]*\)/gi, '').split(/\s+\/\s+/)[0]!.replace(/\s+/g, ' ').trim();
  if (!name || name.length > 40 || /[#\d]/.test(name) || /^(?:self|himself|herself|themselves|narrator)\b/i.test(name)) return undefined;
  const words = name.toLowerCase().replace(/[.,'"“”()-]/g, ' ').split(' ').filter(Boolean);
  // a role named after someone else ("Chad's Girlfriend", "Gus' Messenger") or only initials ("E.M.T") is not a name
  if (/\w(?:'s|s')\s/i.test(name) || !words.some(word => word.length >= 3)) return undefined;
  if (!words.length || words.every(word => GENERIC.has(word))) return undefined;
  if (!/\p{Lu}/u.test(name)) return undefined;
  return name;
}
const genderOf = (value: unknown) => value === 1 ? 'f' : value === 2 ? 'm' : undefined;
/** "Name (m), Name (f)" in billing order; a name listed with both genders is dropped. */
export function characterList(rows: Array<{ character: unknown; gender: unknown }>): string | undefined {
  const seen = new Map<string, string | null>(), order: string[] = [];
  for (const row of rows) {
    const name = characterName(row.character), gender = genderOf(row.gender);
    if (!name || !gender) continue;
    const key = name.toLowerCase(), had = seen.get(key);
    if (had === undefined) { seen.set(key, gender); order.push(name); } else if (had !== gender) seen.set(key, null);
  }
  const parts: string[] = [];
  let length = 0;
  for (const name of order) {
    const gender = seen.get(name.toLowerCase());
    if (!gender) continue;
    const part = `${name} (${gender})`;
    if (parts.length >= MAX_CHARACTERS || length + part.length + 2 > MAX_CHARACTER_TEXT) break;
    parts.push(part); length += part.length + 2;
  }
  return parts.length >= 2 ? parts.join(', ') : undefined;
}

async function tmdb(path: string, fetcher: typeof fetch): Promise<any> {
  const key = process.env.TMDB_API_KEY?.trim(), token = process.env.TMDB_ACCESS_TOKEN?.trim();
  if (!key && !token) throw Error('TMDB is not configured');
  const url = new URL('https://api.themoviedb.org/3/' + path);
  if (key) url.searchParams.set('api_key', key);
  const response = await fetcher(url.href, { headers: { Accept: 'application/json', ...(!key && token ? { Authorization: 'Bearer ' + token } : {}) }, signal: AbortSignal.timeout(5000) });
  if (!response.ok) { await response.body?.cancel().catch(() => {}); throw Error('TMDB ' + response.status); }
  return response.json();
}
/** One lookup per show a day, ten minutes after one that found nothing. */
function perShow<T>(store: ShowCache<T>, show: string, look: () => Promise<T>, found: (value: T) => boolean): Promise<T> {
  const hit = store.get(show);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = look();
  store.set(show, { value, expires: Date.now() + TTL });
  void value.then(v => { if (!found(v)) store.set(show, { value, expires: Date.now() + FAILED_TTL }); });
  while (store.size > 500) store.delete(store.keys().next().value!);
  return value;
}
/** An animated title's list with genders from its Fandom wiki and, for anime, AniList (both asked at once). */
async function animatedList(show: string, title: unknown, characters: unknown[], anime: AnimeTitle | undefined, fetcher: typeof fetch): Promise<string | undefined> {
  const names = [...new Set(characters.map(characterName).filter((n): n is string => !!n))];
  const [wiki, cast] = await Promise.all([
    names.length < 2 || typeof title !== 'string' ? new Map<string, Gender>() : perShow(fandomCache, show, () => fandomGenders(title, names, fetcher).catch(() => new Map<string, Gender>()), v => v.size > 0),
    anime ? perShow(anilistCache, show, () => anilistCharacters(anime, fetcher).catch(() => undefined), v => !!v) : undefined,
  ]);
  return characterList(mergeGenders(names, wiki, cast ?? []).map(([character, gender]) => ({ character, gender: gender === 'f' ? 1 : 2 })));
}
const BILLED_FIRST = 20, LEADING = 15;
/**
 * TMDB's names (the spelling English subtitles use) in billing order, then the characters only AniList has. A name the
 * two sources disagree on is left out: no gender is better than a wrong one. TMDB bills by episode count, so a long
 * show's bit parts would fill the list: AniList's leading characters (Eren's mother Carla) come before that tail.
 */
export function mergeGenders(names: string[], wiki: Map<string, Gender>, cast: AnimeCharacter[]): Array<[string, Gender]> {
  const out: Array<{ row: [string, Gender]; leads: boolean }> = [], listed = new Set<AnimeCharacter>(), leading = new Set(cast.slice(0, LEADING));
  for (const name of names) {
    const same = matchCharacters(name, cast), known = sharedGender(same), other = wiki.get(name);
    if (same.length === 1) listed.add(same[0]!);
    const gender = known === undefined ? other : known;
    if (gender && (!other || other === gender)) out.push({ row: [name, gender], leads: same.length === 1 && leading.has(same[0]!) });
  }
  // "Mikasa no Haha" (Mikasa's mother) is a description, not a name anybody says.
  for (const c of cast) if (c.gender && !c.background && !listed.has(c) && !/ no /.test(c.name)) out.push({ row: [c.name, c.gender], leads: leading.has(c) });
  const tail = out.slice(BILLED_FIRST);
  return [...out.slice(0, BILLED_FIRST), ...tail.filter(x => x.leads), ...tail.filter(x => !x.leads)].map(x => x.row);
}
const animated = (details: any) => Array.isArray(details?.genres) && details.genres.some((g: any) => g?.id === ANIMATION);

/** What to look for on AniList; undefined for animation that is not Japanese. */
const animeOf = (type: AnimeTitle['type'], details: any): AnimeTitle | undefined => {
  const facts = factsOf(details);
  return facts.anime ? { type, title: details.title ?? details.name, original: details.original_title ?? details.original_name, year: facts.year } : undefined;
};

/** Genres (English names), year and anime flag from the same TMDB details: which film-term packs a job uses. */
const factsOf = (details: any): import('./terms/genre-terms.js').TitleFacts => {
  const year = Number(String(details?.release_date ?? details?.first_air_date ?? '').slice(0, 4));
  return { genres: (Array.isArray(details?.genres) ? details.genres : []).map((g: any) => g?.name).filter((n: unknown): n is string => typeof n === 'string').slice(0, 10),
    ...(Number.isInteger(year) && year > 1880 ? { year } : {}), ...(animated(details) && details?.original_language === 'ja' ? { anime: true } : {}) };
};
/** The cast list for a movie (tt… / tmdb:…) or an episode (tt…:s:e / tmdb:…:s:e); undefined when there is none. */
export function castGenders(mediaId: string | undefined, mediaType: 'movie' | 'series' | undefined, fetcher: typeof fetch = publicFetch as typeof fetch): Promise<string | undefined> {
  return titleInfo(mediaId, mediaType, fetcher).then(info => info?.characters ?? info?.animatedCharacters);
}
/** Genres, year and anime flag of a movie or episode's show; undefined when TMDB has nothing. */
export function titleFacts(mediaId: string | undefined, mediaType: 'movie' | 'series' | undefined, fetcher: typeof fetch = publicFetch as typeof fetch): Promise<import('./terms/genre-terms.js').TitleFacts | undefined> {
  return titleInfo(mediaId, mediaType, fetcher).then(info => info?.facts);
}
function titleInfo(mediaId: string | undefined, mediaType: 'movie' | 'series' | undefined, fetcher: typeof fetch): Promise<TitleInfo | undefined> {
  const match = /^(tt\d{1,10}|tmdb:\d{1,10})(?::(\d{1,4}):(\d{1,5}))?$/.exec(mediaId ?? '');
  if (!match || !mediaType) return Promise.resolve(undefined);
  const cacheKey = mediaType + ':' + mediaId, hit = cache.get(cacheKey);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = (async () => {
    const [, base, season, episode] = match;
    let id = base!.startsWith('tmdb:') ? Number(base!.slice(5)) : 0;
    if (!id) {
      const found = await tmdb(`find/${base}?external_source=imdb_id`, fetcher);
      id = Number((mediaType === 'series' ? found?.tv_results : found?.movie_results)?.[0]?.id);
    }
    if (!Number.isSafeInteger(id) || id < 1) return undefined;
    if (mediaType === 'movie') {
      const details = await tmdb(`movie/${id}?append_to_response=credits`, fetcher);
      if (animated(details)) return { facts: factsOf(details), animatedCharacters: animatedList('movie:' + id, details?.title, (details?.credits?.cast ?? []).map((c: any) => c?.character), animeOf('movie', details), fetcher).catch(() => undefined) };
      return { facts: factsOf(details), characters: characterList((details?.credits?.cast ?? []).map((c: any) => ({ character: c?.character, gender: c?.gender }))) };
    }
    const details = await tmdb(`tv/${id}?append_to_response=aggregate_credits`, fetcher);
    if (animated(details)) return { facts: factsOf(details), animatedCharacters: animatedList('tv:' + id, details?.name, (details?.aggregate_credits?.cast ?? []).flatMap((c: any) => (Array.isArray(c?.roles) ? c.roles : []).map((r: any) => r?.character)), animeOf('series', details), fetcher).catch(() => undefined) };
    // The episode's own cast and guests first (who is in this episode), then the show's regulars by episode count.
    const episodeCast = season && episode ? await tmdb(`tv/${id}/season/${Number(season)}/episode/${Number(episode)}/credits`, fetcher).catch(() => null) : null;
    const rows = [
      ...[...(episodeCast?.cast ?? []), ...(episodeCast?.guest_stars ?? [])].map((c: any) => ({ character: c?.character, gender: c?.gender })),
      ...(details?.aggregate_credits?.cast ?? []).flatMap((c: any) => (Array.isArray(c?.roles) ? c.roles : []).map((r: any) => ({ character: r?.character, gender: c?.gender }))),
    ];
    return { facts: factsOf(details), characters: characterList(rows) };
  })().catch(() => undefined);
  cache.set(cacheKey, { value, expires: Date.now() + TTL });
  // no list (an error, animation, nothing named): asked again after ten minutes, not a day
  void value.then(info => { if (info?.characters === undefined) cache.set(cacheKey, { value, expires: Date.now() + FAILED_TTL }); });
  while (cache.size > 2000) cache.delete(cache.keys().next().value!);
  return value;
}
