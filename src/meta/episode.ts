/**
 * Episode identity from Cinemeta. Arcs are filed under different season numbers across sources, but
 * the episode title is not, so a release naming that title is known to be the right episode.
 */

const BASE = process.env.CINEMETA_BASE ?? 'https://v3-cinemeta.strem.io';
const TTL_MS = 6 * 60 * 60 * 1000;
/** Failed lookups are cached briefly so one Cinemeta hiccup does not disable arc matching for hours. */
const NEGATIVE_TTL_MS = 60 * 1000;
const TIMEOUT_MS = 4000;
const MAX_ENTRIES = 500;

interface MetaVideo {
  season?: number;
  episode?: number;
  number?: number;
  name?: string;
  title?: string;
}

const cache = new Map<string, { at: number; ttl: number; videos: MetaVideo[] | null }>();
/** Concurrent requests for one series share a single Cinemeta fetch. */
const inflight = new Map<string, Promise<MetaVideo[] | null>>();

async function seriesVideos(imdbId: string): Promise<MetaVideo[] | null> {
  const hit = cache.get(imdbId);
  if (hit && Date.now() - hit.at < hit.ttl) {
    // Least-recently-used eviction: a hit moves the entry to the back.
    cache.delete(imdbId);
    cache.set(imdbId, hit);
    return hit.videos;
  }
  const pending = inflight.get(imdbId);
  if (pending) return pending;
  const task = (async () => {
    let videos: MetaVideo[] | null = null;
    try {
      const res = await fetch(`${BASE}/meta/series/${imdbId}.json`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.ok) {
        const payload = (await res.json()) as { meta?: { videos?: MetaVideo[] } };
        videos = Array.isArray(payload.meta?.videos) ? payload.meta!.videos! : null;
      }
    } catch {
      // Cinemeta down or slow: fall through with null, the pipeline just loses
      // the identity anchor for this request and ranks as it did before.
    }
    cache.delete(imdbId);
    while (cache.size >= MAX_ENTRIES) {
      const oldest = cache.keys().next();
      if (oldest.done) break;
      cache.delete(oldest.value);
    }
    cache.set(imdbId, { at: Date.now(), ttl: videos ? TTL_MS : NEGATIVE_TTL_MS, videos });
    return videos;
  })().finally(() => inflight.delete(imdbId));
  inflight.set(imdbId, task);
  return task;
}

/** Episode number counted from the series start (fansubs: `Jujutsu Kaisen - 29` = S2E5); undefined when unknown. */
export async function absoluteEpisodeFor(imdbId: string, season: number, episode: number): Promise<number | undefined> {
  if (!Number.isSafeInteger(season) || !Number.isSafeInteger(episode) || season < 1 || episode < 1) return undefined;
  const videos = await seriesVideos(imdbId);
  if (!videos) return undefined;
  const seen = new Set<string>();
  let earlier = 0;
  for (const v of videos) {
    const s = Number(v?.season), e = Number(v?.episode ?? v?.number);
    if (!Number.isSafeInteger(s) || !Number.isSafeInteger(e) || s < 1 || s >= season || e < 1 || seen.has(s + ':' + e)) continue;
    seen.add(s + ':' + e);
    earlier += 1;
  }
  return earlier > 0 ? earlier + episode : undefined;
}

/** `tt9335498`, 3, 1 → "Sound Hashira Tengen Uzui", or undefined. */
export async function episodeTitleFor(
  imdbId: string,
  season: number,
  episode: number,
): Promise<string | undefined> {
  const videos = await seriesVideos(imdbId);
  if (!videos) return undefined;
  const v = videos.find((x) => x.season === season && (x.episode ?? x.number) === episode);
  const title = v?.name ?? v?.title;
  return typeof title === 'string' && title.trim().length > 0 ? title.trim() : undefined;
}

/** A series id with an explicit season and episode, e.g. `tt9335498:3:1`. */
export function parseSeriesId(id: string): { imdbId: string; season: number; episode: number } | null {
  const m = /^(tt\d+):(\d+):(\d+)$/.exec(id);
  if (!m) return null;
  return { imdbId: m[1]!, season: Number(m[2]), episode: Number(m[3]) };
}

