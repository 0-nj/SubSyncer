/**
 * Finding the played file in the user's TorBox when the app sent no fingerprint and no file name.
 *
 * Some apps (old Nuvio, many iOS/third-party players) tell subtitle addons nothing about the file: 1,118 plays from
 * 94 installs in four days (2026-11-17..20). Three guesses, safest first, each needing exactly one answer:
 *   size    the app sent only a size, and one TorBox file has exactly that many bytes;
 *   recent  one file of this movie/episode was added to TorBox in the last few minutes (the debrid addon adds the
 *           torrent when play is pressed);
 *   only    the account holds exactly one file of this movie/episode.
 * Anything ambiguous is no guess. The caller still reads the file and fingerprints its real bytes, and every row
 * timed from a guessed file is marked as a guess (RequestExtras.videoGuess), never as a confirmed sync.
 */
import type { Config } from '../config.js';
import type { RequestExtras } from '../types.js';
import { publicFetch } from '../public-fetch.js';
import { streamFacts } from '../stream-format.js';
import { mapPaced } from '../breathe.js';
import { judge, mentionsTitle, tmdbInfo, type TitleInfo } from '../stream-match.js';
import { torboxInventory, torboxLink, type TorBoxEntry, type VideoFile } from './sources.js';

/** 'log': the file clicked in the server owner's own AIOStreams (aio-logs.ts, clickedFile). */
export type VideoGuess = 'size' | 'recent' | 'only' | 'log';
/** A file added this recently counts as the one just played. */
export const RECENT_MS = 10 * 60000;
/** When several were added recently, the newest wins only if the one before it is at least this much older. */
export const RECENT_GAP_MS = 30000;

export interface GuessOptions {
  fetch?: typeof fetch;
  now?: () => number;
  info?: (imdb: string, type: 'movie' | 'series') => Promise<TitleInfo | null>;
  /** Pause before asking TorBox again when nothing was found (the play may still be adding the torrent). */
  retryMs?: number;
  deadlineAt?: number;
}

const sameFile = (a: TorBoxEntry, b: TorBoxEntry) => a.size === b.size && a.name.toLowerCase() === b.name.toLowerCase();
/** One entry per real file: a file kept in two torrents (or re-added) is still one file; the newest copy is used. */
function distinct(files: TorBoxEntry[]): TorBoxEntry[] {
  const out: TorBoxEntry[] = [];
  for (const f of [...files].sort((a, b) => b.addedAt - a.addedAt)) if (!out.some(o => sameFile(o, f))) out.push(f);
  return out;
}

/** Whether an account file is the requested movie or episode, judged like the stream matcher but stricter:
 *  the title must be found (TMDB names), and an episode file must name its episode. */
export async function fileIsTitle(file: TorBoxEntry, info: TitleInfo, type: 'movie' | 'series', id: string): Promise<boolean> {
  const se = /^(tt\d+)(?::(\d+):(\d+))?$/.exec(id);
  if (!se) return false;
  const season = se[2] !== undefined ? Number(se[2]) : undefined, episode = se[3] !== undefined ? Number(se[3]) : undefined;
  if (type === 'series' && (season === undefined || episode === undefined)) return false;
  let facts = await streamFacts({ behaviorHints: { filename: file.name } });
  // "05.mkv" has no title; "Severance S02" (a pack name, no episode) keeps its season number in the title.
  const titleOf = (t?: string) => t && !/^\d+(?:\.\w{2,4})?$/.test(t.trim()) ? t.replace(/[\s.]+(?:S\d{1,2}|Season[\s.]*\d{1,2})$/i, '').trim() || undefined : undefined;
  facts = { ...facts, title: titleOf(facts.title) };
  // Season-pack files are often named "05.mkv" or "S01E05.mkv": the title and year come from the torrent's name.
  if (!facts.title && file.container) {
    const outer = await streamFacts({ behaviorHints: { filename: file.container } });
    facts = { ...facts, title: titleOf(outer.title), year: facts.year ?? outer.year, seasons: facts.seasons ?? outer.seasons };
  }
  if (!facts.title) return false;
  if (type === 'series' && !facts.episodes?.length) return false;
  return judge(facts, info, { imdb: se[1], type, season, episode }, `${file.container} ${file.name}`).why === null;
}

/** The single file this play most likely is, or null. Never adds anything to the account. */
export async function guessTorBoxFile(config: Config, hint: RequestExtras, type: string, id: string, options: GuessOptions = {}):
  Promise<{ file: VideoFile; kind: VideoGuess; candidates: number } | null> {
  const key = config.torboxApiKey;
  if (!key || hint.videoHash || hint.filename || (type !== 'movie' && type !== 'series')) return null;
  const fetcher = options.fetch ?? publicFetch as typeof fetch, now = options.now ?? Date.now;
  const late = () => options.deadlineAt !== undefined && now() >= options.deadlineAt;
  const link = async (file: TorBoxEntry, kind: VideoGuess, candidates: number) => {
    const video = await torboxLink(key, file, fetcher);
    return video ? { file: video, kind, candidates } : null;
  };

  // 3. Size only: exact bytes, never the rounded GiB some players show.
  if (hint.videoSize) {
    for (const fresh of [false, true]) {
      const same = distinct((await torboxInventory(key, fetcher, fresh)).filter(f => f.size === hint.videoSize));
      if (same.length === 1) return link(same[0]!, 'size', 1);
      if (same.length > 1 || late()) return null;
    }
    return null;
  }

  // 1 and 2 need to know which files are this title.
  const imdb = /^(tt\d+)/.exec(id)?.[1];
  if (!imdb) return null;
  const info = await (options.info ?? tmdbInfo)(imdb, type).catch(() => null);
  if (!info) return null;
  // Accounts hold up to 24,000 files. Reading every name in one go stood the server still for 5 s at 5,000 files
  // (2026-12-31): names without the title are passed over, the rest are read in turns and only once per guess.
  const mentions = mentionsTitle(info.titles), known = new Map<string, boolean>();
  const isTitle = async (f: TorBoxEntry) => {
    const name = `${f.container}\n${f.name}`;
    let yes = known.get(name);
    if (yes === undefined) {
      yes = (mentions(f.name) || mentions(f.container)) && await fileIsTitle(f, info, type, id).catch(() => false);
      known.set(name, yes);
    }
    return yes;
  };
  const titleFiles = async (fresh: boolean) => {
    const inventory = await torboxInventory(key, fetcher, fresh);
    const checked = await mapPaced('torbox_guess', inventory, async f => (await isTitle(f)) ? f : null);
    return distinct(checked.filter((f): f is TorBoxEntry => !!f));
  };
  // Cached list first; a list without a recent file is asked again fresh, then once more after a short pause.
  let files: TorBoxEntry[] = [];
  for (const attempt of [0, 1, 2]) {
    if (attempt === 2) await new Promise(resolve => setTimeout(resolve, options.retryMs ?? 1500));
    if (attempt && late()) break;
    files = await titleFiles(attempt > 0);
    const recent = files.filter(f => f.addedAt && now() - f.addedAt <= RECENT_MS);
    if (recent.length === 1 || (recent.length > 1 && recent[0]!.addedAt - recent[1]!.addedAt >= RECENT_GAP_MS)) return link(recent[0]!, 'recent', files.length);
    if (recent.length > 1) return null;
    // A file present with none recent: the play is not adding one, no need to wait.
    if (files.length && attempt >= 1) break;
  }
  return files.length === 1 ? link(files[0]!, 'only', 1) : null;
}
