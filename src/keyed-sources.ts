import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { canonicalLanguage } from './languages.js';
import type { PublicSubtitle } from './public-sources.js';
import { cinemetaMeta } from './cinemeta.js';
import { anidbTarget } from './animetosho.js';
import { anidbEpisode } from './tsukihime.js';
import { fileEpisode } from './anime-numbering.js';
/**
 * Language-specific sources that need the user's own account or key (setup: "Language-specific sources"):
 *   Titlovi.com — Serbian, Croatian, Bosnian, Slovenian, Macedonian, English; a titlovi.com account (supporter) — kodi.titlovi.com API
 *   Subs.ro     — Romanian (also English, Italian, French, German, Hungarian, Greek, Portuguese, Spanish); a free key
 *   Jimaku      — Japanese (anime); a free key
 *   AltyaziDB   — Turkish (and English); an API key (without one, SubSyncer reads the public site: altyazidb.ts)
 * API contracts from each site's public docs and open clients' notes; no client code is copied. Each credential is sent
 * only to its own site.
 */
const UA = 'SubSyncer';
const json = async (r: Response) => { if (!r.ok) throw Object.assign(Error('HTTP ' + r.status), { status: r.status }); return r.json() as Promise<any>; };
const hash = (s: string) => createHash('sha256').update(s).digest('hex');

// ---------- Titlovi.com ----------
export const TITLOVI_API = 'https://kodi.titlovi.com/api/subtitles';
const TITLOVI_LANG: Record<string, string> = { sr: 'Srpski', hr: 'Hrvatski', bs: 'Bosanski', sl: 'Slovenski', mk: 'Makedonski', en: 'English' };
const TITLOVI_BACK: Record<string, string> = { srpski: 'sr', cirilica: 'sr', hrvatski: 'hr', bosanski: 'bs', slovenski: 'sl', makedonski: 'mk', english: 'en' };
export const titloviLanguages = Object.keys(TITLOVI_LANG);
const tokens = new Map<string, Promise<{ token: string; user: string; until: number }>>();
/** A login token per account, kept until shortly before it expires. */
export function titloviLogin(fetcher: typeof fetch, username: string, password: string, fresh = false): Promise<{ token: string; user: string; until: number }> {
  const key = hash(username + '\n' + password), hit = tokens.get(key);
  if (hit && !fresh) return hit.then(t => t.until > Date.now() ? t : titloviLogin(fetcher, username, password, true));
  const q = new URLSearchParams({ username, password, json: 'true' });
  const p = fetcher(TITLOVI_API + '/gettoken?' + q, { method: 'POST', headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' }, body: '', signal: AbortSignal.timeout(10000) }).then(json).then(d => {
    if (typeof d?.Token !== 'string' || !d.Token || d.UserId === undefined) throw Error('Titlovi login refused');
    const until = Math.min(Date.parse(d.ExpirationDate) || 0, Date.now() + 12 * 3600_000) - 10 * 60_000;
    return { token: d.Token as string, user: String(d.UserId), until: until > Date.now() ? until : Date.now() + 30 * 60_000 };
  });
  p.catch(() => tokens.delete(key)); tokens.set(key, p);
  while (tokens.size > 500) tokens.delete(tokens.keys().next().value!);
  return p;
}
export async function titloviSearch(fetcher: typeof fetch, account: { username: string; password: string }, type: string, imdb: string, season: string | undefined, episode: string | undefined, languages: string[]): Promise<PublicSubtitle[]> {
  const langs = [...new Set(languages.map(l => TITLOVI_LANG[canonicalLanguage(l)]).filter((v): v is string => !!v))];
  if (!langs.length || !/^tt\d+$/.test(imdb)) return [];
  const meta = await cinemetaMeta(fetcher, type, imdb); if (!meta?.name) return [];
  const login = await titloviLogin(fetcher, account.username, account.password);
  const s = Number(season), e = Number(episode);
  const q = new URLSearchParams({ query: meta.name, lang: langs.join('|'), token: login.token, userid: login.user, json: 'true', imdbID: imdb, ...(type === 'series' && s ? { season: String(s) } : {}) });
  const data = await fetcher(TITLOVI_API + '/search?' + q, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10000) }).then(json);
  return (Array.isArray(data?.SubtitleResults) ? data.SubtitleResults : []).flatMap((r: any) => {
    const language = TITLOVI_BACK[String(r?.Lang ?? '').toLowerCase()];
    if (!language || typeof r?.Link !== 'string' || !/^https:\/\/(?:[\w-]+\.)?titlovi\.com\//.test(r.Link)) return [];
    if (type === 'series' && (Number(r.Season) !== s || Number(r.Episode) !== e && Number(r.Episode) !== 0)) return [];
    return [{ id: String(r.Id), language, release: String(r.Release || r.Title || meta.name).slice(0, 500), url: r.Link }];
  }).slice(0, 40);
}

