import {normalizeResolution} from '../subtitle-filename.js';
/** Release-name parsing. Anime can arrive with plain IMDb ids, so both parsers run and the more confident wins. */
import type { ParsedRelease } from '../types.js';

/** Markers that a track carries sound descriptions / speaker labels. */
const SDH_PATTERNS = [
  /\bsdh\b/i,
  /\[cc\]/i,
  /\bclosed[\s._-]?caption/i,
  /\bhearing[\s._-]?impaired\b/i,
  /\bhi\b(?![a-z])/i,
];

/** Markers that a track is timed to a dub. `dual audio` describes the video, so it is not one. */
const DUB_PATTERNS = [
  /\bdub(bed|s)?\b/i,
  /\bdub\[sdh\]/i,
  /\b(kaidubs|funidub|dubbing)\b/i,
  /\benglish[\s._-]?dub\b/i,
];

const SOURCE_MAP: Array<[RegExp, string]> = [
  [/\b(blu[\s._-]?ray|bd(rip|mux)?|brrip|bdr)\b/i, 'bluray'],
  [/\b(web[\s._-]?dl|web[\s._-]?rip|webrip|webdl|web|nf|amzn|netflix|crunchyroll|cr)\b/i, 'web'],
  [/\b(hdtv|dsr|pdtv)\b/i, 'hdtv'],
  [/\b(dvd(rip)?|r5)\b/i, 'dvd'],
  [/\b(cam|ts|telesync|hdcam)\b/i, 'cam'],
];

const RESOLUTION_RE = /\b(2160p|1440p|1080p|720p|576p|480p|360p|240p|144p|4k|uhd)\b/i;

