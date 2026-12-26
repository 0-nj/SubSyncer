import { canonicalLanguage, languageAliases } from './languages.js';
import type { AIConfig } from './ai-config.js';
import { validateAIConfig } from './ai-config.js';
/** Configuration from the environment only; upstream URLs can embed credentials, so none are committed. */

export interface Config {
  /** Internal absolute playback budget; never accepted from install settings. */
  playbackDeadlineAt?:number;
  /** Install token whose saved settings this config came from (set by server.ts); binds keyed /file tickets to it. Never accepted from user configuration. */
  installOwner?: string;
  /** Operator-only testing exemption; never accepted from user configuration. */
  testingLimitBypass?: boolean;
  /** Whole-search timeout per provider. Playback defaults to 20 seconds. */
  searchDeadlineMs?:number;
  /** Absolute source-search deadline, shared across language fallback stages. */
  searchDeadlineAt?:number;
  resultFormat?:string;
  /** Prefer timing-confirmed rows, retaining ordinary matches when none are ready. */
  preferSynced?:boolean;
  arabic?:import('./shift/arabic.js').ArabicOptions;
  communityToken?: 'shared';
  ai?: AIConfig;
  /** Optional private connections used to find the exact TorBox video. */
  torboxApiKey?: string;
  /** Language-specific sources with the user's own account or key (keyed-sources.ts). */
  titloviUsername?: string; titloviPassword?: string; subsroApiKey?: string; jimakuApiKey?: string; altyazidbApiKey?: string;
  /** Premiumize key for video timing (cloud files and cached torrents). */
  premiumizeApiKey?: string;
  /** Home servers only: the viewer's own Real-Debrid / AllDebrid key. */
  realdebridApiKey?: string;
  alldebridApiKey?: string;
  streamAddons?: string[];
  streamWrapper?: boolean;
  /** SubSyncer streams: keep the streaming addon's own order (no ranking, no cap) / its own row text (plus the 🇸🇦 answer). */
  streamOwnSort?: boolean;
  streamOwnFormat?: boolean;
  /** Digits SubSyncer writes (subtitle text, list labels, stream rows): ١٢٣٤ (default) or 1234. */
  digits?: 'arabic' | 'latin';
  /** Leave out every AI subtitle: marked by its source, Subtitle Cat, SubSyncer's shared and built-in AI, Wyzie AI. The install's own AI key stays. */
  hideProviderAi?: boolean;
  /** Server-issued selected HTTP video; never accepted from install configuration. */
  playbackVideo?: import('./video-sync/sources.js').VideoFile;
  subtitlecat?: boolean;
  /** Languages the paid sources are asked for in one request (rows outside langPref are left out of this answer), so the
   *  same playback's search in another of them reuses that request instead of costing one more daily search. */
  queryLangs?: string[];
  resultLocale?: string;
  resultRankStart?: number;
  resultRankTotal?: number;
  subsourceApiKey?: string;
  wyzieApiKey?: string;
  opensubtitlesUsername?: string;
  opensubtitlesPassword?: string;
  port: number;
  /** Address to bind: loopback behind a reverse proxy, all interfaces inside a container. */
  host: string;
  /**
   * Upstream Stremio subtitle addons (no `/manifest.json`), comma-separated, queried in parallel and merged;
   * providers differ in metadata (OpenSubtitles reports `moviehash`, SubSense does not).
   */
  upstreamBases: string[];
  /** Add descriptions to `label` and `id`, preserving the language code. */
  relabel: boolean;
  /** Remove clear mismatches instead of ranking them low. */
  dropMismatches: boolean;
  /** Accepted language codes for the preferred subtitle language. */
  langPref: string[];
  /** Drop non-preferred languages instead of demoting them. */
  dropOtherLangs: boolean;
  /** Download top candidates to check they are alive and in sync. */
  verify: boolean;
  /** How many candidates to download per request. */
  verifyLimit: number;
  /** Maximum attempted inspections when searching past failed links. */
  verifyScanLimit?: number;
  /** Per-file download timeout during verification, in milliseconds. */
  verifyTimeoutMs: number;
  /** Seconds to keep a computed response. */
  cacheTtl: number;
  /** Maximum simultaneous uncached searches across all users. */
  maxConcurrentRequests: number;
  /** Accept the authenticated identity supplied by a private reverse proxy. */
  trustAuthProxy?: boolean;
  /**
   * Cap on returned subtitles; 0 means no cap. Some clients (Android TV) show only the addon name per
   * row, so a short well-ranked list beats a long indistinguishable one.
   */
  maxResults: number;
  /** Public origin, e.g. https://subs.example.com; corrected subtitle URLs are served from it. */
  publicUrl: string;
  /** Serve timing-corrected subtitles in place of drifting ones. */
  autoShift: boolean;
  /** Strip hearing-impaired annotations (`[DOOR CREAKS]`, `DOCTOR:`). */
  removeHearingImpaired: boolean;
  /** Send styled (ASS/SSA) subtitles to players as SRT (setup option, off by default). */
  convertAss?: boolean;
  /** Second subtitle language: its own result list (up to maxResults) after the primary language's; no AI or dual for it. */
  secondaryLanguage?: string;
  /** Language being learned: adds a dual result (this language on top, the install's language below). */
  dualLanguage?: string;
  /** 'top' (default): learning language at the top of the screen; 'stacked': above the main line, bottom block. */
  dualLayout?: 'top'|'stacked';
  /** Remove translator credits and support messages at subtitle edges. */
  removeCredits?: boolean;
  /** Convert files written entirely in capitals to sentence case. */
  fixUppercase: boolean;
  /** Repair characters that optical recognition routinely confuses. */
  fixOcr: boolean;
  /** Merge cues that share screen time, which players would draw on top of each other. */
  fixOverlaps: boolean;
  /** Demote forced tracks (signs and foreign dialogue only). */
  demoteForced: boolean;
  addonName: string;
  /** OpenSubtitles official API key, for hash-first exact-match search. */
  opensubtitlesApiKey?: string;
  /** Hard cap on OpenSubtitles downloads per day (protects the paid quota). */
  osDownloadBudget: number;
  /** SubDL API key, the anime-correct subtitle source. */
  subdlApiKey?: string;
  /** Hard cap on SubDL downloads per day (free tier is ~50/day). */
  subdlDownloadBudget: number;
}