// ---------- Subs.ro ----------
export const SUBSRO_API = 'https://subs.ro/api/v1.0';
const SUBSRO_LANG: Record<string, string> = { ro: 'ro', en: 'en', it: 'ita', fr: 'fra', de: 'ger', hu: 'ung', el: 'gre', pt: 'por', es: 'spa' };
const SUBSRO_BACK = Object.fromEntries(Object.entries(SUBSRO_LANG).map(([k, v]) => [v, k]));
export const subsroLanguages = Object.keys(SUBSRO_LANG);
export const subsroHeaders = (key: string) => ({ 'User-Agent': UA, 'X-Subs-Api-Key': key });
export async function subsroSearch(fetcher: typeof fetch, key: string, imdb: string, languages: string[]): Promise<PublicSubtitle[]> {
  const langs = [...new Set(languages.map(l => SUBSRO_LANG[canonicalLanguage(l)]).filter((v): v is string => !!v))];
  if (!langs.length || !/^tt\d+$/.test(imdb)) return [];
  // `language` takes ONE code (API spec enum); a comma list ("ro,en", asked when timing languages are added) answers 400.
  const answers = await Promise.allSettled(langs.slice(0, 4).map(lang => fetcher(SUBSRO_API + '/search/imdbid/' + imdb.slice(2) + '?language=' + lang, { headers: subsroHeaders(key), signal: AbortSignal.timeout(10000) }).then(json)));
  if (answers.every(a => a.status === 'rejected')) throw (answers[0] as PromiseRejectedResult).reason;
  const items = answers.flatMap(a => a.status === 'fulfilled' && (a.value?.status === undefined || a.value.status === 200) && Array.isArray(a.value?.items) ? a.value.items : []);
  const seen = new Set<string>();
  return items.filter((r: any) => !seen.has(String(r?.id)) && !!seen.add(String(r?.id))).flatMap((r: any) => {
    const language = SUBSRO_BACK[String(r?.language ?? '').toLowerCase()] ?? canonicalLanguage(String(r?.language ?? ''));
    if (!language || !Number.isSafeInteger(Number(r?.id))) return [];
    return [{ id: String(r.id), language, release: String(r.description || (r.title ? r.title + (r.year ? ' ' + r.year : '') : '')).slice(0, 500), url: SUBSRO_API + '/subtitle/' + Number(r.id) + '/download' }];
  }).slice(0, 40);
}

