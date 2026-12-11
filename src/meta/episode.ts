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
/** Series names from the same Cinemeta answers (an episode titled like its series names nothing). */
const seriesNames = new Map<string, string>();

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
        const payload = (await res.json()) as { meta?: { videos?: MetaVideo[]; name?: string } };
        videos = Array.isArray(payload.meta?.videos) ? payload.meta!.videos! : null;
        if (typeof payload.meta?.name === 'string') {
          seriesNames.delete(imdbId);
          seriesNames.set(imdbId, payload.meta.name);
          while (seriesNames.size > MAX_ENTRIES) seriesNames.delete(seriesNames.keys().next().value!);
        }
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

const generic=(s:string)=>/^(?:episode|ep|chapter|part|capitulo|capítulo|folge|épisode|episodio|bölüm|حلقة|الحلقة)\s*\d+$/i.test(s.trim())||/^\d+$/.test(s.trim());
const plain=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]+/g,'');

/** Titles of the series' other episodes: a release naming one of them is another episode, whatever number it carries
 *  (Twin Peaks: "S01 E01 - Traces to Nowhere" is episode 2, filed as 1 by sites that count the pilot as 0).
 *  Generic titles ("Episode 2"), titles shared with the requested one, and titles one contains the other are left out. */
export async function otherEpisodeTitlesFor(imdbId:string,season:number,episode:number):Promise<string[]>{
  const videos=await seriesVideos(imdbId);
  if(!videos)return [];
  const own=videos.filter(x=>x.season===season&&(x.episode??x.number)===episode).map(v=>v.name??v.title).find((t):t is string=>typeof t==='string'&&t.trim().length>0);
  if(!own||generic(own))return [];
  const mine=plain(own),series=plain(seriesNames.get(imdbId)??''),seen=new Set<string>(),out:string[]=[];
  for(const v of videos){
    if(v.season===season&&(v.episode??v.number)===episode)continue;
    const title=v.name??v.title;
    if(typeof title!=='string'||!title.trim()||generic(title))continue;
    const p=plain(title);
    if(p.length<8||p.includes(mine)||mine.includes(p)||(series&&(series.includes(p)||p.includes(series)))||seen.has(p))continue;
    seen.add(p);out.push(title.trim());
  }
  // A title two episodes share names neither of them.
  const counts=new Map<string,number>();for(const v of videos){const t=v.name??v.title;if(typeof t==='string')counts.set(plain(t),(counts.get(plain(t))??0)+1);}
  return out.filter(t=>(counts.get(plain(t))??0)===1);
}

/** A series id with an explicit season and episode, e.g. `tt9335498:3:1`. */
export function parseSeriesId(id: string): { imdbId: string; season: number; episode: number } | null {
  const m = /^(tt\d+):(\d+):(\d+)$/.exec(id);
  if (!m) return null;
  return { imdbId: m[1]!, season: Number(m[2]), episode: Number(m[3]) };
}

