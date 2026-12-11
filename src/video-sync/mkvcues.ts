import {planGroupedReads} from './grouped-reads.js';
import {envInt,pacedBacklogMs,pacedSlot,pacingKey} from './pacer.js';
// Adapted from rples/StremioSubtitlesSync (MIT), commit fbff245. See LICENSE.mit.
import {embeddedLanguage,embeddedTrackRank} from './track-language.js';
import {timingFailure,TimingError} from './diagnostics.js';
import type { VideoReader } from "./range.js";
export interface Cue {start:number;end:number;text:string}
export interface EmbeddedTextDiagnostic {stage:'index'|'track'|'packet'|'demux';code:string;language?:string;codec?:string;cues?:number;plannedRequests?:number;plannedBytes?:number}

/**
 * Subtitle timings from a Matroska seek index (Cues): MKVToolNix lists every subtitle packet there, so a
 * few hundred KB of range reads give a complete reference without decoding media.
 */

const ID = {
  EBML: 0x1a45dfa3,
  Segment: 0x18538067,
  SeekHead: 0x114d9b74,
  Seek: 0x4dbb,
  SeekID: 0x53ab,
  SeekPosition: 0x53ac,
  Info: 0x1549a966,
  TimestampScale: 0x2ad7b1,
  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  TrackNumber: 0xd7,
  TrackType: 0x83,
  CodecID: 0x86,
  DefaultDuration: 0x23e383,
  Cluster: 0x1f43b675,
  Cues: 0x1c53bb6b,
  CuePoint: 0xbb,
  CueTime: 0xb3,
  CueTrackPositions: 0xb7,
  CueTrack: 0xf7,
  CueDuration: 0xb2,
};

/** Enough for the seek table and track list of any ordinary file. */
const HEAD_BYTES = 256 * 1024;
/** Bound metadata reads; multilingual remux cue indexes can exceed 4 MB. */
const MAX_ELEMENT_BYTES = 4 * 1024 * 1024;
const MAX_CUES_BYTES = 16 * 1024 * 1024;
const TRACK_TYPE_SUBTITLE = 17;
const TRACK_TYPE_VIDEO = 1;
/** Longer than any one line stays up. A gap this long means a clear event went missing. */
const MAX_LINE_MS = 10_000;
/** For an entry with a start but no end, a typical line length. */
const DEFAULT_LINE_MS = 2_000;

export interface IndexedTrack {
  /** Index among subtitle tracks only, the same numbering as ffprobe's s:N. */
  order: number;
  codec: string;
  cues: Cue[];
  language?:string; forced?:boolean; name?:string; durationSeconds?:number; durationsKnown?:boolean;
  /** Frame rate of the first video track, from its DefaultDuration, when the file declares one. */
  fps?:number;
}

interface Entry {
  start: number;
  duration: number | undefined;
}

/** Timings of every subtitle track from the index alone; null if not Matroska or unindexed. */
export async function readIndexedSubtitles(
  url: string,
  reader:Pick<VideoReader,"read">,
): Promise<IndexedTrack[] | null> {
  const head = await readRange(url, 0, HEAD_BYTES - 1, reader);
  const top = children(head, 0, head.length, true);
  if (top[0]?.id !== ID.EBML) return null;
  const segment = top.find((el) => el.id === ID.Segment);
  if (!segment) return null;
  // Seek positions count from the start of the segment's data.
  const base = segment.start;

  const seeks = new Map<number, number>();
  let info: Region | null = null;
  let tracks: Region | null = null;
  for (const el of children(head, base, head.length)) {
    if (el.end > head.length || el.id === ID.Cluster) break;
    if (el.id === ID.SeekHead) readSeekHead(head, el, seeks);
    else if (el.id === ID.Info) info = { buf: head, start: el.start, end: el.end };
    else if (el.id === ID.Tracks) tracks = { buf: head, start: el.start, end: el.end };
  }

  tracks ??= await readElementAt(url, base, seeks.get(ID.Tracks), ID.Tracks, reader);
  info ??= await readElementAt(url, base, seeks.get(ID.Info), ID.Info, reader);
  const cues = await readElementAt(url, base, seeks.get(ID.Cues), ID.Cues, reader);
  if (!tracks || !cues) return null;

  const scaleNs = info ? timestampScale(info) : 1_000_000;
  const subtitleTracks = listSubtitleTracks(tracks);
  if (subtitleTracks.length === 0) return null;

  const entries = collectEntries(cues, scaleNs, indexedTrackNumbers(subtitleTracks));
  const fps = videoFps(tracks);
  return subtitleTracks.map((track) => {
    // More index entries than any real track (as readIndexedTextSubtitles): the track is given no cues, so it is not used.
    const list = entries.get(track.number);
    if (list && list.length > maxTrackEntries(track.codec)) entries.set(track.number, []);
    const durationsKnown=(entries.get(track.number)??[]).length>0 && (entries.get(track.number)??[]).every(entry=>entry.duration!==undefined&&entry.duration>0);
    const cues=indexToCues(entries.get(track.number) ?? [], track.codec);
    return {
    ...(fps ? { fps } : {}),
    language:track.language,forced:track.forced,name:track.name,durationSeconds:info?duration(info,scaleNs):undefined,
    durationsKnown,
    order: track.order,
    codec: track.codec,
    cues: durationsKnown&&/^S_TEXT\/(ASS|SSA)$/.test(track.codec)?dialogueCues(cues):cues,
  };});
}

