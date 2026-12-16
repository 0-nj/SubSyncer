import { publicFetch } from '../public-fetch.js';
import type { Gender } from './characters.js';

/**
 * Character genders from AniList (keyless GraphQL), for Japanese animation only: many anime wikis on Fandom have no
 * gender categories (Attack on Titan), AniList gives nearly every named character one. Two requests at most: the search,
 * then the characters of the matching entry and of its latest seasons (AniList has one entry per season, TMDB one per
 * show). Only an entry with the same title, a fitting format and the same year is used, never the nearest hit. Any
 * failure, a 429 included, means undefined.
 */
// Within the ~6 s the AI job waits for the cast list, TMDB included.
export const ANILIST_BUDGET_MS = 4500;
const ENDPOINT = 'https://graphql.anilist.co', MAX_BYTES = 1_000_000, MAX_SEQUELS = 2;
const MEDIA = 'id format status popularity startDate{year} title{romaji english native} synonyms';
const CAST = 'characters(sort:[ROLE,RELEVANCE,ID],perPage:25';
const CHARACTERS = 'fragment c on CharacterConnection{edges{role node{id gender name{full alternative alternativeSpoiler}}}}';
const FORMATS = { series: ['TV', 'TV_SHORT', 'ONA', 'OVA'], movie: ['MOVIE', 'OVA', 'ONA', 'SPECIAL'] };

export type AnimeTitle = { type: 'movie' | 'series'; title?: string; original?: string; year?: number };
/** gender null: AniList names one that is neither male nor female; undefined: not known. */
export type AnimeCharacter = { name: string; others: string[]; gender?: Gender | null; background: boolean };

const strings = (value: unknown): string[] => (Array.isArray(value) ? value : []).filter((s): s is string => typeof s === 'string' && !!s.trim());
/** Letters and digits only, the year in brackets off: «SPY×FAMILY» = «Spy x Family», «Hunter x Hunter (2011)» = «Hunter × Hunter». */
const titleKey = (title: unknown) => typeof title !== 'string' ? '' : title.replace(/\(\d{4}\)/g, '').replace(/×/g, 'x').normalize('NFKD').replace(/[̀-ͯ]/g, '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
/** What a later season adds to the show's title; anything else ("Junior High", "Brotherhood") is another work, a "Part 2" the same cast again. */
const SEASON_MARK = /^(?:the|final|season|\d{1,2}(?:st|nd|rd|th)?|i{2,3}|iv)+$/;

/** The entry that is this title and, for a series, its latest seasons; empty when none surely is. */
export function animeEntries(found: any[], wanted: AnimeTitle): number[] {
  const keys = new Set([wanted.title, wanted.original].map(titleKey).filter(Boolean));
  const media = found.filter(m => Number.isSafeInteger(m?.id) && FORMATS[wanted.type].includes(m.format));
  const titles = (m: any) => [m.title?.english, m.title?.romaji, m.title?.native].map(titleKey).filter(Boolean);
  const year = (m: any) => Number(m.startDate?.year) || 0;
  // A remake has the same title: the year tells them apart (one off: festivals, New Year premieres).
  const rank = (m: any) => (titles(m).some(t => keys.has(t)) ? 0 : 10) + FORMATS[wanted.type].indexOf(m.format) + (year(m) === wanted.year ? 0 : 0.5);
  const same = media.filter(m => (titles(m).some(t => keys.has(t)) || strings(m.synonyms).some(s => keys.has(titleKey(s)))) && (!wanted.year || Math.abs(year(m) - wanted.year) <= 1))
    .sort((a, b) => rank(a) - rank(b) || (b.popularity ?? 0) - (a.popularity ?? 0));
  const main = same[0];
  if (!main || (!wanted.year && new Set(same.map(m => m.id)).size > 1)) return [];
  if (wanted.type === 'movie') return [main.id];
  const bases = [...new Set([...keys, ...titles(main)])];
  const later = media.filter(m => m.id !== main.id && m.status !== 'NOT_YET_RELEASED' && m.format === main.format && year(m) >= year(main) && titles(m).some(t => bases.some(b => t.startsWith(b) && SEASON_MARK.test(t.slice(b.length)))));
  return [...new Set([main.id, ...later.sort((a, b) => year(b) - year(a)).map(m => m.id)])].slice(0, 1 + MAX_SEQUELS);
}

async function ask(query: string, variables: Record<string, unknown>, fetcher: typeof fetch, signal: AbortSignal): Promise<any> {
  const response = await fetcher(ENDPOINT, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }), redirect: 'error', signal, maxBytes: MAX_BYTES } as RequestInit);
  if (!response.ok) { await response.body?.cancel().catch(() => {}); throw Error('AniList ' + response.status); }
  return (await response.json() as any)?.data ?? {};
}

