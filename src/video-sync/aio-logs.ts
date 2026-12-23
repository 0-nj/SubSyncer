import { sameName } from './sources.js';
import { aioServer, selfHostLocked } from '../runtime-settings.js';
import type { RequestExtras } from '../types.js';
import { tmdbInfo } from '../stream-match.js';
import { fileIsTitle, type GuessOptions } from './guess.js';

/**
 * Which file AIOStreams really played (2026-12-14, self-hosted servers next to their own AIOStreams).
 *
 * AIOStreams plays a row through a failover chain: when the clicked file fails (a TorBox download that will not start,
 * an NZB that will not grab), it plays the next file of the chain. The player still reports the clicked row's name, size
 * and hash, so SubSyncer would time subtitles against a file nobody watched. Seen live: Forrest Gump FraMeSToR clicked,
 * the RuTracker "prodigy1201" file played.
 *
 * AIOStreams writes each step to its log ("resolving failover chain" with the clicked file first; "failover succeeded
 * on a lower-priority attempt" with the file that played instead), and its dashboard serves that log at
 * GET /api/v1/dashboard/logs. That API is admin only (AIOStreams has no narrower permission for it), so the owner gives
 * SubSyncer an AIOStreams admin login, in the admin Self-host tab or as AIOSTREAMS_LOGS_URL (the AIOStreams address, e.g.
 * http://aiostreams:3000), AIOSTREAMS_LOGS_USER, AIOSTREAMS_LOGS_PASS. SubSyncer only signs in and reads the log, at that address only, and never
 * follows a redirect. Off when SELF_HOST_FEATURES=false.
 *
 * The log does not say which AIOStreams user played what, so a play is matched by the clicked file's name within the
 * last few minutes: on a server shared by many people, two of them clicking the same file at once could be mixed up.
 */
export interface AioLogsConfig { origin: string; user: string; pass: string }
export function aioLogsConfig(server = aioServer()): AioLogsConfig | undefined {
  if (selfHostLocked()) return undefined;
  const { logsUrl: raw, logsUser: user, logsPass: pass } = server;
  if (!raw || !user || !pass) return undefined;
  try {
    const url = new URL(raw);
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return undefined;
    return { origin: url.origin, user, pass };
  } catch { return undefined; }
}

/** One step of a failover chain: `[↳ ]<name> (<kind> via <service>[, clicked|variant])`. */
export interface ChainEntry { name: string; kind: string; service: string; clicked: boolean }
export function parseChainLabel(label: string): ChainEntry | undefined {
  const m = /^\s*(?:↳\s*)?(.+?) \(([^()]*?) via ([^(),]+?)(?:, (clicked|variant))?\)\s*$/.exec(label);
  return m ? { name: m[1]!.trim(), kind: m[2]!.trim(), service: m[3]!.trim(), clicked: m[4] === 'clicked' } : undefined;
}

export interface LogRecord { seq: number; ts: number; line: string }
/** How long after the click a play is looked for: the player asks for subtitles within seconds of starting. */
export const PLAY_WINDOW_MS = 10 * 60_000;

/**
 * The file that played in place of the clicked `filename`, from AIOStreams' log; undefined when the clicked file itself
 * played (no lower-priority success), when it played the same file another way (a variant), or when nothing matches.
 */
export function playedInstead(records: LogRecord[], filename: string, now = Date.now()): ChainEntry | undefined {
  const sorted = records.filter(r => r.ts >= now - PLAY_WINDOW_MS && r.ts <= now).sort((a, b) => a.seq - b.seq);
  let chain: Set<string> | undefined, played: ChainEntry | undefined;
  for (const record of sorted) {
    let entry: { msg?: unknown; chain?: unknown; label?: unknown };
    try { entry = JSON.parse(record.line); } catch { continue; }
    if (entry.msg === 'resolving failover chain' && Array.isArray(entry.chain) && typeof entry.chain[0] === 'string') {
      const clicked = parseChainLabel(entry.chain[0]);
      // Every range request of a play logs the chain again, and its backups vary between requests (live: a DENDA file in
      // one of seven): all backups of the clicked file's chains count. The latest success among them is the file playing.
      if (clicked?.clicked && sameName(clicked.name, filename))
        for (const l of entry.chain) if (typeof l === 'string') (chain ??= new Set()).add(l.replace(/^\s*↳\s*/, '').trim());
    } else if (chain && entry.msg === 'failover succeeded on a lower-priority attempt' && typeof entry.label === 'string') {
      const label = entry.label.replace(/^\s*↳\s*/, '').trim(), step = parseChainLabel(label);
      if (step && chain.has(label)) played = step;
    }
  }
  return played && !sameName(played.name, filename) ? played : undefined;
}