/** Shorter than anyone reads: karaoke syllables and sign flickers. */
const MIN_DIALOGUE_MS = 300;
/** More lines than this on screen together is a sign or song stack, not dialogue. */
const MAX_DIALOGUE_STACK = 2;

/**
 * Anime ASS tracks mix songs, karaoke and on-screen signs into the dialogue, which
 * misleads the timing. The index has no text or style, so dialogue is told apart
 * by timing alone: very short or very long lines, and overlapping groups that ever
 * stack more than two lines, are dropped. When fewer than 50 lines are left, or they
 * no longer cover 60% of the track's running time, the track is returned unchanged.
 */
export function dialogueCues(cues: Cue[]): Cue[] {
  const sorted = [...cues].sort((a, b) => a.start - b.start);
  // Too long for a spoken line: out before grouping, so a sign held for minutes can't chain real lines into one group.
  // Very short ones stay for now: karaoke syllables are what give a song's group away (dropped after).
  const lines = sorted.filter(cue => cue.end - cue.start <= MAX_LINE_MS);
  const kept: Cue[] = [];
  for (let i = 0; i < lines.length;) {
    // One group = lines that overlap, directly or through each other.
    let end = lines[i]!.end, j = i + 1;
    while (j < lines.length && lines[j]!.start < end) { end = Math.max(end, lines[j]!.end); j++; }
    const group = lines.slice(i, j);
    let stack = 0;
    const ends: number[] = [];
    for (const cue of group) {
      for (let k = ends.length - 1; k >= 0; k--) if (ends[k]! <= cue.start) ends.splice(k, 1);
      ends.push(cue.end);
      stack = Math.max(stack, ends.length);
      // Past the limit the group goes anyway: stop here, so `ends` never grows beyond MAX_DIALOGUE_STACK + 1.
      if (stack > MAX_DIALOGUE_STACK) break;
    }
    if (stack <= MAX_DIALOGUE_STACK) for (const cue of group) if (cue.end - cue.start >= MIN_DIALOGUE_MS) kept.push(cue);
    i = j;
  }
  // Coverage counts the minutes that still have a line: dropping a stretch of real dialogue shows up as empty minutes.
  const minutes = (list: Cue[]) => new Set(list.map(cue => Math.floor(cue.start / 60000))).size;
  return kept.length >= 50 && minutes(kept) >= minutes(sorted) * 0.6 ? kept : cues;
}

/** Index entries to cues: text tracks carry durations; PGS show/clear events are paired. */
export function indexToCues(entries: Entry[], codec: string): Cue[] {
  const sorted = [...entries].sort((a, b) => a.start - b.start);
  if (sorted.length > 0 && sorted.every((e) => e.duration !== undefined && e.duration > 0)) {
    return sorted.map((e) => ({
      start: Math.round(e.start),
      end: Math.round(e.start + e.duration!),
      text: "",
    }));
  }
  if (codec === "S_HDMV/PGS") return pairShowClear(sorted.map((e) => e.start));
  return sorted.map((e) => ({
    start: Math.round(e.start),
    end: Math.round(e.start + (e.duration ?? DEFAULT_LINE_MS)),
    text: "",
  }));
}

/** Pair PGS show/clear events; a gap longer than any line restarts the pairing after a missing clear. */
export function pairShowClear(times: number[]): Cue[] {
  const unique = [...new Set(times)].sort((a, b) => a - b);
  const cues: Cue[] = [];
  let i = 0;
  while (i < unique.length) {
    const start = unique[i]!;
    const next = unique[i + 1];
    if (next !== undefined && next - start <= MAX_LINE_MS) {
      cues.push({ start: Math.round(start), end: Math.round(next), text: "" });
      i += 2;
    } else {
      cues.push({ start: Math.round(start), end: Math.round(start + DEFAULT_LINE_MS), text: "" });
      i += 1;
    }
  }
  return cues;
}

interface Region {
  buf: Buffer;
  start: number;
  end: number;
}

interface Element {
  id: number;
  /** Where the element's data starts. */
  start: number;
  /** Where it ends. Past the buffer when the read cut it short. */
  end: number;
}

async function readRange(url:string,from:number,to:number,reader:Pick<VideoReader,"read">):Promise<Buffer> {
  return (await reader.read(from,to,url)).bytes;
}

async function readElementAt(
  url: string,
  base: number,
  position: number | undefined,
  expectedId: number,
  reader:Pick<VideoReader,"read">,
): Promise<Region | null> {
  if (position === undefined) return null;
  const offset = base + position;
  const header = await readRange(url, offset, offset + 11, reader);
  const id = readId(header, 0, header.length);
  if (!id || id.id !== expectedId) return null;
  const size = readSize(header, id.len, header.length);
  if (!size || size.unknown || size.value > (expectedId === ID.Cues ? MAX_CUES_BYTES : MAX_ELEMENT_BYTES)) return null;

  const headerLength = id.len + size.len;
  const length = headerLength + size.value;
  const chunks: Buffer[] = [];
  // Keep each request within VideoReader's 4 MB range limit and its existing
  // total byte/time budgets. Reject truncated indexes instead of using a prefix.
  for (let start = 0; start < length; start += MAX_ELEMENT_BYTES) {
    const count = Math.min(MAX_ELEMENT_BYTES, length - start);
    const chunk = await readRange(url, offset + start, offset + start + count - 1, reader);
    if (chunk.length !== count) return null;
    chunks.push(chunk);
  }
  const buf = Buffer.concat(chunks, length);
  return { buf, start: headerLength, end: length };
}

