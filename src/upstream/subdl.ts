import { subdlLanguage } from '../languages.js';
import {readBoundedBody} from '../bounded-body.js';
import {remoteFetch} from '../public-fetch.js';
/**
 * SubDL adapter: keeps distinctive anime arc release names where OpenSubtitles' seasons collide.
 * Archives (key in URL) are fetched and extracted server-side behind `/subdl/<id>[/<season>/<episode>].srt`.
 */
import { extractSubtitle, pickSubtitle, zipSubtitles, type ArchiveTarget } from '../archive.js';
import type { RawSubtitle } from '../types.js';

const API = 'https://api.subdl.com/api/v1/subtitles';
const DL = 'https://dl.subdl.com';

type FetchImpl = typeof fetch;

interface SubdlEntry {
  release_name?: string;
  name?: string;
  language?: string;
  lang?: string;
  url?: string;
}
interface SubdlResponse {
  status?: boolean;
  subtitles?: SubdlEntry[];
}

/** The `3071076-3080524` id from a SubDL `/subtitle/<id>.zip?...` url. */
export function zipIdFromUrl(url: string): string | null {
  const m = url.match(/\/subtitle\/([\w-]+)\.zip/);
  return m ? m[1]! : null;
}

// Dub / closed-caption entries: the user wants original audio with subs, and
// these also tend to carry spam in the release name.
const DUB_RE = /\b(dub|dubbed|cc\/sdh|caption)\b/i;

export function toRawSubtitles(resp: SubdlResponse, proxyBase: string, target?: { season: number; episode: number }): RawSubtitle[] {
  const base = proxyBase.replace(/\/+$/, '');
  const out: RawSubtitle[] = [];
  for (const s of resp.subtitles ?? []) {
    const release = s.release_name ?? s.name ?? '';
    if (DUB_RE.test(release)) continue;
    if (!s.url) continue;
    const id = zipIdFromUrl(s.url);
    if (!id) continue;
    const raw = (s.language ?? s.lang ?? 'en').toLowerCase();
    out.push({
      id: `subdl:${id}`,
      url: `${base}/subdl/${id}${target ? `/${target.season}/${target.episode}` : ''}.srt`,
      lang: raw === 'en' || raw === 'english' ? 'eng' : raw,
      ...(release ? { releaseName: release } : {}),
      upstream: 'subdl',
      origin: 'first-party',
    });
  }
  return out;
}

/** Extract the subtitle from a ZIP (sync, no nested archives); downloads use `extractSubtitle`, which also opens RAR. */
export function extractSrt(zip: Uint8Array, opts: ArchiveTarget = {}): string {
  return pickSubtitle(zipSubtitles(zip), opts);
}

/** Search SubDL by IMDb id + season/episode. Returns [] on failure. */
export async function searchSubdl(opts: {
  apiKey: string;
  imdbId: string;
  season?: number;
  episode?: number;
  langs: string[];
  proxyBase: string;
  timeoutMs?: number;
  fetchImpl?: FetchImpl;
}): Promise<RawSubtitle[]> {
  const doFetch = opts.fetchImpl ?? remoteFetch;
  const lang = opts.langs.some((l) => l === 'en' || l === 'eng' || l === 'english') ? 'EN' : subdlLanguage(opts.langs[0] ?? 'en');
  const isMovie=opts.season===undefined||opts.episode===undefined;
  const url =
    `${API}?api_key=${encodeURIComponent(opts.apiKey)}&imdb_id=${encodeURIComponent(opts.imdbId)}` +
    (isMovie?'':`&season_number=${opts.season}&episode_number=${opts.episode}`)+`&languages=${lang}&type=${isMovie?'movie':'tv'}`;
  try {
    const res = await doFetch(url, { signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000) });
    if (!res.ok) return [];
    const data = (await res.json()) as SubdlResponse;
    return toRawSubtitles(data, opts.proxyBase, isMovie ? undefined : { season: opts.season!, episode: opts.episode! });
  } catch {
    return [];
  }
}

/** Download a SubDL zip by id and return the extracted subtitle text. */
export async function downloadSubdl(opts: {
  apiKey: string;
  zipId: string;
  timeoutMs?: number;
  fetchImpl?: FetchImpl;
  season?: number;
  episode?: number;
  /** Decoding hint for legacy code pages (e.g. 'ar' for windows-1256). */
  language?: string;
}): Promise<string> {
  const doFetch = opts.fetchImpl ?? remoteFetch;
  const url = `${DL}/subtitle/${opts.zipId}.zip?api_key=${encodeURIComponent(opts.apiKey)}`;
  const res = await doFetch(url, { signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000) });
  if (!res.ok) throw new Error(`SubDL download HTTP ${res.status}`);
  // Reject by the declared size BEFORE reading the body into memory; a subtitle
  // zip is tiny. The post-read check backstops a missing or lying header.
  const MAX_ZIP = 10_000_000;
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > MAX_ZIP) throw new Error('SubDL zip too large');
  const buf = new Uint8Array(await readBoundedBody(res,MAX_ZIP));
  if (buf.byteLength > MAX_ZIP) throw new Error('SubDL zip too large');
  return extractSubtitle(buf, { season: opts.season, episode: opts.episode, language: opts.language });
}