async function load(wanted: AnimeTitle, fetcher: typeof fetch, signal: AbortSignal): Promise<AnimeCharacter[] | undefined> {
  const searches = [...new Set([wanted.title, wanted.original].filter((t): t is string => !!titleKey(t)).map(t => t.slice(0, 150)))];
  if (!searches.length) return undefined;
  const found = await ask(`query(${searches.map((_, i) => `$s${i}:String`)}){${searches.map((_, i) => `s${i}:Page(perPage:15){media(search:$s${i},type:ANIME){${MEDIA}}}`).join(' ')}}`,
    Object.fromEntries(searches.map((s, i) => ['s' + i, s])), fetcher, signal);
  const byId = new Map<number, any>(searches.flatMap((_, i) => Array.isArray(found[`s${i}`]?.media) ? found[`s${i}`].media : []).map((m: any) => [m?.id, m]));
  const ids = animeEntries([...byId.values()], wanted);
  if (!ids.length) return undefined;
  const cast = await ask(`query{${ids.map((id, i) => `m${i}:Media(id:${id}){a:${CAST},page:1){...c}${i ? '' : ` b:${CAST},page:2){...c}`}}`).join(' ')}}${CHARACTERS}`, {}, fetcher, signal);
  const out = new Map<unknown, AnimeCharacter>();
  for (const edge of ids.flatMap((_, i) => ['a', 'b'].flatMap(page => { const edges = cast[`m${i}`]?.[page]?.edges; return Array.isArray(edges) ? edges : []; }))) {
    const node = edge?.node, full = node?.name?.full;
    if (typeof full !== 'string' || !full.trim() || out.has(node.id)) continue;
    const gender = node.gender === 'Male' ? 'm' : node.gender === 'Female' ? 'f' : node.gender ? null : undefined;
    // "Levi Ackerman (リヴァイ・アッカーマン)": the name without its Japanese spelling
    const others = [...strings(node.name.alternative), ...strings(node.name.alternativeSpoiler)].map(s => s.replace(/\s*\([^)]*\)/g, '').trim()).filter(Boolean);
    out.set(node.id, { name: full.replace(/\s+/g, ' ').trim(), others, gender, background: edge.role === 'BACKGROUND' });
  }
  return out.size ? [...out.values()] : undefined;
}

/** The anime's characters, main ones first; undefined when AniList has no sure match, on any failure or past the budget. */
export async function anilistCharacters(wanted: AnimeTitle, fetcher: typeof fetch = publicFetch as typeof fetch, budgetMs = ANILIST_BUDGET_MS): Promise<AnimeCharacter[] | undefined> {
  // never wait past the budget, even if a fetcher ignores the abort signal
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), budgetMs + 50); });
  try { return await Promise.race([load(wanted, fetcher, AbortSignal.timeout(budgetMs)).catch(() => undefined), late]); } finally { clearTimeout(timer); }
}

const nameWords = (name: string) => name.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/['’]/g, '').match(/[\p{L}\p{N}]+/gu) ?? [];
// Name order does not matter (Yeager Eren), nor long vowels (Yuuri = Yuri, Satou = Sato).
const fold = (name: string) => nameWords(name).map(w => w.replace(/ou/g, 'o').replace(/([aiueo])\1/g, '$1')).sort();

/**
 * The characters a cast name means: the one with that name, else with that alternative spelling (Eren Jaeger, Historia
 * Reiss), else whose names hold all its words, one from the full name (Zeke; Bertholdt Hoover for "Bertolt Hoover",
 * also "Bertholdt"). Several for a shared family name.
 */
export function matchCharacters(name: string, characters: AnimeCharacter[]): AnimeCharacter[] {
  const words = fold(name), key = words.join(' ');
  if (!key) return [];
  const full = characters.filter(c => fold(c.name).join(' ') === key);
  if (full.length) return full;
  const other = characters.filter(c => c.others.some(o => fold(o).join(' ') === key));
  if (other.length) return other;
  return characters.filter(c => { const own = new Set(fold(c.name)), all = new Set([...own, ...c.others.flatMap(fold)]); return words.some(w => w.length > 2 && own.has(w)) && words.every(w => all.has(w)); });
}
/** One gender for all of them; null when they differ (or one is neither), undefined when one is not known. */
export function sharedGender(characters: AnimeCharacter[]): Gender | null | undefined {
  const genders = new Set(characters.map(c => c.gender));
  if (genders.has(null) || (genders.has('m') && genders.has('f'))) return null;
  return genders.size === 1 ? [...genders][0] : undefined;
}