/** EBML ids keep their length marker bits, so the raw bytes are the id. */
function readId(b: Buffer, p: number, to: number): { id: number; len: number } | null {
  const first = b[p];
  if (first === undefined || first === 0) return null;
  const len = Math.clz32(first) - 23;
  if (len > 4 || p + len > to) return null;
  let id = 0;
  for (let i = 0; i < len; i++) id = id * 256 + b[p + i]!;
  return { id, len };
}

function readSize(
  b: Buffer,
  p: number,
  to: number,
): { value: number; len: number; unknown: boolean } | null {
  const first = b[p];
  if (first === undefined || first === 0) return null;
  const len = Math.clz32(first) - 23;
  if (len > 8 || p + len > to) return null;
  const mask = 0xff >> len;
  let value = first & mask;
  let unknown = value === mask;
  for (let i = 1; i < len; i++) {
    value = value * 256 + b[p + i]!;
    if (b[p + i] !== 0xff) unknown = false;
  }
  return { value, len, unknown };
}

/**
 * Child elements of [from, to). Sizes are untrusted: children past their parent are dropped. `partial`
 * keeps one trailing child cut off by the read; callers check `end` before using it.
 */
function children(b: Buffer, from: number, to: number, partial = false, max = Infinity): Element[] {
  const out: Element[] = [];
  to = Math.min(to, b.length);
  let p = from;
  // Callers that pass `max` read a result that long as "too many" and stop.
  while (p < to && out.length < max) {
    const id = readId(b, p, to);
    if (!id) break;
    const size = readSize(b, p + id.len, to);
    if (!size) break;
    const start = p + id.len + size.len;
    const end = size.unknown ? to : start + size.value;
    if (end > to) { if (partial) out.push({ id: id.id, start, end }); break; }
    out.push({ id: id.id, start, end });
    p = end;
  }
  return out;
}

/** Big-endian unsigned integer of at most 8 bytes; NaN for anything a valid file cannot contain. */
function uint(b: Buffer, from: number, to: number): number {
  if (to - from > 8 || to > b.length || from > to) return NaN;
  let value = 0;
  for (let i = from; i < to; i++) value = value * 256 + b[i]!;
  return value;
}
/** EBML float (4 or 8 bytes), bounds-checked. */
function float(b: Buffer, from: number, to: number): number {
  if (to > b.length) return NaN;
  return to - from === 8 ? b.readDoubleBE(from) : to - from === 4 ? b.readFloatBE(from) : NaN;
}

function readSeekHead(b: Buffer, seekHead: Element, into: Map<number, number>): void {
  for (const seek of children(b, seekHead.start, seekHead.end)) {
    if (seek.id !== ID.Seek) continue;
    let target = 0;
    let position: number | undefined;
    for (const field of children(b, seek.start, seek.end)) {
      if (field.id === ID.SeekID) target = uint(b, field.start, field.end) || 0;
      else if (field.id === ID.SeekPosition) position = uint(b, field.start, field.end);
    }
    // The first entry wins; later ones usually point at a second seek table.
    if (target && position !== undefined && Number.isSafeInteger(position) && !into.has(target)) into.set(target, position);
  }
}

function timestampScale(info: Region): number {
  for (const field of children(info.buf, info.start, info.end)) {
    if (field.id === ID.TimestampScale) { const scale = uint(info.buf, field.start, field.end); return Number.isSafeInteger(scale) && scale > 0 ? scale : 1_000_000; }
  }
  return 1_000_000;
}

function listSubtitleTracks(tracks: Region): Array<{ number:number;codec:string;order:number;language?:string;forced?:boolean;name?:string }> {
  const out: Array<{ number:number;codec:string;order:number;language?:string;forced?:boolean;name?:string }> = [];
  for (const entry of children(tracks.buf, tracks.start, tracks.end)) {
    if (entry.id !== ID.TrackEntry) continue;
    let number = 0;
    let type = 0;
    let codec = "";let language:string|undefined,name:string|undefined,forced=false;
    for (const field of children(tracks.buf, entry.start, entry.end)) {
      if (field.id === ID.TrackNumber) number = uint(tracks.buf, field.start, field.end);
      else if (field.id === ID.TrackType) type = uint(tracks.buf, field.start, field.end);
      else if(field.id===0x22b59c||field.id===0x22b59d)language=tracks.buf.subarray(field.start,field.end).toString("utf8");
      else if(field.id===0x536e)name=tracks.buf.subarray(field.start,field.end).toString("utf8");
      else if(field.id===0x55aa)forced=uint(tracks.buf,field.start,field.end)===1;
      else if (field.id === ID.CodecID) {
        codec = tracks.buf.subarray(field.start, field.end).toString("latin1").replace(/\0+$/, "");
      }
    }
    // Subtitle streams are numbered in track list order, as ffprobe does.
    if (type === TRACK_TYPE_SUBTITLE && number > 0) out.push({ number, codec, order: out.length,language,forced,name });
  }
  return out;
}

