// Adapted from rples/StremioSubtitlesSync (MIT); see src/video-sync/LICENSE.mit.
import {it as test,beforeAll as before,afterAll as after} from "vitest";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { pairShowClear, readIndexedSubtitles } from "../src/video-sync/mkvcues.js";

/**
 * A small Matroska file written by hand: the seek table, track list and index
 * are real EBML, the media is a block of padding. Writing it by hand is what
 * makes the cases a remux has and an ffmpeg-built fixture does not possible to
 * test: an index past the first read, and a PGS track with no durations.
 */

function idBytes(id: number): Buffer {
  const bytes: number[] = [];
  for (let v = id; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
  return Buffer.from(bytes);
}

/** Every size is written as an 8-byte vint, so element lengths never depend on their content. */
function el(id: number, ...parts: Buffer[]): Buffer {
  const payload = Buffer.concat(parts);
  const size = Buffer.alloc(8);
  size[0] = 0x01;
  size.writeUIntBE(payload.length, 2, 6);
  return Buffer.concat([idBytes(id), size, payload]);
}

function uint(id: number, value: number): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(value));
  return el(id, b);
}

function text(id: number, value: string): Buffer {
  return el(id, Buffer.from(value, "utf8"));
}

const LINES = 60;

function buildMkv(indexPadding = 0): Buffer {
  const info = el(0x1549a966, uint(0x2ad7b1, 1_000_000));
  const tracks = el(
    0x1654ae6b,
    el(0xae, uint(0xd7, 1), uint(0x83, 1), text(0x86, "V_MPEG4/ISO/AVC")),
    el(0xae, uint(0xd7, 2), uint(0x83, 17), text(0x86, "S_TEXT/UTF8")),
    el(0xae, uint(0xd7, 3), uint(0x83, 17), text(0x86, "S_HDMV/PGS")),
  );
  // Stands in for the media, and pushes the index past the first 256 KB read.
  const media = el(0xec, Buffer.alloc(300 * 1024));

  const points: Buffer[] = [];
  for (let i = 0; i < LINES; i++) {
    const t = 10_000 + i * 5_000;
    points.push(el(0xbb, uint(0xb3, t), el(0xb7, uint(0xf7, 1), uint(0xf1, 0))));
    // A text line with its duration in the index.
    points.push(el(0xbb, uint(0xb3, t + 100), el(0xb7, uint(0xf7, 2), uint(0xf1, 0), uint(0xb2, 1_500))));
    // A PGS line: one event to show it, one to clear it.
    points.push(el(0xbb, uint(0xb3, t + 200), el(0xb7, uint(0xf7, 3), uint(0xf1, 0))));
    points.push(el(0xbb, uint(0xb3, t + 2_700), el(0xb7, uint(0xf7, 3), uint(0xf1, 0))));
  }
  const cues = el(0x1c53bb6b, ...(indexPadding ? [el(0xec, Buffer.alloc(indexPadding))] : []), ...points);

  const seekHead = (positions: number[]): Buffer =>
    el(
      0x114d9b74,
      ...[0x1549a966, 0x1654ae6b, 0x1c53bb6b].map((target, i) =>
        el(0x4dbb, el(0x53ab, idBytes(target)), uint(0x53ac, positions[i]!)),
      ),
    );
  // Positions count from the start of the segment's data, where the seek table sits.
  const infoAt = seekHead([0, 0, 0]).length;
  const tracksAt = infoAt + info.length;
  const cuesAt = tracksAt + tracks.length + media.length;

  const segment = el(0x18538067, seekHead([infoAt, tracksAt, cuesAt]), info, tracks, media, cues);
  return Buffer.concat([el(0x1a45dfa3, text(0x4282, "matroska")), segment]);
}

const MKV = buildMkv();
const reader={read:async(from:number,to:number,url:string)=>{
 const r=await fetch(url,{headers:{Range:`bytes=${from}-${to}`}});
 if(r.status!==206) {await r.body?.cancel();throw Error('range request not 206');}
 return {bytes:Buffer.from(await r.arrayBuffer()),size:MKV.length,url};
}};
let server: http.Server;
let base = "";
let fullReads = 0;

