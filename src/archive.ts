/**
 * Subtitle archives from untrusted uploads: ZIP and RAR, and one archive packed inside another.
 * Only bounded declared sizes are inflated, and inflating stops as soon as the real output passes the declared size
 * (no zip bombs). The ZIP central directory is read here, not by fflate's unzipSync, which trusts declared sizes and
 * entry counts.
 */
import { Inflate } from 'fflate';
import { createExtractorFromData } from 'node-unrar-js';
import { decodeSubtitle } from './shift/encoding.js';
import { canonicalLanguage } from './languages.js';

export interface ArchiveTarget {
  season?: number; episode?: number; language?: string;
  /** The episode counted from the series start, for absolutely numbered anime packs ("Show - 19.srt" for S2E7). */
  absoluteEpisode?: number;
}

/** An archive that holds no subtitle at all (a read-me, an .nfo, a picture). Permanent for that upload. */
export class NoSubtitleInArchive extends Error {
  constructor() { super('Subtitle archive has no subtitle file'); this.name = 'NoSubtitleInArchive'; }
}

/** A pack that has subtitles, but none for the requested episode. Permanent for that upload and episode. */
export class EpisodeNotInArchive extends Error {
  constructor() { super('Episode not found in subtitle archive'); this.name = 'EpisodeNotInArchive'; }
}

/** An archive format we cannot open (7z). Permanent for that upload. */
export class UnsupportedArchive extends Error {
  constructor(format: string) { super(format + ' subtitle archives are not supported'); this.name = 'UnsupportedArchive'; }
}

/** Largest subtitle we will decompress/serve (a real one is tens of KB). */
const MAX_SUB_BYTES = 2_000_000;
/** Largest archive opened from inside another one. */
const MAX_INNER_ARCHIVE = 10_000_000;
const SUBTITLE = /\.(srt|ass|ssa|vtt)$/i;
const INNER = /\.(zip|rar)$/i;

export const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b;
/** RAR 4 and 5 both start with `Rar!\x1a\x07`. */
export const isRar = (b: Uint8Array) => b[0] === 0x52 && b[1] === 0x61 && b[2] === 0x72 && b[3] === 0x21 && b[4] === 0x1a && b[5] === 0x07;
/** 7z: `7z\xbc\xaf\x27\x1c`. Not opened, but recognised so its bytes are not decoded as a subtitle. */
export const is7z = (b: Uint8Array) => b[0] === 0x37 && b[1] === 0x7a && b[2] === 0xbc && b[3] === 0xaf && b[4] === 0x27 && b[5] === 0x1c;
export const isArchive = (b: Uint8Array) => isZip(b) || isRar(b) || is7z(b);

// named: some entry was a subtitle by its name, admitted or not (too large, encrypted); unsure: an inner archive
// couldn't be read. Either way the archive isn't one with "no subtitle", which hides the upload for 30 days.
interface Budget { total: number; count: number; named?: boolean; unsure?: boolean }
type Files = Record<string, Uint8Array>;

function admit(name: string, size: number, budget: Budget, depth: number): boolean {
  const inner = depth === 0 && INNER.test(name);
  if (SUBTITLE.test(name)) budget.named = true;
  else if (!inner) return false;
  if (size > (inner ? MAX_INNER_ARCHIVE : MAX_SUB_BYTES) || budget.total + size > 16_000_000 || budget.count >= 400) return false;
  budget.total += size; budget.count++; return true;
}

/** A ZIP that lies about itself: more entries than its bytes can hold, two entries on one local header, data past
 *  the end, or more inflated bytes than declared. The whole archive is refused. */
class BadZip extends Error {
  constructor(why: string) { super('Malformed subtitle archive: ' + why); this.name = 'BadZip'; }
}

const u16 = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8);
const u32 = (b: Uint8Array, at: number) => (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24)) >>> 0;
const u64 = (b: Uint8Array, at: number) => u32(b, at) + u32(b, at + 4) * 4294967296;
/** Smallest central-directory record: 46 bytes plus name, extra and comment. */
const CD_RECORD = 46;
/** Compressed bytes per Inflate push: deflate expands at most ~1032x, so one push yields at most about 1 MB. */
const INFLATE_STEP = 1024;

/** Inflate raw DEFLATE data, refusing it once the output passes `limit` bytes. */
function inflateBounded(data: Uint8Array, limit: number): Uint8Array {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const inflater = new Inflate((chunk) => {
    size += chunk.length;
    if (size > limit) throw new BadZip('entry inflates past its declared size');
    chunks.push(chunk);
  });
  for (let at = 0; at < data.length; at += INFLATE_STEP) {
    const end = Math.min(data.length, at + INFLATE_STEP);
    inflater.push(data.subarray(at, end), end === data.length);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }
  return out;
}