/** Frames per second of the first video track (TrackType 1) from DefaultDuration, in ns per frame. */
export function videoFps(tracks: Region): number | undefined {
  for (const entry of children(tracks.buf, tracks.start, tracks.end)) {
    if (entry.id !== ID.TrackEntry) continue;
    let type = 0, frameNs = NaN;
    for (const field of children(tracks.buf, entry.start, entry.end)) {
      if (field.id === ID.TrackType) type = uint(tracks.buf, field.start, field.end);
      else if (field.id === ID.DefaultDuration) frameNs = uint(tracks.buf, field.start, field.end);
    }
    if (type !== TRACK_TYPE_VIDEO) continue;
    const fps = 1e9 / frameNs;
    return Number.isFinite(fps) && fps >= 1 && fps <= 300 ? Math.round(fps * 1000) / 1000 : undefined;
  }
  return undefined;
}

/** Index entries kept per track: plain text tracks have one per line (as readIndexedTextSubtitles' 5,000); PGS/VobSub
 *  have two (show and clear) and typeset anime ASS carries signs and karaoke on top of its dialogue, so they get twice
 *  that. Collecting stops one past the larger cap, so a forged index cannot fill memory either. */
const MAX_TEXT_TRACK_ENTRIES = 5000;
const MAX_TRACK_ENTRIES = 10_000;
const maxTrackEntries = (codec: string) => /^S_TEXT\/(UTF8|WEBVTT)$/.test(codec) ? MAX_TEXT_TRACK_ENTRIES : MAX_TRACK_ENTRIES;
/** All positions of one index together (any track), counted as they are read: one CuePoint of millions of empty
 *  2-byte CueTrackPositions allocated ~70x the 16 MB index (heap out of memory). A real file spends ~24 bytes per
 *  position (Interstellar's 102 GB IMAX remux: 304,612 positions for video and 75 PGS tracks in 7.3 MB), so the
 *  16 MB index cap already bounds real files near 700,000; past this the index is forged and not used. */
const MAX_INDEX_POSITIONS = 1_000_000;
/** Subtitle tracks whose index entries are kept, best first as the timing service ranks them (text before
 *  pictures, English/Arabic, full before SDH). Only these are stored, so stored entries stay within
 *  MAX_INDEXED_TRACKS × MAX_TRACK_ENTRIES however many tracks a remux lists (75 in the Interstellar one). */
const MAX_INDEXED_TRACKS = 24;
const languageOrder = (language: string | undefined): number => { const rank = ['en', 'ar'].indexOf(embeddedLanguage(language)); return rank < 0 ? 9 : rank; };
function indexedTrackNumbers(tracks: Array<{ number: number; codec: string; language?: string; forced?: boolean; name?: string }>): Set<number> {
  const skipped = (t: { forced?: boolean; name?: string }) => Number(!!t.forced || /signs|songs|karaoke|forced/i.test(t.name || ''));
  const ranked = [...tracks].sort((a, b) => skipped(a) - skipped(b) || Number(/PGS|VOBSUB/.test(a.codec)) - Number(/PGS|VOBSUB/.test(b.codec)) ||
    languageOrder(a.language) - languageOrder(b.language) || embeddedTrackRank(a.language, undefined, a.name) - embeddedTrackRank(b.language, undefined, b.name));
  return new Set(ranked.slice(0, MAX_INDEXED_TRACKS).map((t) => t.number));
}

function collectEntries(cues: Region, scaleNs: number, wanted: Set<number>): Map<number, Entry[]> {
  const toMs = (value: number): number => (value * scaleNs) / 1e6;
  const byTrack = new Map<number, Entry[]>();
  let total = 0;
  for (const point of children(cues.buf, cues.start, cues.end, false, MAX_INDEX_POSITIONS + 1)) {
    if (point.id !== ID.CuePoint || point.end > cues.end) continue;
    let time: number | undefined;
    const positions: Array<{ track: number; duration: number | undefined }> = [];
    // Bounded before the list is built: one CuePoint can hold millions of empty children.
    const fields = children(cues.buf, point.start, point.end, false, MAX_INDEX_POSITIONS - total + 2);
    if (fields.length > MAX_INDEX_POSITIONS - total + 1) throw new Error('cue index too large');
    for (const field of fields) {
      if (field.id === ID.CueTime) time = uint(cues.buf, field.start, field.end);
      else if (field.id === ID.CueTrackPositions) {
        if (++total > MAX_INDEX_POSITIONS) throw new Error('cue index too large');
        let track = 0;
        let duration: number | undefined;
        for (const inner of children(cues.buf, field.start, field.end, false, 16)) {
          if (inner.id === ID.CueTrack) track = uint(cues.buf, inner.start, inner.end);
          else if (inner.id === ID.CueDuration) duration = uint(cues.buf, inner.start, inner.end);
        }
        // Video, audio and tracks past MAX_INDEXED_TRACKS are counted, not kept.
        if (wanted.has(track)) positions.push({ track, duration });
      }
    }
    if (time === undefined || !Number.isFinite(time)) continue;
    for (const position of positions) {
      if (position.duration !== undefined && !Number.isFinite(position.duration)) position.duration = undefined;
      const list = byTrack.get(position.track) ?? [];
      if (list.length > MAX_TRACK_ENTRIES) continue;
      list.push({
        start: toMs(time),
        duration: position.duration === undefined ? undefined : toMs(position.duration),
      });
      byTrack.set(position.track, list);
    }
  }
  return byTrack;
}

function duration(info:Region,scale:number):number|undefined {
  for(const field of children(info.buf,info.start,info.end))if(field.id===0x4489){
    const value=float(info.buf,field.start,field.end);
    if(Number.isFinite(value)&&value>0&&value*scale/1e9<1e7)return value*scale/1e9;
  }
  return undefined;
}