before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === "/plain.mkv") {
      // A host that ignores ranges and starts sending everything.
      fullReads++;
      res.writeHead(200, { "Content-Length": MKV.length, "Content-Type": "video/x-matroska" });
      res.end(MKV);
      return;
    }
    const body = req.url === "/film.mp4" ? Buffer.alloc(MKV.length) : MKV;
    const m = /bytes=(\d+)-(\d+)/.exec(req.headers.range ?? "");
    const start = m ? Number(m[1]) : 0;
    const end = m ? Math.min(Number(m[2]), body.length - 1) : body.length - 1;
    res.writeHead(206, {
      "Content-Length": end - start + 1,
      "Content-Range": `bytes ${start}-${end}/${body.length}`,
      "Content-Type": "video/x-matroska",
    });
    res.end(body.subarray(start, end + 1));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("the index gives every line of every subtitle track", async () => {
  const tracks = await readIndexedSubtitles(`${base}/film.mkv`,reader);
  assert.ok(tracks, "no index was read");
  assert.equal(tracks.length, 2);

  const [textTrack, pgsTrack] = tracks;
  assert.equal(textTrack!.order, 0);
  assert.equal(textTrack!.codec, "S_TEXT/UTF8");
  assert.equal(textTrack!.cues.length, LINES);
  assert.equal(textTrack!.durationsKnown, true);
  assert.deepEqual(textTrack!.cues[0], { start: 10_100, end: 11_600, text: "" });

  assert.equal(pgsTrack!.order, 1);
  assert.equal(pgsTrack!.codec, "S_HDMV/PGS");
  // Two events per line, paired back into one line each.
  assert.equal(pgsTrack!.cues.length, LINES);
  assert.equal(pgsTrack!.durationsKnown, false);
  assert.deepEqual(pgsTrack!.cues[0], { start: 10_200, end: 12_700, text: "" });
});

test("a host that ignores the range is never read in full", async () => {
  await assert.rejects(readIndexedSubtitles(`${base}/plain.mkv`,reader), /not 206/);
  assert.equal(fullReads, 1);
});

test("a file that is not Matroska has no index", async () => {
  assert.equal(await readIndexedSubtitles(`${base}/film.mp4`,reader), null);
});

test("PGS show and clear events pair into lines", () => {
  assert.deepEqual(pairShowClear([1_000, 3_000, 3_100, 5_000]), [
    { start: 1_000, end: 3_000, text: "" },
    { start: 3_100, end: 5_000, text: "" },
  ]);
});

test("a long gap starts the pairing again instead of flipping every later line", () => {
  // The clear event after 20s is missing. Pairing 20s with 40s would make that
  // "line" twenty seconds long and turn every later line into a gap.
  assert.deepEqual(pairShowClear([1_000, 3_000, 20_000, 40_000, 42_000]), [
    { start: 1_000, end: 3_000, text: "" },
    { start: 20_000, end: 22_000, text: "" },
    { start: 40_000, end: 42_000, text: "" },
  ]);
});


test("multilingual remux indexes larger than 4 MB use bounded ranges", async () => {
  const body = buildMkv(6 * 1024 * 1024);
  const ranges: number[] = [];
  const tracks = await readIndexedSubtitles("fixture", {read: async (from, to) => {
    ranges.push(to - from + 1);
    assert.ok(to - from + 1 <= 4 * 1024 * 1024);
    return {bytes: body.subarray(from, to + 1), size: body.length, url: "fixture"};
  }});
  assert.equal(tracks?.[0]?.cues.length, LINES);
  assert.equal(tracks?.[1]?.cues.length, LINES);
  assert.equal(ranges.length, 4);
});

test("oversized indexes are rejected before fetching their payload", async () => {
  const body = buildMkv(17 * 1024 * 1024);
  let reads = 0;
  const tracks = await readIndexedSubtitles("fixture", {read: async (from, to) => {
    reads++;
    assert.ok(reads <= 2);
    return {bytes: body.subarray(from, to + 1), size: body.length, url: "fixture"};
  }});
  assert.equal(tracks, null);
  assert.equal(reads, 2);
});

test("a truncated index is not accepted as a complete timing reference", async () => {
  const body = buildMkv(6 * 1024 * 1024);
  const tracks = await readIndexedSubtitles("fixture", {read: async (from, to) => ({
    bytes: body.subarray(from, to - from > 1024 * 1024 ? to : to + 1), size: body.length, url: "fixture",
  })});
  assert.equal(tracks, null);
});