// ---------- Jimaku ----------
export const JIMAKU_API = 'https://jimaku.cc/api';
let crosswalk: { anidbToKitsu: Record<string, number>; anilistToKitsu: Record<string, number> } | undefined, kitsuToAnilist: Map<number, string> | undefined;
/** AniList id of an AniDB title, through the bundled Kitsu crosswalk. */
function anilistOf(aid: number): string | undefined {
  try { crosswalk ??= JSON.parse(readFileSync(new URL('../assets/anime-mal-kitsu.json', import.meta.url), 'utf8')); } catch { return undefined; }
  if (!kitsuToAnilist) { kitsuToAnilist = new Map(); for (const [anilist, kitsu] of Object.entries(crosswalk!.anilistToKitsu)) if (!kitsuToAnilist.has(kitsu)) kitsuToAnilist.set(kitsu, anilist); }
  const kitsu = crosswalk!.anidbToKitsu[String(aid)];
  return kitsu === undefined ? undefined : kitsuToAnilist.get(kitsu);
}
export async function jimakuSearch(fetcher: typeof fetch, key: string, type: string, imdb: string, season: string | undefined, episode: string | undefined, languages: string[]): Promise<PublicSubtitle[]> {
  if (!languages.some(l => canonicalLanguage(l) === 'ja') || !/^tt\d+$/.test(imdb)) return [];
  let aid: number | undefined, n: number | undefined;
  if (type === 'series') { const ep = await anidbEpisode(fetcher, type, imdb, season, episode).catch(() => null); if (!ep) return []; aid = ep.aid; n = ep.n; }
  else { const t = anidbTarget('movie', imdb); if (!t) return []; aid = t.aid; }
  const anilist = anilistOf(aid!); if (!anilist) return [];
  const headers = { 'User-Agent': UA, Authorization: key };
  const entries = await fetcher(JIMAKU_API + '/entries/search?anilist_id=' + anilist, { headers, signal: AbortSignal.timeout(10000) }).then(json);
  const out: PublicSubtitle[] = [];
  for (const entry of (Array.isArray(entries) ? entries : []).slice(0, 3)) {
    if (!Number.isSafeInteger(entry?.id)) continue;
    const files = await fetcher(JIMAKU_API + '/entries/' + entry.id + '/files' + (n ? '?episode=' + n : ''), { headers, signal: AbortSignal.timeout(10000) }).then(json).catch(() => []);
    for (const f of Array.isArray(files) ? files : []) {
      const name = String(f?.name ?? ''), url = String(f?.url ?? '');
      if (!/^https:\/\/jimaku\.cc\//.test(url) || !/\.(srt|ass|ssa|vtt|zip|rar|7z)$/i.test(name)) continue;
      // an episode needs its own file: a pack's numbering (absolute vs season) cannot be trusted to pick it
      if (n && (/\.(zip|rar|7z)$/i.test(name) || fileEpisode(name) !== n)) continue;
      out.push({ id: entry.id + ':' + name, language: 'ja', release: name.replace(/\.(srt|ass|ssa|vtt|zip|rar|7z)$/i, '').slice(0, 500), url });
    }
  }
  return out.slice(0, 30);
}

// ---------- AltyaziDB API ----------
export const ALTYAZIDB_API = 'https://altyazidb.com/api/v1';
export const altyazidbHeaders = (key: string) => ({ 'User-Agent': UA, 'X-API-Key': key });
export async function altyazidbApiSearch(fetcher: typeof fetch, key: string, type: string, imdb: string, season: string | undefined, episode: string | undefined, languages: string[]): Promise<PublicSubtitle[]> {
  const wanted = [...new Set(languages.map(l => canonicalLanguage(l)).filter(l => l === 'tr' || l === 'en'))];
  if (!wanted.length || !/^tt\d+$/.test(imdb)) return [];
  const out: PublicSubtitle[] = [];
  for (const lang of wanted) {
    const q = new URLSearchParams({ imdb_id: imdb, lang, limit: '30', ...(type === 'series' && season && episode ? { season, episode } : {}) });
    const data = await fetcher(ALTYAZIDB_API + '/search?' + q, { headers: altyazidbHeaders(key), signal: AbortSignal.timeout(10000) }).then(json);
    const rows = Array.isArray(data?.data) ? data.data : Array.isArray(data?.data?.items) ? data.data.items : Array.isArray(data?.results) ? data.results : [];
    for (const r of rows) {
      const id = Number(r?.id); if (!Number.isSafeInteger(id)) continue;
      if (canonicalLanguage(String(r?.language ?? lang)) !== lang) continue;
      const release = (Array.isArray(r?.versions) ? r.versions.map((v: any) => v?.file).filter((v: unknown) => typeof v === 'string') : []).join(' / ') || String(r?.content?.title ?? '');
      out.push({ id: String(id), language: lang, release: release.slice(0, 500), url: ALTYAZIDB_API + '/subtitle?sub_id=' + id });
    }
  }
  return out.slice(0, 40);
}

/** Setup checks: an explicit refusal is "wrong key", anything else says nothing about the key. */
export async function checkKeyedSource(fetcher: typeof fetch, kind: 'titlovi' | 'subsro' | 'jimaku' | 'altyazidb', c: { titloviUsername?: string; titloviPassword?: string; subsroApiKey?: string; jimakuApiKey?: string; altyazidbApiKey?: string }): Promise<boolean> {
  const status = (r: Response) => { void r.body?.cancel().catch(() => {}); if (r.status === 401 || r.status === 403) return false; if (!r.ok) throw Error('unreachable'); return true; };
  if (kind === 'titlovi') { await titloviLogin(fetcher, c.titloviUsername!, c.titloviPassword!, true); return true; }
  if (kind === 'subsro') return status(await fetcher(SUBSRO_API + '/search/imdbid/0111161?language=ro', { headers: subsroHeaders(c.subsroApiKey!), signal: AbortSignal.timeout(10000) }));
  if (kind === 'jimaku') return status(await fetcher(JIMAKU_API + '/entries/search?query=Frieren', { headers: { 'User-Agent': UA, Authorization: c.jimakuApiKey! }, signal: AbortSignal.timeout(10000) }));
  return status(await fetcher(ALTYAZIDB_API + '/me', { headers: altyazidbHeaders(c.altyazidbApiKey!), signal: AbortSignal.timeout(10000) }));
}