/** Range-only hosts: request starts per host spaced this far apart server-wide (default 6/s), a few in flight. */
export const GROUPED_READ_PACE_MS=envInt('VIDEO_READ_PACE_MS',167,50,1000);
export const GROUPED_READ_IN_FLIGHT=envInt('VIDEO_READ_IN_FLIGHT',3,1,8);
/** Cluster headers are a 4-byte ID plus a 1–8 byte size; mkvmerge writes 8-byte sizes. */
const CLUSTER_HEADER_SIZES=[8,1,2,3,4,5,6,7];
/** Extract indexed text packets, skipping compressed video/audio instead of scanning the movie. */
export async function readIndexedTextSubtitles(url:string,reader:Pick<VideoReader,'read'>,options:{originalLanguage?:string;firstUsable?:boolean;cueRange?:[number,number];minCues?:number;minSpanMs?:number;deadlineAt?:number;onDiagnostic?:(event:EmbeddedTextDiagnostic)=>void}={}):Promise<Array<{language?:string;name?:string;cues:Cue[];totalCues?:number}>> {
 const head=await readRange(url,0,HEAD_BYTES-1,reader),top=children(head,0,head.length,true);if(top[0]?.id!==ID.EBML)return [];
 const segment=top.find(e=>e.id===ID.Segment);if(!segment)return [];const base=segment.start,seeks=new Map<number,number>();let info:Region|null=null,tracks:Region|null=null;
 for(const e of children(head,base,head.length)){if(e.end>head.length||e.id===ID.Cluster)break;if(e.id===ID.SeekHead)readSeekHead(head,e,seeks);else if(e.id===ID.Info)info={buf:head,start:e.start,end:e.end};else if(e.id===ID.Tracks)tracks={buf:head,start:e.start,end:e.end};}
 tracks??=await readElementAt(url,base,seeks.get(ID.Tracks),ID.Tracks,reader);info??=await readElementAt(url,base,seeks.get(ID.Info),ID.Info,reader);const indexed=await readElementAt(url,base,seeks.get(ID.Cues),ID.Cues,reader);if(!tracks||!indexed)return [];
 const scale=info?timestampScale(info):1_000_000,available=listSubtitleTracks(tracks).filter(t=>/^S_TEXT\/(UTF8|ASS|SSA|WEBVTT)$/.test(t.codec)&&!t.forced&&!/signs|songs|karaoke|forced|preview|sample/i.test(t.name||''));
 available.sort((a,b)=>embeddedTrackRank(a.language,options.originalLanguage,a.name)-embeddedTrackRank(b.language,options.originalLanguage,b.name));
 options.onDiagnostic?.({stage:'index',code:available.length?'tracks_available':'no_text_tracks',cues:available.length});
 const result:Array<{language?:string;name?:string;cues:Cue[];totalCues?:number}>=[];
 // Walk the index once for every track instead of once per candidate track.
 const indexedByTrack=new Map<number,Array<{time:number;duration?:number;cluster:number;relative:number}>>();
 const wanted=new Set(available.map(t=>t.number));
 let total=0;
 for(const point of children(indexed.buf,indexed.start,indexed.end,false,MAX_INDEX_POSITIONS+1)){
  if(point.id!==ID.CuePoint||point.end>indexed.end)continue;let time:number|undefined;const positions:any[]=[];
  const fields=children(indexed.buf,point.start,point.end,false,MAX_INDEX_POSITIONS-total+2);if(fields.length>MAX_INDEX_POSITIONS-total+1)throw new Error('cue index too large');
  for(const field of fields){if(field.id===ID.CueTime)time=uint(indexed.buf,field.start,field.end);else if(field.id===ID.CueTrackPositions){if(++total>MAX_INDEX_POSITIONS)throw new Error('cue index too large');const position:any={};for(const inner of children(indexed.buf,field.start,field.end)){const value=uint(indexed.buf,inner.start,inner.end);if(inner.id===ID.CueTrack)position.track=value;else if(inner.id===0xf1)position.cluster=value;else if(inner.id===0xf0)position.relative=value;else if(inner.id===ID.CueDuration)position.duration=Number.isFinite(value)?value:undefined;}positions.push(position);}}
  if(time!==undefined&&Number.isSafeInteger(time))for(const position of positions)if(wanted.has(position.track)&&Number.isSafeInteger(position.cluster)&&Number.isSafeInteger(position.relative)){const list=indexedByTrack.get(position.track)??[];list.push({...position,time});indexedByTrack.set(position.track,list);}
 }
 for(const track of available.slice(0,options.firstUsable?64:2)){
  if(options.firstUsable&&embeddedLanguage(track.language)==='ar')continue;
  const locations=[...indexedByTrack.get(track.number)??[]];
  locations.sort((a,b)=>a.time-b.time);
  if(locations.length<(options.minCues??1)||locations.length>5000||(locations.at(-1)!.time-locations[0]!.time)*scale/1e6<(options.minSpanMs??0))continue;
  // A slice of the track by cue order (time order), for reading the opening lines first.
  // The whole track's packets, kept when only a slice is read: its read plan must fit too (see grouped_read_too_slow).
  const allLocations=options.cueRange?locations.slice():undefined;
  const totalCues=locations.length;if(options.cueRange)locations.splice(0,totalCues,...locations.slice(options.cueRange[0],options.cueRange[1]));
  options.onDiagnostic?.({stage:'track',code:'selected',language:embeddedLanguage(track.language),codec:track.codec,cues:locations.length});
  // Aligned windows let cluster headers and nearby subtitle packets share reads.
  // VideoReader coalesces concurrent requests and bounds its chunk cache.
  const groupedBuffers:Array<{from:number;bytes:Buffer}>=[];
  let grouped=false;const pace=pacingKey(url);
  const pacedRead=async(from:number,to:number)=>{
    if(grouped)await pacedSlot(pace,GROUPED_READ_PACE_MS);
    return reader.read(from,to,url);
  };
  const textRead=async(from:number,to:number)=>{
    const cached=groupedBuffers.find(r=>r.from<=from&&r.from+r.bytes.length>to);
    if(cached)return cached.bytes.subarray(from-cached.from,to-cached.from+1);
    const start=Math.floor(from/4096)*4096,end=Math.ceil((to+1)/4096)*4096-1;
    const data=(await pacedRead(start,end)).bytes;
    if(data.length<to-start+1)throw Error('Incomplete embedded subtitle');
    return data.subarray(from-start,to-start+1);
  };
  const clusterHeads=new Map<number,Promise<number>>();
  const packets=new Map<number,Buffer>();
  const batchReader=reader as Pick<VideoReader,'read'>&Partial<Pick<VideoReader,'readMany'|'supportsMultipart'>>;
  if(batchReader.readMany&&batchReader.supportsMultipart===undefined&&'supportsMultipart' in reader){
    const positions=[...new Set(locations.map(location=>location.cluster))];
    if(positions.length>1)await batchReader.readMany([positions[0]!,positions.at(-1)!].map(position=>({from:base+position,to:base+position+11})),url);
  }
  if(batchReader.supportsMultipart===false){
    options.onDiagnostic?.({stage:'packet',code:'batched_ranges_unavailable'});
    // Each window covers the packet for every possible cluster header size, so
    // the header itself is inferred below instead of costing a separate request.
    const packetRanges=(list:typeof locations)=>list.map(location=>({from:base+location.cluster+location.relative,to:base+location.cluster+location.relative+523}));
    const requested=packetRanges(locations);
    const plan=planGroupedReads(requested);
    if(plan){
      // Reading only the opening lines (cueRange) is followed by the rest: refuse now when the whole track cannot be read
      // in time, before the opening lines go out to be translated (and billed) for a job that then fails.
      if(allLocations&&options.deadlineAt!==undefined){
        const whole=planGroupedReads(packetRanges(allLocations));
        if(whole&&Date.now()+pacedBacklogMs(pace)+whole.length*GROUPED_READ_PACE_MS>options.deadlineAt){
          options.onDiagnostic?.({stage:'packet',code:'grouped_read_too_slow',plannedRequests:whole.length});
          throw new TimingError('Paced embedded subtitle reads cannot finish before the deadline','sample_budget',false);
        }
      }
      options.onDiagnostic?.({stage:'packet',code:'grouped_read_plan',plannedRequests:plan.length,plannedBytes:plan.reduce((n,r)=>n+r.to-r.from+1,0)});
      // Fail now rather than after minutes of paced reads that cannot finish in time.
      // Other extractions on this host hold earlier slots; their backlog delays ours.
      if(options.deadlineAt!==undefined&&Date.now()+pacedBacklogMs(pace)+plan.length*GROUPED_READ_PACE_MS>options.deadlineAt){
        options.onDiagnostic?.({stage:'packet',code:'grouped_read_too_slow',plannedRequests:plan.length});
        throw new TimingError('Paced embedded subtitle reads cannot finish before the deadline','sample_budget',false);
      }
      grouped=true;
      // Starts follow the shared host schedule; a few requests overlap so the
      // host's response time does not lower the effective rate.
      let nextRange=0,stopped:unknown;
      const fetchWorker=async()=>{while(stopped===undefined&&nextRange<plan.length){const range=plan[nextRange++]!;try{const result=await pacedRead(range.from,range.to);groupedBuffers.push({from:range.from,bytes:result.bytes});}catch(error){stopped??=error;}}};
      await Promise.all(Array.from({length:Math.min(GROUPED_READ_IN_FLIGHT,plan.length)},fetchWorker));
      if(stopped!==undefined)throw stopped;
      const slice=(from:number,to:number)=>{const hit=groupedBuffers.find(r=>r.from<=from&&r.from+r.bytes.length>to);return hit?.bytes.subarray(from-hit.from,to-hit.from+1);};
      for(const location of locations){
        if(clusterHeads.has(location.cluster))continue;
        const window=slice(base+location.cluster+location.relative,base+location.cluster+location.relative+523);if(!window)continue;
        // Accept a header size only when it alone yields a block of this exact
        // track; anything ambiguous falls back to reading the cluster header.
        const sizes=CLUSTER_HEADER_SIZES.filter(size=>{
          try{
            const root=children(window,4+size,window.length,true)[0];if(!root||![0xa0,0xa3].includes(root.id)||root.end>4+size+64000)return false;
            const block=root.id===0xa0?children(window,root.start,Math.min(root.end,window.length),true).find(f=>f.id===0xa1):root;if(!block)return false;
            return readSize(window,block.start,Math.min(block.end,window.length))?.value===track.number;
          }catch{return false;}
        });
        if(sizes.length===1)clusterHeads.set(location.cluster,Promise.resolve(base+location.cluster+4+sizes[0]!));
      }
    }
  }
  if(batchReader.readMany&&batchReader.supportsMultipart!==false){
    // The index locates every packet. Fetch headers and text in batches instead
    // of opening thousands of separate HTTP requests against the video CDN.
    const positions=[...new Set(locations.map(location=>location.cluster))];
    for(let i=0;i<positions.length;i+=64){
      const group=positions.slice(i,i+64),parts=await batchReader.readMany(group.map(position=>({from:base+position,to:base+position+11})),url);
      group.forEach((position,index)=>{const h=parts[index]!.bytes,id=readId(h,0,h.length);if(id?.id!==ID.Cluster)throw Error('Invalid subtitle cluster');const size=readSize(h,id.len,h.length);if(!size)throw Error('Invalid subtitle cluster size');clusterHeads.set(position,Promise.resolve(base+position+id.len+size.len));});
    }
    const offsets=[...new Set(await Promise.all(locations.map(async location=>(await clusterHeads.get(location.cluster)!)+location.relative)))].sort((a,b)=>a-b);
    for(let i=0;i<offsets.length;i+=64){
      const group=offsets.slice(i,i+64),ranges:Array<{from:number;to:number}>=[];
      for(const offset of group){const last=ranges.at(-1);if(last&&offset<=last.to+256)last.to=Math.max(last.to,offset+511);else ranges.push({from:offset,to:offset+511});}
      const parts=await batchReader.readMany(ranges,url);
      for(const offset of group){const index=ranges.findIndex(range=>range.from<=offset&&range.to>=offset+511);packets.set(offset,parts[index]!.bytes.subarray(offset-ranges[index]!.from,offset-ranges[index]!.from+512));}
    }
  }
  const clusterStart=(position:number)=>{if(!clusterHeads.has(position))clusterHeads.set(position,(async()=>{const h=await textRead(base+position,base+position+11),id=readId(h,0,h.length);if(id?.id!==ID.Cluster)throw Error('Invalid subtitle cluster');const size=readSize(h,id.len,h.length);if(!size)throw Error('Invalid subtitle cluster size');return base+position+id.len+size.len;})());return clusterHeads.get(position)!;};
  let next=0;const cues:Cue[]=new Array(locations.length);let failed=false;let failure:unknown;
  const worker=async()=>{while(!failed){const i=next++,location=locations[i];if(!location)return;try{const offset=await clusterStart(location.cluster)+location.relative;let packet=packets.get(offset)??await textRead(offset,offset+511);let root=children(packet,0,packet.length,true)[0];if(!root||![0xa0,0xa3].includes(root.id)||root.end>64000)throw Error('Unsupported text packet');if(root.end>packet.length){packet=await textRead(offset,offset+root.end-1);root=children(packet,0,packet.length,true)[0]!;}const fields=root.id===0xa0?children(packet,root.start,root.end):[root],block=fields.find(f=>f.id===0xa1||f.id===0xa3);if(!block)throw Error('Missing subtitle text');const number=readSize(packet,block.start,block.end);if(!number||number.value!==track.number||(packet[block.start+number.len+2]!&6))throw Error('Unsupported subtitle lacing');let text=packet.subarray(block.start+number.len+3,block.end).toString('utf8');if(/ASS|SSA/.test(track.codec))text=text.split(',').slice(8).join(',');text=text.replace(/\{[^{}]*\}/g,'').replace(/\\[Nn]/g,'\n').replace(/\\h/g,' ').trim();const durationField=fields.find(f=>f.id===0x9b),length=durationField?uint(packet,durationField.start,durationField.end):location.duration;if(!length||!text||text.includes('\uFFFD'))throw Error('Incomplete embedded subtitle');cues[i]={start:location.time*scale/1e6,end:(location.time+length)*scale/1e6,text};}catch(error){failed=true;failure=error;throw error;}}};
  await Promise.allSettled(Array.from({length:grouped?1:4},worker));
  if(failed){
    const reason=timingFailure(failure);
    const packetErrors:Record<string,string>={'Unsupported text packet':'packet_format','Missing subtitle text':'missing_text','Unsupported subtitle lacing':'packet_lacing','Incomplete embedded subtitle':'incomplete_text','Invalid subtitle cluster':'cluster_format'};
    options.onDiagnostic?.({stage:'packet',code:reason.code==='unexpected'?packetErrors[(failure as Error)?.message]??'packet_format':reason.code,language:embeddedLanguage(track.language),codec:track.codec});
    if(['rate_limited','read_budget','timeout','network_error','range_interrupted'].includes(reason.code))throw failure;
  }else if(cues.length===locations.length)result.push({language:track.language,name:track.name,cues:cues.sort((a,b)=>a.start-b.start),totalCues});
  if(options.firstUsable&&result.length)break;
 }
 return result;
}