function zipFiles(zip: Uint8Array, budget: Budget, depth: number): Files {
  // End of central directory: 22 bytes plus a comment of up to 65,535.
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65535); i--) if (u32(zip, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new BadZip('no central directory');
  let count = u16(zip, eocd + 10), cdSize = u32(zip, eocd + 12), cdOffset = u32(zip, eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const locator = eocd - 20;
    if (locator < 0 || u32(zip, locator) !== 0x07064b50) throw new BadZip('ZIP64 locator missing');
    const z64 = u64(zip, locator + 8);
    if (z64 + 56 > zip.length || u32(zip, z64) !== 0x06064b50) throw new BadZip('ZIP64 record missing');
    count = u64(zip, z64 + 32); cdSize = u64(zip, z64 + 40); cdOffset = u64(zip, z64 + 48);
  }
  if (cdOffset + cdSize > zip.length || count * CD_RECORD > cdSize) throw new BadZip('entry count does not fit the directory');
  const out: Files = {};
  const offsets = new Set<number>();
  let at = cdOffset;
  for (let n = 0; n < count; n++) {
    if (at + CD_RECORD > cdOffset + cdSize || u32(zip, at) !== 0x02014b50) throw new BadZip('broken directory record');
    const flags = u16(zip, at + 8), method = u16(zip, at + 10);
    let compressed = u32(zip, at + 20), size = u32(zip, at + 24);
    const nameLength = u16(zip, at + 28), extraLength = u16(zip, at + 30), commentLength = u16(zip, at + 32);
    let local = u32(zip, at + 42);
    const nameStart = at + CD_RECORD, extraStart = nameStart + nameLength, next = extraStart + extraLength + commentLength;
    if (next > cdOffset + cdSize) throw new BadZip('broken directory record');
    const nameBytes = zip.subarray(nameStart, extraStart);
    // Bit 11: UTF-8 name; otherwise read byte by byte (as fflate does).
    const name = flags & 0x800 ? new TextDecoder().decode(nameBytes) : String.fromCharCode(...nameBytes);
    if (compressed === 0xffffffff || size === 0xffffffff || local === 0xffffffff) {
      // ZIP64 extra field: the 64-bit values, in this order, for those set to 0xffffffff.
      for (let e = extraStart; e + 4 <= extraStart + extraLength;) {
        const id = u16(zip, e), length = u16(zip, e + 2);
        if (id === 0x0001) {
          let f = e + 4;
          if (size === 0xffffffff) { size = u64(zip, f); f += 8; }
          if (compressed === 0xffffffff) { compressed = u64(zip, f); f += 8; }
          if (local === 0xffffffff) local = u64(zip, f);
          break;
        }
        e += 4 + length;
      }
    }
    at = next;
    if (offsets.has(local)) throw new BadZip('two entries share one local header');
    offsets.add(local);
    if (flags & 1) { if (SUBTITLE.test(name) || INNER.test(name)) budget.unsure = true; continue; } // encrypted
    if (!admit(name, size, budget, depth)) continue;
    if (local + 30 > zip.length || u32(zip, local) !== 0x04034b50) throw new BadZip('local header missing');
    const dataStart = local + 30 + u16(zip, local + 26) + u16(zip, local + 28);
    if (dataStart + compressed > zip.length) throw new BadZip('entry data past the end');
    const data = zip.subarray(dataStart, dataStart + compressed);
    let body: Uint8Array;
    if (method === 0) body = data.slice();
    else if (method === 8) body = inflateBounded(data, size);
    else throw new BadZip('unknown compression method ' + method);
    if (body.length !== size) throw new BadZip('entry size differs from its declared size');
    out[name] = body;
  }
  return out;
}

async function rarFiles(rar: Uint8Array, budget: Budget, depth: number): Promise<Files> {
  const data = rar.buffer.slice(rar.byteOffset, rar.byteOffset + rar.byteLength) as ArrayBuffer;
  const extractor = await createExtractorFromData({ data });
  const { files } = extractor.extract({ files: (h) => {
    if (h.flags.directory) return false;
    if (h.flags.encrypted) { if (SUBTITLE.test(h.name) || INNER.test(h.name)) budget.unsure = true; return false; }
    return admit(h.name, h.unpSize, budget, depth);
  } });
  const out: Files = {};
  // The unpacked length is checked too, not only the header's unpSize that admit() saw.
  for (const file of files) if (file.extraction) {
    const name = file.fileHeader.name, inner = depth === 0 && INNER.test(name);
    if (file.extraction.length > (inner ? MAX_INNER_ARCHIVE : MAX_SUB_BYTES) || file.extraction.length > file.fileHeader.unpSize) throw new Error('Subtitle in archive is larger than declared');
    out[name] = file.extraction;
  }
  return out;
}

/** Subtitle files of a ZIP, without opening archives inside it. */
export function zipSubtitles(zip: Uint8Array): Files {
  return zipFiles(zip, { total: 0, count: 0 }, 1);
}

/** Subtitle files of an archive, with those of archives packed inside it (one level). */
export async function archiveSubtitles(bytes: Uint8Array): Promise<Files> {
  if (is7z(bytes)) throw new UnsupportedArchive('7z');
  const budget: Budget = { total: 0, count: 0 };
  const outer = isRar(bytes) ? await rarFiles(bytes, budget, 0) : zipFiles(bytes, budget, 0);
  const out: Files = {};
  for (const [name, body] of Object.entries(outer)) {
    if (SUBTITLE.test(name)) { out[name] = body; continue; }
    try {
      const inner = isRar(body) ? await rarFiles(body, budget, 1) : isZip(body) ? zipFiles(body, budget, 1) : {};
      for (const [innerName, innerBody] of Object.entries(inner)) out[name + '/' + innerName] = innerBody;
    } catch { budget.unsure = true; /* a broken inner archive is skipped; the outer one may still hold the subtitle */ }
  }
  if (!Object.keys(out).length && (budget.named || budget.unsure)) throw new Error('Subtitle in archive is too large, encrypted or unreadable');
  return out;
}

/** Pack names that differ in one number only ("Show [05].srt", "Show.105.srt"): that number is the episode,
 *  plain or as season*100+episode. Anything less clear-cut is not guessed. */
function varyingNumber(bases: string[], e: number, s: number, names: string[]): string | undefined {
  const numbers = bases.map(n => (n.match(/\d+/g) ?? []).map(Number));
  const width = numbers[0]!.length;
  if (!width || numbers.some(list => list.length !== width)) return undefined;
  const varying = [...Array(width).keys()].filter(i => new Set(numbers.map(list => list[i])).size > 1);
  if (varying.length !== 1) return undefined;
  const at = varying[0]!, values = numbers.map(list => list[at]!);
  const compact = values.every(v => v > s * 100 && v < s * 100 + 100);
  const hits = names.filter((_, k) => values[k] === (compact ? s * 100 + e : e));
  return hits.length === 1 ? hits[0] : undefined;
}

/** macOS resource forks (`__MACOSX/`, `._name.srt`) are not subtitles. */
const JUNK = /(?:^|\/)(?:__MACOSX\/|\._)/;

const baseName = (n: string) => n.replace(/\\/g, '/').split('/').at(-1)!;

/** The pack entry for episode `e` of season `s`: SxxEyy (also inside a multi-episode SxxEyyEzz), then looser
 *  episode markers in names that do not state another season. */
function findEpisode(names: string[], e: number, s: number, seasonMarkers = true): string | undefined {
  // A name stating another season (S02E07, S02) is never the episode of this one.
  const otherSeason = (n: string) => [...baseName(n).matchAll(/(?:^|[^a-z0-9])s0*(\d{1,2})(?=[ ._-]*e\d|[^a-z0-9]|$)/gi)].some(m => Number(m[1]) !== s);
  const loose = names.filter(n => !otherSeason(n));
  return (seasonMarkers ? names.find(n => new RegExp('(?:s0*' + s + '(?:[ ._-]*e\\d+)*[ ._-]*e0*' + e + '|(?:^|[^0-9])0*' + s + 'x0*' + e + ')(?![0-9])', 'i').test(baseName(n))) : undefined)
    ?? loose.find(n => new RegExp('(?:^|[ ._-])(?:e|ep)[ ._-]*0*' + e + '(?![0-9])', 'i').test(baseName(n)))
    ?? loose.find(n => new RegExp('\\s-\\s*0*' + e + '(?:v\\d)?(?![0-9])').test(baseName(n)))
    ?? loose.find(n => new RegExp('(?:episode|الحلق[ةه]|حلق[ةه])[ ._-]*0*' + e + '(?![0-9])', 'i').test(baseName(n)))
    ?? (loose.length > 1 ? varyingNumber(loose.map(baseName), e, s, loose) : undefined);
}

/** Without an episode: a file named for the language, then the largest (a full track over a forced one). */
function pickFile(files: Files, names: string[], language?: string): string {
  const lang = language ? canonicalLanguage(language) : undefined;
  const named = lang ? names.filter(n => baseName(n).toLowerCase().split(/[^a-z\u0600-\u06ff]+/).some(t => t.length >= 2 && canonicalLanguage(t) === lang)) : [];
  const pool = named.length ? named : names;
  return pool.reduce((best, n) => files[n]!.length > files[best]!.length ? n : best, pool[0]!);
}

/** The subtitle for the requested episode, else the best single file. */
export function pickSubtitle(files: Files, opts: ArchiveTarget = {}): string {
  const names = Object.keys(files).filter(n => !JUNK.test(n.replace(/\\/g, '/'))).sort();
  if (!names.length) throw new NoSubtitleInArchive();
  let name: string | undefined;
  if (opts.episode !== undefined && names.length > 1) {
    const e = opts.episode, s = opts.season ?? 1, abs = opts.absoluteEpisode;
    name = findEpisode(names, e, s)
      ?? (abs !== undefined && abs !== e ? findEpisode(names, abs, s, false) : undefined);
    if (!name) throw new EpisodeNotInArchive();
  } else {
    name = pickFile(files, names, opts.language);
  }
  return decodeSubtitle(Buffer.from(files[name]!), opts.language).text;
}

/** Subtitle text from a ZIP or RAR download. */
export async function extractSubtitle(bytes: Uint8Array, opts: ArchiveTarget = {}): Promise<string> {
  return pickSubtitle(await archiveSubtitles(bytes), opts);
}
