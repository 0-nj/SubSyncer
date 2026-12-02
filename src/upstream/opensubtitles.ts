import {readBoundedBody} from '../bounded-body.js';
import {decodeSubtitle} from '../shift/encoding.js';
import {remoteFetch} from '../public-fetch.js';
/**
 * OpenSubtitles REST API adapter (hash-first exact matching). Searches are free; downloads (100/day)
 * go through our `/os/<fileId>.srt` proxy, spent only when fetched and cached by file id.
 */
import type { RawSubtitle } from '../types.js';

const API = 'https://api.opensubtitles.com/api/v1';
const UA = 'SubSyncer v1.7.99';

interface OsFile {
  file_id?: number;
  file_name?: string;
}
interface OsAttributes {
  language?: string;
  release?: string;
  moviehash_match?: boolean;
  files?: OsFile[];
}
interface OsSearchResponse {
  data?: Array<{ attributes?: OsAttributes }>;
}

type FetchImpl = typeof fetch;

/** Convert an OpenSubtitles search response into RawSubtitles via the proxy. */
export function toRawSubtitles(resp: OsSearchResponse, proxyBase: string): RawSubtitle[] {
  const base = proxyBase.replace(/\/+$/, '');
  const out: RawSubtitle[] = [];
  for (const item of resp.data ?? []) {
    const a = item.attributes ?? {};
    const file = (a.files ?? [])[0];
    if (!file?.file_id) continue; // nothing downloadable
    out.push({
      id: `opensubtitles-api:${file.file_id}`,
      url: `${base}/os/${file.file_id}.srt`,
      lang: a.language ?? 'en',
      ...(a.release ? { releaseName: a.release } : {}),
      ...(file.file_name ? { fileName: file.file_name } : {}),
      // Only a real hash match is the exact file; mark it so HASH_WEIGHT wins.
      ...(a.moviehash_match === true ? { moviehash: true } : {}),
      upstream: 'opensubtitles-api',
      origin: 'first-party',
    });
  }
  return out;
}

/** Build a canonically-ordered query string (OpenSubtitles 301s otherwise). */
function query(params: Record<string, string>): string {
  return Object.keys(params)
    .sort()
    .map((k) => `${k}=${encodeURIComponent(params[k]!)}`)
    .join('&');
}

/** Search by moviehash (quota-free). Returns [] without a hash or on failure. */
export async function searchByHash(opts: {
  apiKey: string;
  hash: string | undefined;
  langs: string[];
  proxyBase: string;
  timeoutMs?: number;
  fetchImpl?: FetchImpl;
}): Promise<RawSubtitle[]> {
  if (!opts.hash) return [];
  const doFetch = opts.fetchImpl ?? remoteFetch;
  // The API uses 2-letter codes; map our accepted set down to 'en'.
  const lang = opts.langs.some((l) => l === 'en' || l === 'eng' || l === 'english') ? 'en' : (opts.langs[0] ?? 'en');
  const url = `${API}/subtitles?${query({ moviehash: opts.hash, languages: lang })}`;
  try {
    const res = await doFetch(url, {
      headers: { 'Api-Key': opts.apiKey, 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as OsSearchResponse;
    return toRawSubtitles(data, opts.proxyBase);
  } catch {
    return [];
  }
}

/** Search every release by IMDb id (the keyless v3 upstream misses some cuts); [] on failure. */
export async function searchByImdb(opts: {
  apiKey: string;
  imdbId: string;
  langs: string[];
  proxyBase: string;
  timeoutMs?: number;
  fetchImpl?: FetchImpl;
}): Promise<RawSubtitle[]> {
  // The API wants the numeric id; `tt9032400` → `9032400`.
  const num = opts.imdbId.replace(/\D/g, '');
  if (!num) return [];
  const doFetch = opts.fetchImpl ?? remoteFetch;
  const lang = opts.langs.some((l) => l === 'en' || l === 'eng' || l === 'english') ? 'en' : (opts.langs[0] ?? 'en');
  const url = `${API}/subtitles?${query({ imdb_id: num, languages: lang, type: 'movie' })}`;
  try {
    const res = await doFetch(url, {
      headers: { 'Api-Key': opts.apiKey, 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as OsSearchResponse;
    return toRawSubtitles(data, opts.proxyBase);
  } catch {
    return [];
  }
}

/** Resolve a file id to its subtitle text (spends one download from the quota). */
export async function downloadFile(opts: {
  apiKey: string;
  fileId: string;
  timeoutMs?: number;
  fetchImpl?: FetchImpl;
  /** Decoding hint for legacy code pages (e.g. 'ar' for windows-1256). */
  language?: string;
}): Promise<string> {
  const doFetch = opts.fetchImpl ?? remoteFetch;
  const res = await doFetch(`${API}/download`, {
    method: 'POST',
    headers: {
      'Api-Key': opts.apiKey,
      'User-Agent': UA,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ file_id: Number(opts.fileId) }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
  });
  if (!res.ok) throw new Error(`OpenSubtitles download HTTP ${res.status}`);
  const { link } = (await res.json()) as { link?: string };
  if (!link) throw new Error('OpenSubtitles download: no link');
  const file = await doFetch(link, { signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000) });
  if (!file.ok) throw new Error(`OpenSubtitles file HTTP ${file.status}`);
  // Bound the subtitle size before/after reading, like the SubDL path.
  const MAX_SUB = 5_000_000;
  if (Number(file.headers.get('content-length') ?? 0) > MAX_SUB) {
    throw new Error('OpenSubtitles file too large');
  }
  const text = decodeSubtitle(await readBoundedBody(file,MAX_SUB), opts.language).text;
  if (text.length > MAX_SUB) throw new Error('OpenSubtitles file too large');
  return text;
}