/** Most bytes one sampled window may read (a 45-second window of a 10 Mbit/s file is ~56 MB). */
const CLUSTER_WINDOW_MAX_BYTES = 96 * 1024 * 1024;
const CLUSTER_READ_BYTES = 4 * 1024 * 1024;
const CLUSTER_ID = Buffer.from([0x1f, 0x43, 0xb6, 0x75]);

export interface ClusterSampleOptions {windows:number;windowSeconds:number;deadlineAt?:number;minOnsets?:number}

/**
 * Subtitle line starts read straight from Matroska clusters at a few byte positions, for files whose index (Cues)
 * lists no subtitle packets. ffprobe cannot sample such a file: with a sparse index it reads linearly from the first
 * cluster to every window (Twin Peaks REWARD x264, 2026-12-11: 96 MB per window, nothing found). Here each window
 * jumps to its byte share of the file, finds the next cluster and reads the block timestamps of the subtitle tracks.
 * Tracks come back best first (text before pictures, English and Arabic first); null when this is not Matroska.
 */
export async function sampleClusterSubtitles(url:string,reader:Pick<VideoReader,'read'>,options:ClusterSampleOptions):Promise<number[][]|null>{
  const first=await reader.read(0,HEAD_BYTES-1,url),head=first.bytes,size=first.size;
  const top=children(head,0,head.length,true);
  if(top[0]?.id!==ID.EBML)return null;
  const segment=top.find(el=>el.id===ID.Segment);if(!segment)return null;
  const base=segment.start,seeks=new Map<number,number>();
  let info:Region|null=null,tracks:Region|null=null;
  for(const el of children(head,base,head.length)){
    if(el.end>head.length||el.id===ID.Cluster)break;
    if(el.id===ID.SeekHead)readSeekHead(head,el,seeks);
    else if(el.id===ID.Info)info={buf:head,start:el.start,end:el.end};
    else if(el.id===ID.Tracks)tracks={buf:head,start:el.start,end:el.end};
  }
  tracks??=await readElementAt(url,base,seeks.get(ID.Tracks),ID.Tracks,reader);
  info??=await readElementAt(url,base,seeks.get(ID.Info),ID.Info,reader);
  if(!tracks||!info)return null;
  const scale=timestampScale(info),seconds=duration(info,scale);
  const subs=listSubtitleTracks(tracks).filter(t=>!t.forced&&!/signs|songs|karaoke|forced/i.test(t.name||''));
  if(!seconds||seconds<120||!subs.length||!Number.isSafeInteger(size)||size<=base)return null;
  const wanted=new Map(subs.map(t=>[t.number,{track:t,times:[] as number[]}]));
  const windows=Math.max(2,Math.min(12,Math.round(options.windows))),perWindow=Math.min(CLUSTER_WINDOW_MAX_BYTES,Math.ceil(size/seconds*options.windowSeconds*1.1));
  for(let i=0;i<windows;i++){
    if(options.deadlineAt!==undefined&&Date.now()>=options.deadlineAt)break;
    const from=base+Math.floor((size-base)*(.08+.8/(windows-1)*i)),to=Math.min(size-1,from+perWindow-1);
    const parts:Buffer[]=[];
    for(let at=from;at<=to;at+=CLUSTER_READ_BYTES){
      if(options.deadlineAt!==undefined&&Date.now()>=options.deadlineAt)break;
      parts.push(Buffer.from((await reader.read(at,Math.min(to,at+CLUSTER_READ_BYTES-1),url)).bytes));
    }
    readClusters(Buffer.concat(parts),scale,wanted);
  }
  const image=(codec:string)=>/PGS|VOBSUB|DVB/i.test(codec);
  const language=(s:string|undefined)=>{const rank=['en','ar'].indexOf(embeddedLanguage(s));return rank<0?9:rank;};
  return [...wanted.values()]
    .map(w=>({track:w.track,times:[...new Set(w.times.map(t=>Math.round(t*1000)/1000))].sort((a,b)=>a-b)}))
    .filter(w=>w.times.length>=(options.minOnsets??30)&&w.times.at(-1)!-w.times[0]!>seconds*.6)
    .sort((a,b)=>Number(image(a.track.codec))-Number(image(b.track.codec))||language(a.track.language)-language(b.track.language)||a.track.order-b.track.order)
    .map(w=>w.times);
}

