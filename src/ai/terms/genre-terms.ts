import { AMS_TERM_PACKS } from './ams-data.js';

/**
 * Film and TV terms the AI tends to translate word for word ("stakeout" ≠ ستيك). Data from AMS Localization (MIT,
 * see LICENSE.mit); matching written here. Packs follow the title's TMDB genres and year; only the terms that occur
 * in a batch's English go into that request, so a batch without any costs nothing.
 */
export interface TermEntry {
  means?: string;
  ar?: string[];
  forbidden?: string[];
  variants?: string[];
  /** Context words one of which must be near (ambiguous words such as "walk" in baseball). */
  when?: string[];
  /** Words in the same line that mark the ordinary sense: no rule then. */
  unless?: string[];
  /** Unambiguous: useful in every genre. */
  cross_genre?: boolean;
  case_sensitive?: boolean;
}
export interface TitleFacts { genres?: string[]; year?: number; anime?: boolean }

const GENRE_PACKS: Record<string, string[]> = {
  'crime': ['police_crime', 'street_slang'], 'action': ['police_crime', 'street_slang'], 'action & adventure': ['police_crime', 'street_slang'],
  'thriller': ['police_crime'], 'mystery': ['police_crime'], 'war': ['military_war'], 'war & politics': ['military_war'],
  'science fiction': ['scifi_space'], 'sci-fi & fantasy': ['scifi_space', 'fantasy'], 'fantasy': ['fantasy'], 'horror': ['horror'],
  'romance': ['romance'], 'western': ['western'], 'comedy': ['street_slang'],
};
const ANIME_PACKS = new Set(['fantasy', 'scifi_space', 'romance', 'horror', 'sports', 'military_war']);

/** Pack names for a title: general + legal/medical always, then genres, era and anime. */
export function termPacksFor(facts: TitleFacts = {}): string[] {
  const names = ['general', 'legal_medical'];
  if (facts.anime) names.push('anime');
  for (const genre of facts.genres ?? []) for (const pack of GENRE_PACKS[genre.trim().toLowerCase()] ?? []) if (!facts.anime || ANIME_PACKS.has(pack)) names.push(pack);
  if (facts.year && !facts.anime) {
    if (facts.year < 1965) { names.push('old_hollywood'); return [...new Set(names.filter(name => name !== 'street_slang'))]; }
    if (facts.year >= 2012) names.push('modern_slang');
  }
  return [...new Set(names)].filter(name => AMS_TERM_PACKS[name]);
}

export interface Term extends TermEntry { term: string; pack: string; cross: boolean }
const loaded = new Map<string, Term[]>();
/** The packs' entries, then unambiguous (cross_genre) entries of every other pack; the first pack naming a term wins. */
export function termsFor(packs: string[], facts: TitleFacts = {}): Term[] {
  const key = JSON.stringify([packs, !!facts.anime, (facts.year ?? 2000) < 1965]);
  const hit = loaded.get(key); if (hit) return hit;
  const seen = new Set<string>(), out: Term[] = [];
  const add = (pack: string, cross: boolean) => { for (const [term, entry] of Object.entries(AMS_TERM_PACKS[pack] ?? {})) if (!seen.has(term) && (!cross || entry.cross_genre)) { seen.add(term); out.push({ ...entry, term, pack, cross }); } };
  for (const pack of packs) add(pack, false);
  for (const pack of Object.keys(AMS_TERM_PACKS)) {
    if (packs.includes(pack) || (pack === 'anime' && !facts.anime) || (pack === 'modern_slang' && (facts.year ?? 2000) < 1965)) continue;
    add(pack, true);
  }
  loaded.set(key, out); if (loaded.size > 50) loaded.delete(loaded.keys().next().value!);
  return out;
}

