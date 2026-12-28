import {readFileSync} from 'node:fs';
import { cinemetaMeta } from '../cinemeta.js';
import { TVDBMetadata } from '../tvdb-metadata.js';
import { flatEpisode } from '../site-seasons.js';

/**
 * Kitsu -> IMDb id resolution. Most subtitle addons index only IMDb ids (Kitsu ids return almost
 * nothing); the Kitsu addon's meta carries the per-episode mapping, including absolute numbering.
 */

const META_BASE = process.env.KITSU_META_BASE ?? 'https://anime-kitsu.strem.fun';
const TIMEOUT_MS = 4000;
/** Mappings change only when a new season airs; a day is plenty. */
const TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 500;

interface KitsuVideo {
  id?: string;
  imdb_id?: string;
  imdbSeason?: number;
  imdbEpisode?: number;
}

/** A lookup that found no mapping is retried after this long rather than on every request. */
const NEGATIVE_TTL_MS = 10 * 60 * 1000;
/** One that timed out or met a server error says nothing about the series: asked again after half a minute. */
const TRANSIENT_TTL_MS = 30 * 1000;
const TRANSIENT = Symbol('transient');

/** Kitsu series id → (Kitsu video id → IMDb stremio id); null caches "no mapping". */
const cache = new Map<string, { at: number; map: Map<string, string> | null; transient?: boolean }>();
/** Concurrent requests for one series share a single metadata fetch. */
const inflight = new Map<string, Promise<Map<string, string> | null>>();

function remember(seriesId: string, map: Map<string, string> | null, transient = false): void {
  cache.delete(seriesId);
  while (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    cache.delete(oldest.value);
  }
  cache.set(seriesId, { at: Date.now(), map, ...(transient ? { transient } : {}) });
}

async function loadSeries(seriesId: string): Promise<Map<string, string> | null> {
  const hit = cache.get(seriesId);
  if (hit && Date.now() - hit.at < (hit.map ? TTL_MS : hit.transient ? TRANSIENT_TTL_MS : NEGATIVE_TTL_MS)) return hit.map;
  const pending = inflight.get(seriesId);
  if (pending) return pending;
  const task = fetchSeries(seriesId).then((map) => {
    if (map === TRANSIENT) { remember(seriesId, null, true); return null; }
    remember(seriesId, map); return map;
  }).finally(() => inflight.delete(seriesId));
  inflight.set(seriesId, task);
  return task;
}