let session: { key: string; cookie: string; expires: number } | undefined;
const SESSION_MS = 30 * 60_000, TIMEOUT_MS = 2500;
async function signIn(config: AioLogsConfig, fetcher: typeof fetch): Promise<string> {
  const key = config.origin + '\n' + config.user + '\n' + config.pass;
  if (session?.key === key && session.expires > Date.now()) return session.cookie;
  const res = await fetcher(config.origin + '/api/v1/auth/login', { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'content-type': 'application/json', 'user-agent': 'SubSyncer' }, body: JSON.stringify({ username: config.user, password: config.pass }) });
  const cookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
  if (res.status !== 200 || !cookie.startsWith('aiostreams.session=')) throw Error(`AIOStreams login refused (${res.status})`);
  session = { key, cookie, expires: Date.now() + SESSION_MS };
  return cookie;
}
async function readLog(config: AioLogsConfig, fetcher: typeof fetch, search: { q: string; module: string } = { q: 'failover', module: 'server,failover' }, limit = 2000): Promise<LogRecord[]> {
  const query = new URLSearchParams({ ...search, limit: String(limit) }).toString();
  for (let attempt = 0; attempt < 2; attempt++) {
    const cookie = await signIn(config, fetcher);
    const res = await fetcher(`${config.origin}/api/v1/dashboard/logs?${query}`, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { cookie, 'user-agent': 'SubSyncer' } });
    // An expired session (or AIOStreams restarted with a new secret) signs in once more.
    if ((res.status === 401 || res.status === 403) && attempt === 0) { session = undefined; continue; }
    if (res.status === 403) throw Error('AIOStreams log answered 403: this user is not an AIOStreams admin');
    if (res.status !== 200) throw Error(`AIOStreams log answered ${res.status}`);
    const body = await res.json() as { data?: { logs?: unknown } };
    const logs = Array.isArray(body.data?.logs) ? body.data.logs : [];
    return logs.filter((r): r is LogRecord => !!r && typeof r === 'object' && Number.isFinite((r as LogRecord).seq) && Number.isFinite((r as LogRecord).ts) && typeof (r as LogRecord).line === 'string');
  }
  return [];
}

/**
 * The request's video details for the file AIOStreams really played, when that differs from the clicked one; else the
 * details unchanged. Size and hash are dropped then: the player took them from the clicked row.
 */
export async function aioPlayedFile(extras: RequestExtras, options: { fetch?: typeof fetch; config?: AioLogsConfig; now?: number } = {}): Promise<RequestExtras> {
  const config = options.config ?? aioLogsConfig();
  if (!config || !extras.filename) return extras;
  try {
    const played = playedInstead(await readLog(config, options.fetch ?? fetch), extras.filename, options.now);
    if (!played) return extras;
    console.log(JSON.stringify({ event: 'aiostreams_log_played', clicked: extras.filename, played: played.name, kind: played.kind, service: played.service }));
    const { videoSize: _size, videoHash: _hash, ...rest } = extras;
    return { ...rest, filename: played.name };
  } catch (error) {
    console.log(JSON.stringify({ event: 'aiostreams_log_failure', error: error instanceof Error ? error.message.slice(0, 160) : 'unknown' }));
    return extras;
  }
}

/** How long after a click a play that names no file is looked for. Short: the app asks for subtitles within seconds of
 *  starting, and only the title ties the click to it. */
export const CLICK_WINDOW_MS = 3 * 60_000;
/** The different files clicked within the window, the one opened or read last first (a play logs its chain on every range request). */
export function clickedNames(records: LogRecord[], now = Date.now()): string[] {
  const names: string[] = [];
  for (const record of [...records].sort((a, b) => b.seq - a.seq)) {
    if (record.ts < now - CLICK_WINDOW_MS || record.ts > now) continue;
    let entry: { msg?: unknown; chain?: unknown };
    try { entry = JSON.parse(record.line); } catch { continue; }
    if (entry.msg !== 'resolving failover chain' || !Array.isArray(entry.chain) || typeof entry.chain[0] !== 'string') continue;
    const step = parseChainLabel(entry.chain[0]);
    if (step?.clicked && !names.some(n => sameName(n, step.name))) names.push(step.name);
  }
  return names;
}

