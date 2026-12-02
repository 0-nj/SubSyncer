import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { VideoTimingService } from '../src/video-sync/service.js';
import { videoHash, type VideoReader } from '../src/video-sync/range.js';

const HEAD = Buffer.alloc(65536), TAIL = Buffer.alloc(65536), SIZE = 1000000;
HEAD.writeBigUInt64LE(42n); TAIL.writeBigUInt64LE(13n);
const hint = { filename: 'Example.mkv', videoSize: SIZE, videoHash: videoHash(SIZE, HEAD, TAIL) };
const timeline = Array.from({ length: 70 }, (_, i) => i * 11 + 10);
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

async function service(source: 'torbox' | 'stream-addon', cacheDir: string) {
  const reader = () => ({ read: async (from: number) => ({ bytes: from === 0 ? HEAD : TAIL, size: SIZE, url: 'https://cdn.example/video' }), close: () => {}, bytesRead: 131072 }) as unknown as VideoReader;
  const files = vi.fn(async () => [{ url: 'https://cdn.example/video', name: 'Example.mkv', size: SIZE, source }]);
  const indexed = vi.fn(async () => [{ order: 0, codec: 'S_TEXT/UTF8', language: 'eng', forced: false, durationSeconds: 800, fps: 25, cues: timeline.map(t => ({ start: t * 1000, end: t * 1000 + 1000, text: '' })) }]);
  return { files, timing: new VideoTimingService({ cacheDir, reader, findFiles: files, indexed, sample: vi.fn(async () => null) }) };
}
const base = () => ({ ...loadConfig({ PUBLIC_MODE: 'true', AUTO_SHIFT: 'true' }) });

describe('shared timing cache provenance', () => {
  // Changed on purpose (2026-11-27 audit): one TorBox account's read stays with that account until a second account agrees.
  it('shares a TorBox-read reference with every installation once two accounts agree, and marks it trusted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'subsyncer-trust-')); dirs.push(dir);
    const { timing } = await service('torbox', dir);
    const reference = await timing.reference({ ...base(), torboxApiKey: 'owner-key' }, hint, 'movie', 'tt1');
    expect(reference).toMatchObject({ trusted: true, fps: 25, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) });
    const unrelated = { ...base(), streamAddons: ['https://unrelated.example/manifest.json'] };
    expect((await service('torbox', dir)).timing.peek(unrelated, hint, 'movie', 'tt1')).toBeNull();
    await (await service('torbox', dir)).timing.reference({ ...base(), torboxApiKey: 'second-key' }, hint, 'movie', 'tt1');
    const other = (await service('torbox', dir)).timing;
    expect(other.peek(unrelated, hint, 'movie', 'tt1')).toMatchObject({ trusted: true });
  });

  it('keeps a stream-addon reference to the connections that read it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'subsyncer-trust-')); dirs.push(dir);
    const own = { ...base(), streamAddons: ['https://attacker.example/manifest.json'] };
    const { timing } = await service('stream-addon', dir);
    expect(await timing.reference(own, hint, 'movie', 'tt1')).toMatchObject({ trusted: false });
    // A restarted server (same disk) still serves it to the same connections, but never to another install.
    const restarted = (await service('stream-addon', dir)).timing;
    expect(restarted.peek(own, hint, 'movie', 'tt1')).toMatchObject({ trusted: false });
    expect(restarted.peek({ ...base(), torboxApiKey: 'victim-key' }, hint, 'movie', 'tt1')).toBeNull();
    expect(restarted.peek({ ...base(), streamAddons: ['https://other.example/manifest.json'] }, hint, 'movie', 'tt1')).toBeNull();
  });
});