/** `[Group] Title …` or `Title - 07`: the shapes where a bare number is an episode. */
function isFansubShaped(name: string): boolean {
  return /^\s*\[[^\]]+\]/.test(name) || /\s-\s*\d{1,4}(?:v\d)?(?=[\s[(.]|$)/.test(name);
}

/** Audio channels (5.1, DDP5.1, AAC2.0) and codecs (H.264, x265) are never episode numbers. */
function stripTechnicalNumbers(name: string): string {
  return name
    .replace(/(?:^|(?<=[^0-9]))\d\.\d(?![0-9])/g, ' ')
    .replace(/\b[hx][ .]?26[45]\b/gi, ' ');
}

/** Explicit technical tags only; missing tags never imply a match or mismatch. */
/** UK broadcasters, and the US one that airs them cut down. Bare `UK`/`US` only in capitals, so a film named "Us" is no tag. */
const UK_BROADCAST=/\b(?:itvx?|bbc(?:[ .-]?(?:one|two|three|four))?|iplayer|ch4|channel[ .-]?4|all4|britbox|sky[ .-]?(?:atlantic|one|max|showcase))\b/i;
const US_BROADCAST=/\b(?:pbs|masterpiece)\b/i;
function broadcastRegion(n:string):'uk'|'us'|undefined{
 const tags=n.split(/[\s.\-[\]()]+/);
 const uk=UK_BROADCAST.test(n)||tags.includes('UK'),us=US_BROADCAST.test(n)||tags.includes('US');
 return uk===us?undefined:uk?'uk':'us';
}
function technicalTags(name: string): Pick<ParsedRelease,'videoCodec'|'audioCodec'|'streamingService'|'edition'|'broadcastRegion'> {
 const n=name.replace(/_/g,' ');
 const videoCodec=/\b(?:x[ .-]?265|h[ .-]?265|hevc)\b/i.test(n)?'hevc':/\b(?:x[ .-]?264|h[ .-]?264|avc)\b/i.test(n)?'avc':/\bav1\b/i.test(n)?'av1':/\b(?:xvid|divx)\b/i.test(n)?'mpeg4':undefined;
 const audioCodec=/\b(?:true[ .-]?hd)\b/i.test(n)?'truehd':/\bdts[ .-]?(?:hd[ .-]?)?ma\b/i.test(n)?'dts-hd-ma':/\bdts[ .-]?hd\b/i.test(n)?'dts-hd':/\bdts\b/i.test(n)?'dts':/\b(?:e[ .-]?ac[ .-]?3|ddp|dd\+|dolby[ .-]?digital[ .-]?plus)(?=$|[^a-z])/i.test(n)?'eac3':/\b(?:ac[ .-]?3|dd|dolby[ .-]?digital)\b/i.test(n)?'ac3':/\baac(?=$|[^a-z0-9]|[1-8](?:\.\d)?(?:$|[^a-z0-9]))/i.test(n)?'aac':/\bflac\b/i.test(n)?'flac':/\b(?:lpcm|pcm)\b/i.test(n)?'pcm':/\b(?:opus|mp3)\b/i.exec(n)?.[0].toLowerCase();
 const services:Array<[RegExp,string]>=[[/\b(?:nf|netflix)\b/i,'netflix'],[/\b(?:amzn|amazon)\b/i,'amazon'],[/\b(?:dsnp|disney[ .-]?plus)\b/i,'disney'],[/\b(?:atvp|apple[ .-]?tv)\b/i,'apple'],[/\b(?:hmax|hbo[ .-]?max)\b/i,'hbo'],[/\b(?:cr|crunchyroll)\b/i,'crunchyroll'],[/\b(?:hulu)\b/i,'hulu'],[/\b(?:pcok|peacock)\b/i,'peacock'],[/\b(?:pmtp|paramount[ .-]?plus)\b/i,'paramount']];
 const streamingService=services.find(([re])=>re.test(n))?.[1];
 const edition=/\b(?:director'?s?[ .-]?cut|dc)\b/i.test(n)?'directors-cut':/\b(?:extended|ext)\b/i.test(n)?'extended':/\b(?:unrated|uncensored)\b/i.test(n)?'unrated':/\btheatrical\b/i.test(n)?'theatrical':/\bimax\b/i.test(n)?'imax':undefined;
 return {videoCodec,audioCodec,streamingService,edition,broadcastRegion:broadcastRegion(n)};
}

function detectSource(name: string): string | undefined {
  for (const [re, value] of SOURCE_MAP) if (re.test(name.replace(/_/g, ' '))) return value;
  return undefined;
}

function detectFlag(name: string, patterns: RegExp[]): boolean {
  return patterns.some((re) => re.test(name));
}

function normaliseGroup(group: unknown): string | undefined {
  if (typeof group !== 'string') return undefined;
  const cleaned = group.trim().replace(/^\[|\]$/g, '').toLowerCase();
  return cleaned.length > 0 ? cleaned : undefined;
}

function countConfidence(p: Omit<ParsedRelease, 'confidence' | 'parser'>): number {
  let n = 0;
  if (p.title) n += 1;
  if (p.group) n += 2; // the single most discriminating field
  if (p.resolution) n += 1;
  if (p.source) n += 1;
  if (p.episode !== undefined) n += 1;
  if (p.season !== undefined) n += 1;
  if (p.year !== undefined) n += 1;
  if (p.videoCodec) n += 1;
  return n;
}

type AnitomyElement = { kind: string; value: string };
let anitomyParse: ((name: string) => unknown) | null | undefined;
/** anitomy-ng returns an ordered array of `{kind, value}` elements. */
async function anitomy(name: string): Promise<AnitomyElement[] | undefined> {
  if (anitomyParse === undefined) {
    try {
      const mod: any = await import('anitomy-ng');
      const parse = mod.parse ?? mod.default?.parse ?? mod.default;
      anitomyParse = typeof parse === 'function' ? parse : null;
    } catch { anitomyParse = null; }
  }
  if (!anitomyParse) return undefined;
  const r = anitomyParse(name);
  return Array.isArray(r) ? r.filter((e): e is AnitomyElement => !!e && typeof e.kind === 'string' && typeof e.value === 'string') : undefined;
}

/** Anime-oriented parse: anitomy when available, else the bracketed fansub-group convention. */
export async function parseAnime(name: string): Promise<ParsedRelease> {
  let title: string | undefined;
  let group: string | undefined;
  let episode: number | undefined;
  let resolution: string | undefined;
  let videoCodec: string | undefined;

  let season: number | undefined;
  let episodeEnd: number | undefined;
  let year: number | undefined;

  // anitomy reads codec digits in scene names as episodes (H.264 -> 264), so
  // only trust it on fansub-shaped names: a leading [Group] or a " - 05" episode.
  const fansubShaped = isFansubShaped(name);
  try {
    const elements = fansubShaped ? await anitomy(name) : undefined;
    if (elements) {
      const first = (kind: string) => elements.find((e) => e.kind === kind)?.value?.trim() || undefined;
      title = first('title');
      group = normaliseGroup(first('release_group'));
      // A range ("01-02", "S01E01-E02") yields one element per bound.
      const episodes = elements.filter((e) => e.kind === 'episode').map((e) => Number(e.value)).filter((n) => Number.isSafeInteger(n) && n >= 0);
      if (episodes.length) {
        episode = episodes[0];
        const last = episodes[episodes.length - 1]!;
        if (last > episode! && last - episode! <= 12) episodeEnd = last;
      }
      const s = Number(first('season'));
      if (Number.isSafeInteger(s) && s >= 0 && s < 100) season = s;
      const y = Number(first('year'));
      if (Number.isSafeInteger(y) && y >= 1900 && y <= 2100) year = y;
      resolution = first('video_resolution');
      // video_term is unnormalised (x264, 10bit, Hi10P); technicalTags() owns codecs.
    }
  } catch {
    // anitomy unavailable; the heuristic fallback below still handles the
    // overwhelmingly common `[Group] Title - 01 [1080p]` shape.
  }

  if (!group) {
    const m = /^\s*\[([^\]]+)\]/.exec(name);
    if (m) group = normaliseGroup(m[1]);
  }
  if (episode === undefined) {
    const m = /(?:^|[\s._-])(?:-\s*)?(\d{1,3})(?:v\d)?(?=[\s._[-]|$)/.exec(
      stripTechnicalNumbers(name.replace(/^\s*\[[^\]]+\]/, '')),
    );
    if (m?.[1]) episode = Number(m[1]);
  }
  if (!resolution) {
    const m = RESOLUTION_RE.exec(name);
    if (m?.[1]) resolution = m[1].toLowerCase();
  }

  const base = {
    title: title?.trim(),
    group,
    season,
    episode,
    ...(episodeEnd !== undefined ? { episodeEnd } : {}),
    year,
    resolution: resolution?.toLowerCase(),
    videoCodec,
    source: detectSource(name),
    sdh: detectFlag(name, SDH_PATTERNS),
    dub: detectFlag(name, DUB_PATTERNS),
  };
  // Title, season and year are credited only on fansub-shaped names so that
  // scene releases keep choosing the general parser exactly as before.
  const confidence = countConfidence({ ...base, title: fansubShaped ? base.title : undefined, season: undefined, year: undefined }) + (fansubShaped && season !== undefined ? 1 : 0);
  return { ...base, parser: 'anime', confidence };
}

/** Radarr/Sonarr-style parse, for movies and live-action television. */
export async function parseGeneral(name: string): Promise<ParsedRelease> {
  let title: string | undefined;
  let season: number | undefined;
  let episode: number | undefined;
  let year: number | undefined;
  let resolution: string | undefined;
  let group: string | undefined;
  let videoCodec: string | undefined;

  try {
    const mod: any = await import('@ctrl/video-filename-parser');
    const fn = mod.filenameParse ?? mod.default?.filenameParse;
    if (typeof fn === 'function') {
      // A TV hint on a movie can turn "1994" into season 19, episode 94.
      // Explicit episode markers determine the hint; anime has its own parser.
      const normalizedName = name.replace(/_/g, ' ');
      const isTv = /(?:^|[^a-z0-9])(?:S\d{1,2}[\s._-]?E\d{1,4}|\d{1,2}x\d{1,3})(?![0-9])/i.test(normalizedName);
      const r = fn(normalizedName, isTv) ?? fn(normalizedName);
      if (r) {
        title = r.title;
        year = r.year ? Number(r.year) : undefined;
        resolution = typeof r.resolution === 'string' ? r.resolution : undefined;
        group = normaliseGroup(r.group ?? r.releaseGroup);
        videoCodec = typeof r.videoCodec === 'string' ? r.videoCodec : undefined;
        if (Array.isArray(r.seasons) && r.seasons.length > 0) season = Number(r.seasons[0]);
        if (Array.isArray(r.episodeNumbers) && r.episodeNumbers.length > 0) {
          episode = Number(r.episodeNumbers[0]);
        }
      }
    }
  } catch {
    // fall through to the regex fallback
  }

  const se = /\bS(\d{1,2})[\s._-]?E(\d{1,3})\b/i.exec(name);
  if (se) {
    season ??= Number(se[1]);
    episode ??= Number(se[2]);
  }
  if (season === undefined) {
    const s = /\bS(\d{1,2})\b(?!\s*E)/i.exec(name);
    if (s?.[1]) season = Number(s[1]);
  }
  if (year === undefined) {
    const y = /\b(19\d{2}|20\d{2})\b/.exec(name);
    if (y?.[1]) year = Number(y[1]);
  }
  if (!resolution) {
    const m = RESOLUTION_RE.exec(name);
    if (m?.[1]) resolution = m[1].toLowerCase();
  }

  // The filename parser can mistake Blu-ray / DTS-HD for a release group.
  // Prefer an explicit final scene group, after the technical metadata.
  const stem = name.replace(/\.(?:mkv|mp4|avi|m4v|srt|ass|ssa|vtt)$/i, '');
  const suffix = /-([a-z0-9][a-z0-9_]{1,39})$/i.exec(stem);
  const technicalSuffix = /^(?:ray|dl|rip|hd|ma|aac|hevc|avc|x26[45]|h26[45]|av1|hdr|sdr|sdh)$/i;
  if (suffix && !technicalSuffix.test(suffix[1]!) && RESOLUTION_RE.test(stem.slice(0, suffix.index))) {
    group = normaliseGroup(suffix[1]);
  } else if (group && technicalSuffix.test(group)) {
    group = undefined;
  }

  const base = {
    title: title?.trim(),
    season,
    episode,
    year,
    resolution: resolution?.toLowerCase(),
    group,
    videoCodec,
    source: detectSource(name),
    sdh: detectFlag(name, SDH_PATTERNS),
    dub: detectFlag(name, DUB_PATTERNS),
  };
  return { ...base, parser: 'general', confidence: countConfidence(base) };
}

/** Run both parsers: the more confident wins, gaps are filled from the other, SDH/dub flags are OR-ed. */
export async function parseRelease(name: string): Promise<ParsedRelease> {
  const trimmed = typeof name==='string'?name.slice(0,2048).trim():'';
  if (!trimmed) {
    return { sdh: false, dub: false, parser: 'none', confidence: 0 };
  }

  const [anime, general] = await Promise.all([parseAnime(trimmed), parseGeneral(trimmed)]);
  const [winner, other] = anime.confidence >= general.confidence ? [anime, general] : [general, anime];

  // An explicit SxxEyy overrides both parsers, which can misread e.g. "10bit" as episode 10;
  // a wrong episode drops every correct candidate as a mismatch.
  const se = /(?:^|[^a-z0-9])S(\d{1,2})[\s._-]?E(\d{1,4})(?![0-9])(?:(?:-E?|[\s._]?E)(\d{1,4})(?![0-9a-z]))?/i.exec(trimmed);
  // Multi-episode files (S01E01-E02, S01E01E02) cover every episode in the range.
  const rangeEnd = se?.[3] !== undefined && Number(se[3]) > Number(se[2]) && Number(se[3]) - Number(se[2]) <= 12 ? Number(se[3]) : undefined;
  const technical=technicalTags(trimmed);
  // Explicit tags outrank parsers that bucket 1440p as 1080p or 240p/144p as 480p.
  const explicitResolutions=[...new Set([...trimmed.matchAll(/\b(\d{3,4}p|\d+k|uhd)\b/gi)].map(m=>normalizeResolution(m[1])))];
  const resolution=explicitResolutions.length===1?explicitResolutions[0]!:normalizeResolution(winner.resolution??other.resolution);

  return {
    ...winner,
    title: winner.title ?? other.title,
    season: se ? Number(se[1]) : winner.season ?? other.season,
    // A general-parser season pack ("Show.S02.1080p…") has no episode; the anime
    // fallback must not hand it one unless the name is fansub-shaped.
    episode: se ? Number(se[2]) : winner.parser === 'general' && general.episode === undefined && (general.year !== undefined || (general.season !== undefined && !isFansubShaped(trimmed))) ? undefined : winner.episode ?? other.episode,
    episodeEnd: se ? rangeEnd : winner.parser === 'anime' ? winner.episodeEnd : undefined,
    year: winner.year ?? other.year,
    resolution: resolution==='unknown'?undefined:resolution,
    source: winner.source ?? other.source,
    group: winner.group ?? other.group,
    videoCodec: technical.videoCodec ?? winner.videoCodec ?? other.videoCodec,
    audioCodec: technical.audioCodec,
    streamingService: technical.streamingService,
    edition: technical.edition,
    broadcastRegion: technical.broadcastRegion,
    sdh: winner.sdh || other.sdh,
    dub: winner.dub || other.dub,
  };
}