/**
 * The name of the file being played, for an app that told nothing about it: the file of this movie or episode clicked
 * last in AIOStreams in the last minutes (or the one that played in its place). People switch versions quickly (3 of 4
 * real plays, 2026-12-22), so the newest click wins; the log does not say who clicked, so two viewers opening different
 * versions of one title within minutes can be mixed up, and the result is marked as a guess. Asked twice, as the click can be logged just after the request.
 */
export async function clickedFile(type: string, id: string, options: { fetch?: typeof fetch; config?: AioLogsConfig; now?: () => number; info?: GuessOptions['info']; retryMs?: number; /** Do not look a second time. */ once?: boolean } = {}): Promise<string | undefined> {
  const config = options.config ?? aioLogsConfig(), imdb = /^(tt\d+)/.exec(id)?.[1], now = options.now ?? Date.now;
  if (!config || !imdb || (type !== 'movie' && type !== 'series')) return undefined;
  try {
    const info = await (options.info ?? tmdbInfo)(imdb, type);
    if (!info) return undefined;
    for (const attempt of options.once ? [0] : [0, 1]) {
      if (attempt) await new Promise(resolve => setTimeout(resolve, options.retryMs ?? 1500));
      const records = await readLog(config, options.fetch ?? fetch), ours: string[] = [];
      for (const name of clickedNames(records, now()))
        if (await fileIsTitle({ containerId: 0, fileId: 0, kind: 'log', addedAt: 0, container: '', name, size: 0 }, info, type, id).catch(() => false)) ours.push(name);
      if (ours.length) {
        const name = playedInstead(records, ours[0]!, now())?.name ?? ours[0];
        console.log(JSON.stringify({ event: 'aiostreams_log_clicked', mediaId: id, files: ours.length }));
        return name;
      }
    }
  } catch (error) {
    console.log(JSON.stringify({ event: 'aiostreams_log_failure', error: error instanceof Error ? error.message.slice(0, 160) : 'unknown' }));
  }
  return undefined;
}

/**
 * The releases AIOStreams' download engine imported within the play window, latest first ("release <id> imported in
 * N ms"; logged again on every play of a release already in the library). [] without the log login or on any error.
 * Picks which of two same-name copies of a Usenet release played (webdav.ts).
 */
export function importedIds(records: LogRecord[], now = Date.now()): string[] {
  const ids: string[] = [];
  for (const record of records.filter(r => r.ts >= now - PLAY_WINDOW_MS && r.ts <= now).sort((a, b) => b.seq - a.seq)) {
    let msg: unknown;
    try { msg = (JSON.parse(record.line) as { msg?: unknown }).msg; } catch { continue; }
    const id = typeof msg === 'string' ? /^release ([0-9a-f]{40}) imported\b/i.exec(msg)?.[1]?.toLowerCase() : undefined;
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}
export async function recentImports(options: { fetch?: typeof fetch; config?: AioLogsConfig; now?: number } = {}): Promise<string[]> {
  const config = options.config ?? aioLogsConfig();
  if (!config) return [];
  try { return importedIds(await readLog(config, options.fetch ?? fetch, { q: 'imported', module: 'engine' }), options.now); }
  catch (error) {
    console.log(JSON.stringify({ event: 'aiostreams_log_failure', error: error instanceof Error ? error.message.slice(0, 160) : 'unknown' }));
    return [];
  }
}

/** The Self-host tab's "Test connection": can this login sign in and read the log? */
export async function checkAioLogs(config = aioLogsConfig(), fetcher: typeof fetch = fetch): Promise<string> {
  if (!config) return 'not set';
  try { session = undefined; await readLog(config, fetcher, { q: 'failover', module: 'server' }, 1); return 'ok'; }
  catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 160) : 'unknown';
    return /login refused \((401|403)\)/.test(message) ? 'login refused: check the user name and password' : /^AIOStreams/.test(message) ? message : 'cannot reach ' + config.origin + ' (' + message + ')';
  }
}