async function fetchSeries(seriesId: string): Promise<Map<string, string> | null | typeof TRANSIENT> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${META_BASE}/meta/series/kitsu:${seriesId}.json`, {
      signal: controller.signal,
    });
    if (!res.ok) return res.status >= 500 || res.status === 429 ? TRANSIENT : null;
    const payload = (await res.json()) as { meta?: { imdb_id?: string; videos?: KitsuVideo[] } };
    const meta = payload.meta;
    if (!meta) return null;

    const map = new Map<string, string>();
    const seriesImdb = meta.imdb_id;
    for (const v of Array.isArray(meta.videos) ? meta.videos : []) {
      const imdb = v?.imdb_id ?? seriesImdb;
      if (!v?.id || !/^tt\d+$/.test(imdb??'')) continue;
      if (!Number.isSafeInteger(v.imdbSeason)||v.imdbSeason!<0||!Number.isSafeInteger(v.imdbEpisode)||v.imdbEpisode!<1) continue;
      map.set(
        v.id.toLowerCase(),
        `${imdb}:${v.imdbSeason}:${v.imdbEpisode}`,
      );
    }
    // A movie entry maps no episode (it may still list one video without IMDb
    // season/episode); its IMDb id stands for the whole thing.
    if (map.size===0 && /^tt\d+$/.test(seriesImdb??'')) map.set(`kitsu:${seriesId}`, seriesImdb!);
    return map;
  } catch {
    return TRANSIENT;       // timed out or unreachable
  } finally {
    clearTimeout(timer);
  }
}

/** `kitsu:41370:18` → `tt9335498:1:18`, or null when there is no mapping. */
export async function kitsuToImdb(id: string): Promise<string | null> {
  const m = /^kitsu:(\d+)(?::(\d+))?$/i.exec(id.trim());
  if (!m) return null;
  const map = await loadSeries(m[1]!);
  if (!map) return null;
  const key = `kitsu:${m[1]}${m[2] === undefined ? '' : ':' + m[2]}`;
  return map.get(key) ?? (m[2] === undefined ? map.get(`kitsu:${m[1]}`) ?? null : null);
}

/** Bundled MAL crosswalk (Fribb/anime-lists), so no extra request at playback; episodes still come from Kitsu. */
let malCrosswalk:Record<string,number>|undefined;
export async function malToImdb(id:string):Promise<string|null>{
  const m=/^(?:mal|myanimelist):(\d+)(?::(\d+))?$/i.exec(id.trim());
  if(!m)return null;
  try {
    malCrosswalk??=JSON.parse(readFileSync(new URL('../../assets/anime-mal-kitsu.json',import.meta.url),'utf8')).malToKitsu;
    const kitsu=malCrosswalk?.[m[1]!];
    return kitsu===undefined?null:kitsuToImdb(`kitsu:${kitsu}${m[2]===undefined?'':':'+m[2]}`);
  }catch{return null;}
}

/** 2026-11-30: AniList / AniDB ids through the same bundled crosswalk (Fribb) to Kitsu, whose map gives the IMDb episode. */
let crosswalk:Record<string,Record<string,number>>|undefined;
const viaKitsu=async(kind:'anilistToKitsu'|'anidbToKitsu',id:string,episode?:string)=>{
  try{crosswalk??=JSON.parse(readFileSync(new URL('../../assets/anime-mal-kitsu.json',import.meta.url),'utf8'));}catch{return null;}
  const kitsu=crosswalk?.[kind]?.[id];
  return kitsu===undefined?null:kitsuToImdb(`kitsu:${kitsu}${episode===undefined?'':':'+episode}`);
};
export async function anilistToImdb(id:string):Promise<string|null>{const m=/^anilist:(\d+)(?::(\d+))?$/i.exec(id.trim());return m?viaKitsu('anilistToKitsu',m[1]!,m[2]):null;}
export async function anidbToImdb(id:string):Promise<string|null>{const m=/^anidb:(\d+)(?::(\d+))?$/i.exec(id.trim());return m?viaKitsu('anidbToKitsu',m[1]!,m[2]):null;}

/** The IMDb episode of a show's episode known by its TVDB episode id or its air day ("k-th that day" kept). */
async function imdbEpisode(imdb:string,{episodeId,aired,season,episode,k=0}:{episodeId?:number;aired?:string;season:number;episode:number;k?:number}):Promise<string|null>{
  const meta=await cinemetaMeta(fetch,'series',imdb).catch(()=>null);
  if(!meta)return null;
  if(episodeId){const hit=Object.entries(meta.episodeTvdb??{}).find(([,v])=>v===episodeId)?.[0];if(hit)return `${imdb}:${hit}`;}
  if(aired){
    for(const n of [0,-1,1]){
      const day=new Date(Date.parse(aired)+n*86400000).toISOString().slice(0,10);
      const same=Object.entries(meta.episodeAired??{}).filter(([,v])=>v===day).map(([key])=>key);
      if(same.length)return `${imdb}:${same[Math.min(k,same.length-1)]}`;
    }
  }
  // no id or date match: the same season and number, when Cinemeta has it
  return (meta.seasons?.[season]??0)>=episode?`${imdb}:${season}:${episode}`:null;
}
const tvdb=new TVDBMetadata();
/** `tvdb:81797:13:2` → `tt0388629:13:2` (AIOMetadata's TVDB pages): TVDB's IMDb id, then its episode id in Cinemeta. */
export async function tvdbToImdb(id:string):Promise<string|null>{
  const m=/^tvdb:(\d+):(\d+):(\d+)$/i.exec(id.trim());
  if(!m)return null;
  const [s,e]=[Number(m[2]),Number(m[3])];
  const ref=await tvdb.episodeRef(Number(m[1]),s,e).catch(()=>null);
  if(!ref?.imdb)return null;
  return imdbEpisode(ref.imdb,{...(ref.episodeId?{episodeId:ref.episodeId}:{}),...(ref.aired?{aired:ref.aired}:{}),season:s,episode:e});
}
const tvmazeShows=new Map<string,{at:number;value:Promise<any>}>();
/** `tvmaze:1505:2026:2` → `tt0388629:23:2` (TVmaze numbers some seasons by year): its IMDb id, then the air day. */
export async function tvmazeToImdb(id:string):Promise<string|null>{
  const m=/^tvmaze:(\d+):(\d+):(\d+)$/i.exec(id.trim());
  if(!m)return null;
  let hit=tvmazeShows.get(m[1]!);
  if(!hit||Date.now()-hit.at>TTL_MS){
    const value=fetch(`https://api.tvmaze.com/shows/${m[1]}?embed=episodes`,{signal:AbortSignal.timeout(TIMEOUT_MS*2)}).then(r=>r.ok?r.json():null);
    value.catch(()=>tvmazeShows.delete(m[1]!));
    hit={at:Date.now(),value};tvmazeShows.set(m[1]!,hit);
    while(tvmazeShows.size>MAX_ENTRIES)tvmazeShows.delete(tvmazeShows.keys().next().value!);
  }
  const show=await hit.value.catch(()=>null);
  const imdb=show?.externals?.imdb;
  if(!/^tt\d+$/.test(imdb??''))return null;
  const [s,e]=[Number(m[2]),Number(m[3])];
  const eps=(show?._embedded?.episodes??[]) as Array<{season:number;number:number;airdate?:string}>;
  const me=eps.find(x=>x.season===s&&x.number===e);
  const aired=String(me?.airdate??'').slice(0,10);
  const k=aired?eps.filter(x=>String(x.airdate??'').slice(0,10)===aired).sort((a,b)=>a.season-b.season||a.number-b.number).indexOf(me!):0;
  return imdbEpisode(imdb,{...(/^\d{4}-\d\d-\d\d$/.test(aired)?{aired}:{}),season:s,episode:e,k:Math.max(0,k)});
}

