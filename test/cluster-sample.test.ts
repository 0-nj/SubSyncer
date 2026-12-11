import { describe, expect, it } from 'vitest';
import { sampleClusterSubtitles } from '../src/video-sync/mkvcues.js';

// Minimal EBML writer: id bytes + 8-byte size + data.
const el = (id: number[], data: Buffer) => { const s = Buffer.alloc(8); s.writeBigUInt64BE(BigInt(data.length) | (1n << 56n)); return Buffer.concat([Buffer.from(id), s, data]); };
const u = (n: number, bytes = 4) => { const b = Buffer.alloc(bytes); b.writeUIntBE(n, 0, bytes); return b; };
const f64 = (n: number) => { const b = Buffer.alloc(8); b.writeDoubleBE(n); return b; };
const block = (track: number, rel: number, payload: Buffer) => { const h = Buffer.alloc(4); h[0] = 0x80 | track; h.writeInt16BE(rel, 1); h[3] = 0; return el([0xa3], Buffer.concat([h, payload])); };

/** One hour, 1 s clusters: video track 1 with 20 kB frames, English SRT track 2 with a line every 7 s. No Cues. */
function file(): Buffer {
  const info = el([0x15, 0x49, 0xa9, 0x66], Buffer.concat([el([0x2a, 0xd7, 0xb1], u(1_000_000)), el([0x44, 0x89], f64(3_600_000))]));
  const tracks = el([0x16, 0x54, 0xae, 0x6b], Buffer.concat([
    el([0xae], Buffer.concat([el([0xd7], u(1, 1)), el([0x83], u(1, 1)), el([0x86], Buffer.from('V_MPEG4/ISO/AVC'))])),
    el([0xae], Buffer.concat([el([0xd7], u(2, 1)), el([0x83], u(17, 1)), el([0x86], Buffer.from('S_TEXT/UTF8')), el([0x22, 0xb5, 0x9c], Buffer.from('eng'))])),
  ]));
  const clusters: Buffer[] = [];
  for (let s = 0; s < 3600; s++) {
    const parts = [el([0xe7], u(s * 1000)), block(1, 0, Buffer.alloc(20_000, 0x1f))];
    if (s % 7 === 3) parts.push(block(2, 250, Buffer.from('a line of dialogue')), block(2, 900, Buffer.alloc(0)));
    clusters.push(el([0x1f, 0x43, 0xb6, 0x75], Buffer.concat(parts)));
  }
  const segment = el([0x18, 0x53, 0x80, 0x67], Buffer.concat([info, tracks, ...clusters]));
  return Buffer.concat([el([0x1a, 0x45, 0xdf, 0xa3], Buffer.from([0x42, 0x82, 0x88, ...Buffer.from('matroska')])), segment]);
}

describe('sampleClusterSubtitles', () => {
  it('reads line starts from clusters at byte positions, without a subtitle index', async () => {
    const bytes = file();
    let read = 0;
    const reader = { read: async (from: number, to: number) => { read += to - from + 1; return { bytes: bytes.subarray(from, to + 1), size: bytes.length, url: 'x' }; } };
    const tracks = await sampleClusterSubtitles('x', reader, { windows: 8, windowSeconds: 45 });
    expect(tracks).toHaveLength(1);
    const times = tracks![0]!;
    expect(times.length).toBeGreaterThanOrEqual(40);
    // Every start is a real line (s % 7 === 3, +0.25 s); the empty clear packets are left out.
    expect(times.every(t => Math.abs(((t - 0.25) % 7) - 3) < 1e-6)).toBe(true);
    expect(times.at(-1)! - times[0]!).toBeGreaterThan(3600 * .6);
    expect(read).toBeLessThan(bytes.length / 5);
  });

  it('is null for a file that is not Matroska', async () => {
    const bytes = Buffer.alloc(400_000, 7);
    const reader = { read: async (from: number, to: number) => ({ bytes: bytes.subarray(from, to + 1), size: bytes.length, url: 'x' }) };
    expect(await sampleClusterSubtitles('x', reader, { windows: 8, windowSeconds: 45 })).toBeNull();
  });
});