// 2026-12-01 audit: one CuePoint holding hundreds of thousands of empty CueTrackPositions (2 bytes each) made
// collectEntries allocate ~70x the index (a 16 MB one aborts the process: heap out of memory). Refused past
// 1,000,000 (real files spend ~24 bytes a position, so the 16 MB index cap keeps them near 700,000 at most).
test('an index of more positions than any real file has is refused', async () => {
  const info = el(0x1549a966, uint(0x2ad7b1, 1_000_000));
  const tracks = el(0x1654ae6b, el(0xae, uint(0xd7, 2), uint(0x83, 17), text(0x86, "S_TEXT/UTF8")));
  const empties = Buffer.alloc(2 * 1_100_000);
  for (let i = 0; i < empties.length; i += 2) { empties[i] = 0xb7; empties[i + 1] = 0x80; }
  const cues = el(0x1c53bb6b, el(0xbb, uint(0xb3, 0), empties));
  const seekHead = (positions: number[]): Buffer => el(0x114d9b74, ...[0x1549a966, 0x1654ae6b, 0x1c53bb6b].map((target, i) => el(0x4dbb, el(0x53ab, idBytes(target)), uint(0x53ac, positions[i]!))));
  const infoAt = seekHead([0, 0, 0]).length, tracksAt = infoAt + info.length, cuesAt = tracksAt + tracks.length;
  const file = Buffer.concat([el(0x1a45dfa3, text(0x4282, "matroska")), el(0x18538067, seekHead([infoAt, tracksAt, cuesAt]), info, tracks, cues)]);
  const local = { read: async (from: number, to: number, url: string) => ({ url, bytes: file.subarray(from, Math.min(to + 1, file.length)), size: file.length }) };
  await assert.rejects(readIndexedSubtitles('https://x.invalid/v.mkv', local as any), /cue index too large/);
});

// 2026-12-11: Interstellar's 102 GB IMAX remux indexes video plus 75 PGS tracks (304,612 positions) and was refused as
// "cue index too large", so the film got no timing at all. A remux like it is read; only the best tracks are kept.
test('a remux index with many picture tracks and over 200,000 positions is read', async () => {
  const info = el(0x1549a966, uint(0x2ad7b1, 1_000_000));
  const TRACKS = 60, PER_TRACK = 3_400;
  const entries = [el(0xae, uint(0xd7, 1), uint(0x83, 1), text(0x86, "V_MPEGH/ISO/HEVC"))];
  // Track 2 is English; the rest are other languages, all pictures (PGS).
  for (let n = 2; n < 2 + TRACKS; n++) entries.push(el(0xae, uint(0xd7, n), uint(0x83, 17), text(0x86, "S_HDMV/PGS"), text(0x22b59c, n === 2 ? "eng" : "fin")));
  const tracks = el(0x1654ae6b, ...entries);
  // Compact positions (1-byte sizes, as mkvmerge writes them) keep the fixture near a real index's 24 bytes a position.
  const small = (id: number, ...parts: Buffer[]) => { const payload = Buffer.concat(parts); return Buffer.concat([idBytes(id), Buffer.from([0x80 | payload.length]), payload]); };
  const num = (id: number, value: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(value); return small(id, b); };
  const points: Buffer[] = [];
  for (let i = 0; i < PER_TRACK; i++) {
    const t = 60_000 + i * 2_000;
    points.push(small(0xbb, num(0xb3, t), small(0xb7, num(0xf7, 1), num(0xf1, 0))));
    const shows: Buffer[] = [];
    for (let n = 2; n < 2 + TRACKS; n++) shows.push(small(0xb7, num(0xf7, n), num(0xf1, 0)));
    // One CuePoint per moment lists every picture track, as a remux's index does.
    const payload = Buffer.concat([num(0xb3, t + (i % 2 ? 900 : 0)), ...shows]);
    points.push(Buffer.concat([idBytes(0xbb), (() => { const size = Buffer.alloc(4); size.writeUInt32BE(0x10000000 | payload.length); return size; })(), payload]));
  }
  const cues = el(0x1c53bb6b, ...points);
  const seekHead = (positions: number[]): Buffer => el(0x114d9b74, ...[0x1549a966, 0x1654ae6b, 0x1c53bb6b].map((target, i) => el(0x4dbb, el(0x53ab, idBytes(target)), uint(0x53ac, positions[i]!))));
  const infoAt = seekHead([0, 0, 0]).length, tracksAt = infoAt + info.length, cuesAt = tracksAt + tracks.length;
  const file = Buffer.concat([el(0x1a45dfa3, text(0x4282, "matroska")), el(0x18538067, seekHead([infoAt, tracksAt, cuesAt]), info, tracks, cues)]);
  assert.ok(cues.length < 16 * 1024 * 1024);
  const local = { read: async (from: number, to: number, url: string) => ({ url, bytes: file.subarray(from, Math.min(to + 1, file.length)), size: file.length }) };
  const result = (await readIndexedSubtitles('https://x.invalid/v.mkv', local as any))!;
  assert.equal(result.length, TRACKS);
  const english = result.find((t) => t.language === 'eng')!;
  assert.equal(english.cues.length, PER_TRACK / 2);
  // Kept: the English track and the best others, never every one of the 60.
  const kept = result.filter((t) => t.cues.length > 0).length;
  assert.ok(kept >= 1 && kept <= 24, `kept ${kept}`);
});