/** Block start times of the wanted tracks in every whole or cut-off cluster of `buf`, from the first real cluster on. */
function readClusters(buf:Buffer,scale:number,wanted:Map<number,{track:{codec:string};times:number[]}>):void{
  let p=buf.indexOf(CLUSTER_ID);
  while(p>=0&&p<buf.length){
    const size=readSize(buf,p+4,buf.length);
    const start=size?p+4+size.len:0;
    const fields=size&&!size.unknown&&size.value<=64*1024*1024?children(buf,start,Math.min(start+size.value,buf.length),true):[];
    const stamp=fields[0]?.id===0xe7&&fields[0].end<=buf.length?uint(buf,fields[0].start,fields[0].end):NaN;
    // Video bytes can look like a cluster id: a real cluster opens with its timestamp, and the next one follows it.
    const end=size?start+size.value:0,next=end+4<=buf.length?buf.subarray(end,end+4).equals(CLUSTER_ID):true;
    if(!Number.isFinite(stamp)||!next){p=buf.indexOf(CLUSTER_ID,p+1);continue;}
    for(const field of fields){
      if(field.end>buf.length)break;
      const block=field.id===0xa3?field:field.id===0xa0?children(buf,field.start,field.end).find(f=>f.id===0xa1):undefined;
      if(!block)continue;
      const track=readSize(buf,block.start,block.end);
      if(!track||block.start+track.len+3>block.end)continue;
      const entry=wanted.get(track.value);if(!entry)continue;
      const payload=block.end-(block.start+track.len+3);
      // Empty text packets and tiny picture packets clear the screen; they are not lines.
      if(payload<=(/PGS|VOBSUB|DVB/i.test(entry.track.codec)?64:2))continue;
      entry.times.push((stamp+buf.readInt16BE(block.start+track.len))*scale/1e9);
    }
    if(end>=buf.length)break;
    p=end;
  }
}
