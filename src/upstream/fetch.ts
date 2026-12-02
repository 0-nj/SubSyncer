import {playbackSearchDeadline} from '../playback-budget.js';
import { searchTimeoutMs, settleSearch, SearchBatch } from '../search-readiness.js';
import {createHash} from 'node:crypto';
import { remoteFetch } from '../public-fetch.js';
/** Upstream fetching: all upstreams in parallel, merged (OpenSubtitles adds hashes, SubSense breadth). */
import type { RawSubtitle } from '../types.js';
import { imdbPathFor } from './kitsu.js';
import { isRemovedSubtitleSource } from '../public-sources.js';
import { INCLUDED_OPENSUBTITLES } from '../included-sources.js';

export interface UpstreamResult {
  subtitles: RawSubtitle[];
  /** Upstreams that answered successfully. */
  ok: string[];
  /** Upstreams that failed, with the reason. */
  failed: Array<{ base: string; error: string }>;
}

/** A non-empty trimmed string, or undefined — for reading loosely-typed extras. */
function asText(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim().slice(0,2048) : undefined;
}

/** Copy only standard fields from third-party rows so addons cannot set internal flags like `moviehash`. */
export function untrustedRow(s: Record<string, unknown>, tag: string, origin: 'builtin' | 'user-addon' = 'user-addon'): RawSubtitle {
  const releaseName = asText(s.releaseName) ?? asText(s.movieReleaseName);
  const fileName = asText(s.fileName) ?? asText(s.subtitleFileName);
  const title = asText(s.title);
  const named = releaseName ?? (fileName || title ? undefined : asText(s.label));
  return {
    // Tag provenance so a later failure can be traced to its source, and so
    // ids stay unique once several upstreams are merged.
    id: `${tag}:${String(s.id ?? 'subtitle').slice(0, 300)}`,
    url: String(s.url),
    lang: String(s.lang),
    upstream: tag,
    origin,
    // Map OpenSubtitles V3+ release fields onto standard names so release scoring can see them; an addon
    // label is used only when nothing else names the release.
    ...(named ? { releaseName: named } : {}),
    ...(fileName ? { fileName } : {}),
    ...(title ? { title } : {}),
  };
}

function shortName(base: string): string {
  try {
    return new URL(base).hostname.replace(/^www\./, '').split('.')[0] ?? base;
  } catch {
    return base;
  }
}

async function fetchOne(
  base: string,
  path: string,
  timeoutMs: number,
): Promise<{ base: string; subtitles?: RawSubtitle[]; error?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await remoteFetch(`${base}${path}`, { signal: controller.signal });
    if (!res.ok) return { base, error: `HTTP ${res.status}` };
    const payload = (await res.json()) as { subtitles?: RawSubtitle[] };
    const subtitles = Array.isArray(payload.subtitles) ? payload.subtitles : [];
    const tag = shortName(base);
    return {
      base,
      subtitles: subtitles.filter(s=>s&&typeof s==='object'&&typeof s.url==='string'&&/^https?:\/\//i.test(s.url)&&s.url.length<=8192&&typeof s.lang==='string'&&s.lang.length<=64).slice(0,500)
        // An addon's own `source` tag is not copied, so screen removed sources here.
        .filter((s) => !isRemovedSubtitleSource({ id: String(s.id ?? ''), upstream: tag, ...(typeof s.source === 'string' ? { source: s.source } : {}), url: s.url }))
        // The server-included OpenSubtitles addon is not a user choice; its rows
        // are as trusted as our own providers. Fields stay allowlisted either way.
        .map((s) => untrustedRow(s, tag, base === INCLUDED_OPENSUBTITLES ? 'builtin' : 'user-addon')),
    };
  } catch (err) {
    return { base, error: err instanceof Error && err.name==='AbortError' ? 'Search timed out' : err instanceof Error ? err.name : 'error' };
  } finally {
    clearTimeout(timer);
  }
}

/** Query every upstream and merge; a failing upstream is reported, never fatal. */
const searches=new Map<string,SearchBatch<Awaited<ReturnType<typeof fetchOne>>>>();
export async function fetchUpstreams(
  bases: string[],
  path: string,
  timeoutMs = 20000,
  playbackDeadlineAt?:number,
  searchDeadlineAt?:number,
): Promise<UpstreamResult> {
  timeoutMs=searchTimeoutMs(timeoutMs);
  const key=createHash('sha256').update(JSON.stringify([bases,path,timeoutMs,!!playbackDeadlineAt])).digest('hex');
  let pending=searches.get(key);
  if(pending?.completedAt&&Date.now()-pending.completedAt>30000){searches.delete(key);pending=undefined;}
  if(!pending){
    pending=new SearchBatch(bases.map(async base=>{
      try{return await settleSearch(()=>fetchOne(base,path,timeoutMs),timeoutMs);}
      catch{return {base,error:'Search timed out'};}
    }));
    searches.set(key,pending);
    const current=pending;
    void pending.pending.finally(()=>{if(!playbackDeadlineAt&&searches.get(key)===current)searches.delete(key);});
    while(searches.size>500)searches.delete(searches.keys().next().value!);
  }
  const results=playbackDeadlineAt ? await pending.ready(()=>false,Math.min(playbackSearchDeadline(playbackDeadlineAt),searchDeadlineAt??Infinity)) : searchDeadlineAt!==undefined?await pending.ready(()=>false,searchDeadlineAt):await pending.pending;

  const subtitles: RawSubtitle[] = [];
  const seen = new Set<string>();
  const ok: string[] = [];
  const failed: Array<{ base: string; error: string }> = bases.filter(base=>!results.some(r=>r.base===base)).map(base=>({base,error:'Search still loading'}));

  for (const r of results) {
    if (r.error !== undefined || !r.subtitles) {
      failed.push({ base: r.base, error: r.error ?? 'no subtitles' });
      continue;
    }
    ok.push(r.base);
    for (const s of r.subtitles) {
      // Deduplicate on URL: upstreams overlap heavily, and the same file
      // appearing twice wastes a verification slot and a row in the list.
      const key = s.url;
      if (seen.has(key)) continue;
      seen.add(key);
      subtitles.push(s);
    }
  }

  return { subtitles, ok, failed };
}

/** For Kitsu ids, also query the IMDb form; the original is still sent since some upstreams resolve Kitsu. */
export async function fetchForRequest(
  bases: string[],
  path: string,
  timeoutMs = 20000,
  resolved: string | null | undefined = undefined,
  playbackDeadlineAt?:number,
  searchDeadlineAt?:number,
): Promise<UpstreamResult & { resolvedPath: string | null }> {
  const resolvedPath = resolved === undefined ? await imdbPathFor(path) : resolved;
  if (!resolvedPath) return { ...(await fetchUpstreams(bases, path, timeoutMs, playbackDeadlineAt,searchDeadlineAt)), resolvedPath };

  const [a, b] = await Promise.all([
    fetchUpstreams(bases, path, timeoutMs, playbackDeadlineAt,searchDeadlineAt),
    fetchUpstreams(bases, resolvedPath, timeoutMs, playbackDeadlineAt,searchDeadlineAt),
  ]);
  const seen = new Set<string>();
  const subtitles = [...b.subtitles, ...a.subtitles].filter((s) =>
    seen.has(s.url) ? false : (seen.add(s.url), true),
  );
  // An upstream counts as ok if either query reached it.
  const ok = [...new Set([...a.ok, ...b.ok])];
  const failed = b.failed.filter((f) => !ok.includes(f.base));
  return { subtitles, ok, failed, resolvedPath };
}