/** Expand a language preference into every code a provider might use ('en' -> 'eng', ...). */
export function expandLangs(tokens: string[]): string[] {
  // Codes and English names only; native-script names never appear in provider rows.
  const out = new Set<string>();
  for (const t of tokens) for (const code of languageAliases(t)) if (/^[a-z_ ()-]+$/.test(code)) out.add(code);
  return [...out];
}

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return /^(1|true|yes|on)$/i.test(value);
}

function int(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/** PUBLIC_URL must be a bare http(s) origin; a typo stops startup instead of shipping broken links. */
export function publicUrl(raw: string | undefined): string {
  const value = (raw ?? '').trim().replace(/\/+$/, '');
  if (!value) return '';
  let u: URL;
  try { u = new URL(value); } catch { throw new Error('PUBLIC_URL must be an absolute http(s) URL such as https://subs.example.com'); }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password || u.search || u.hash || u.pathname !== '/')
    throw new Error('PUBLIC_URL must be a bare http(s) origin without a path, query or credentials, e.g. https://subs.example.com');
  return u.origin;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const upstreamBases = (env.UPSTREAM_BASE ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/manifest\.json$/, '').replace(/\/+$/, ''))
    .filter((s) => s.length > 0);
  if (upstreamBases.length === 0 && env.PUBLIC_MODE !== 'true') {
    throw new Error(
      'UPSTREAM_BASE is required. Set it to your subtitle addon base URL, ' +
        'without /manifest.json. See .env.example.',
    );
  }

  return {
    ai: validateAIConfig({aiEnabled:bool(env.AI_ENABLED,false),aiProvider:env.AI_PROVIDER,aiApiKey:env.AI_API_KEY,aiModel:env.AI_MODEL,aiSourceLanguage:env.AI_SOURCE_LANGUAGE,aiSharePublic:bool(env.AI_SHARE_PUBLIC,false)},canonicalLanguage((env.LANG_PREF??'ar').split(',')[0]!)),
    torboxApiKey:env.TORBOX_API_KEY?.trim() || undefined,
    streamAddons:(env.STREAM_ADDONS ?? '').split('\n').map(s=>s.trim()).filter(Boolean),
    port: int(env.PORT, 7010),
    host: env.HOST ?? '127.0.0.1',
    resultLocale: env.RESULT_LOCALE === 'ar' ? 'ar' : 'en',
    upstreamBases,
    relabel: bool(env.RELABEL, true),
    dropMismatches: bool(env.DROP_MISMATCHES, true),
    langPref: expandLangs((env.LANG_PREF ?? 'ar').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)),
    dropOtherLangs: bool(env.DROP_OTHER_LANGS, true),
    verify: bool(env.VERIFY, true),
    verifyLimit: int(env.VERIFY_LIMIT, 25),
    verifyScanLimit: Math.max(4,Math.min(96,int(env.VERIFY_SCAN_LIMIT,48))),
    verifyTimeoutMs: int(env.VERIFY_TIMEOUT_MS, 2500),
    cacheTtl: int(env.CACHE_TTL, 3600),
    maxConcurrentRequests: Math.max(1, Math.min(32, int(env.MAX_CONCURRENT_REQUESTS, 8))),
    trustAuthProxy: bool(env.TRUST_AUTH_PROXY, false),
    maxResults: Math.max(0, Math.min(50, Math.floor(Number(env.MAX_RESULTS ?? 6)) || 0)),
    publicUrl: publicUrl(env.PUBLIC_URL),
    autoShift: bool(env.AUTO_SHIFT, true),
    arabic:{punctuation:true,diacritics:true,numerals:true},
    removeHearingImpaired: bool(env.REMOVE_HI, false),
    removeCredits: bool(env.REMOVE_CREDITS, true),
    fixUppercase: bool(env.FIX_UPPERCASE, true),
    fixOcr: bool(env.FIX_OCR, true),
    fixOverlaps: bool(env.FIX_OVERLAPS, false),
    demoteForced: bool(env.DEMOTE_FORCED, true),
    addonName: env.ADDON_NAME ?? 'SubSyncer',
    ...(env.OPENSUBTITLES_API_KEY ? { opensubtitlesApiKey: env.OPENSUBTITLES_API_KEY } : {}),
    osDownloadBudget: int(env.OS_DOWNLOAD_BUDGET, 90),
    ...(env.SUBDL_API_KEY ? { subdlApiKey: env.SUBDL_API_KEY } : {}),
    subdlDownloadBudget: int(env.SUBDL_DOWNLOAD_BUDGET, 45),
  };
}