/** Preserve type and extras while resolving anime catalog IDs to IMDb. */
export async function imdbPathFor(path: string): Promise<string | null> {
  // An anime listed as one long season by the metadata addon: the season and number everything else here goes by.
  const flat = /^(\/subtitles\/series\/tt\d+)(:|%3A)1(?::|%3A)(\d+)((?:\/.+)?\.json)$/i.exec(path);
  if (flat) {
    const place = await flatEpisode(fetch, /tt\d+/.exec(flat[1]!)![0], 1, Number(flat[3]));
    return place ? `${flat[1]}:${place.season}:${place.episode}${flat[4]}` : null;
  }
  const m = /^\/subtitles\/([^/]+)\/((?:kitsu|mal|myanimelist|anilist|anidb|tvdb|tvmaze)(?::|%3A)[^/]+?)(\/.+)?\.json$/i.exec(path);
  if (!m) return null;
  let id:string;try{id=decodeURIComponent(m[2]!);}catch{return null;}
  const imdb = /^kitsu:/i.test(id)?await kitsuToImdb(id):/^anilist:/i.test(id)?await anilistToImdb(id):/^anidb:/i.test(id)?await anidbToImdb(id):/^tvdb:/i.test(id)?await tvdbToImdb(id):/^tvmaze:/i.test(id)?await tvmazeToImdb(id):await malToImdb(id);
  if (!imdb) return null;
  const type = imdb.includes(':') ? 'series' : m[1]!;
  return `/subtitles/${type}/${imdb}${m[3] ?? ''}.json`;
}

/** Test hook. */
export function clearKitsuCache(): void {
  cache.clear();
  inflight.clear();
}