const patterns = new Map<string, RegExp>();
/** Whole-word English phrase; "-san" style entries attach to a name; short all-caps abbreviations match their case. */
function englishPattern(phrase: string, caseSensitive = false): RegExp {
  const key = phrase + '\0' + caseSensitive; let re = patterns.get(key);
  if (re) return re;
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (phrase.startsWith('-')) re = new RegExp(`\\w${escape(phrase)}(?!\\w)`, 'i');
  else {
    const flags = caseSensitive || (phrase === phrase.toUpperCase() && /[A-Z]/.test(phrase) && phrase.length <= 5) ? '' : 'i';
    re = new RegExp(`${/^\w/.test(phrase) ? '(?<!\\w)' : ''}${phrase.split(' ').map(escape).join('\\s+')}(?!\\w)`, flags);
  }
  patterns.set(key, re); if (patterns.size > 5000) patterns.delete(patterns.keys().next().value!);
  return re;
}
const plainEnglish = (text: string) => text.replace(/<[^<>]*>|\{[^{}]*\}/g, ' ').replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
const anyOf = (phrases: string[] | undefined, text: string, caseSensitive = false) => !!phrases?.some(p => p && englishPattern(p, caseSensitive).test(text));
/** The term (or a variant) is used in this line in the sense the entry describes. `nearby`: lines around it. */
export function termUsed(entry: Term, line: string, nearby = ''): boolean {
  const text = plainEnglish(line);
  if (!anyOf([entry.term, ...(entry.variants ?? [])], text, !!entry.case_sensitive)) return false;
  if (anyOf(entry.unless, text)) return false;
  if (entry.when?.length && !anyOf(entry.when, text + ' ' + plainEnglish(nearby))) return false;
  return true;
}

/** Up to `limit` terms used in these cues (each with the lines around it for `when`), riskiest first. */
export function termsInCues(terms: Term[], cues: Array<{ id: number; text: string }>, around: Array<{ text: string }> = [], limit = 20): Array<{ term: Term; ids: number[] }> {
  const all = [...around.map(c => c.text), ...cues.map(c => c.text)].join(' ');
  const found: Array<{ term: Term; ids: number[] }> = [];
  for (const term of terms) {
    const ids = cues.filter(cue => termUsed(term, cue.text, all)).map(cue => cue.id);
    if (ids.length) found.push({ term, ids });
  }
  const rank = (t: Term) => [t.cross ? 1 : 0, t.pack === 'general' || t.pack === 'legal_medical' ? 1 : 0, t.forbidden?.length ? 0 : 1, /[ -]/.test(t.term) ? 0 : 1];
  found.sort((a, b) => { const x = rank(a.term), y = rank(b.term); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i]! - y[i]!; return 0; });
  return found.slice(0, limit);
}

/** What the prompt gets for one term: "stakeout: عملية مراقبة سرية → مراقبة سرية / كمين مراقبة (not: ستيك)". */
export function termHint(term: Term): string {
  const good = term.ar?.length ? ' → ' + term.ar.slice(0, 3).join(' / ') : '', bad = term.forbidden?.length ? ' (not: ' + term.forbidden.slice(0, 4).join('، ') + ')' : '';
  return (term.term + ': ' + (term.means ?? '') + good + bad).slice(0, 220);
}

/** Alef forms, taa marbuta, alef maqsura and diacritics folded, so forbidden words match however they are spelled. */
export function foldArabic(text: string): string {
  return text.replace(/[ً-ٰٟـ]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
}
const forbiddenPatterns = new Map<string, RegExp>();
/** A forbidden Arabic rendering as whole words, allowing the usual attached prefixes (و ف ب ك ل ال) and object pronouns. */
function forbiddenPattern(word: string): RegExp | undefined {
  const folded = foldArabic(word).trim(); if (!folded) return undefined;
  let re = forbiddenPatterns.get(folded); if (re) return re;
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = folded.split(/\s+/).map((w, i) => {
    const bare = w.startsWith('ال') && w.length > 2 ? w.slice(2) : w;
    return (i ? '\\s+' : '') + `(?:[وفبكل]?(?:ال|لل)?)?${escape(bare)}`;
  });
  re = new RegExp(`(?<![\\u0621-\\u064aA-Za-z0-9])${parts.join('')}(?:[هك]|ها|هم|هما|هن|كم|كما)?(?![\\u0621-\\u064aA-Za-z0-9])`);
  forbiddenPatterns.set(folded, re); if (forbiddenPatterns.size > 5000) forbiddenPatterns.delete(forbiddenPatterns.keys().next().value!);
  return re;
}
/** Forbidden renderings of `term` present in an Arabic line. */
export function forbiddenUsed(term: Term, arabic: string): string[] {
  const text = foldArabic(arabic);
  return (term.forbidden ?? []).filter(word => forbiddenPattern(word)?.test(text));
}
