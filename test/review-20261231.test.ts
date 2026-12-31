// Fixes from the production review of 2026-12-31.
import { expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { dropNotation } from '../src/ai/provider.js';
import { extractSubtitle } from '../src/archive.js';
import { ProviderHub } from '../src/providers.js';
import { TimingCache } from '../src/video-sync/cache.js';
import { storageIndex } from '../src/storage-index.js';

it('takes the gender code out of translated text', () => {
  expect(dropNotation('Get lost!', 'g:m>f\nاغرب عن وجهي')).toBe('اغرب عن وجهي');
  expect(dropNotation('- What?', '- g:m>m\nماذا؟')).toBe('ماذا؟');
  expect(dropNotation('Be sure.', 'g:m>m أريدك أن تكون متأكدا')).toBe('أريدك أن تكون متأكدا');
  expect(dropNotation('Wait.', 'g:m>p,f\nانتظروا')).toBe('انتظروا');
  expect(dropNotation('Oh.', 'g:f')).toBe('');
});
it('turns a line break written as text into a line break', () => {
  expect(dropNotation('One two', 'واحد\\nاثنان')).toBe('واحد\nاثنان');
  expect(dropNotation('C:\\new', 'C:\\new')).toBe('C:\\new');
});
it('leaves ordinary text alone', () => {
  for (const t of ['Doug: hello', 'g: force', 'هل تعرف G: ؟', '- نعم\n- لا']) expect(dropNotation('x', t)).toBe(t);
});
it('names what an archive without a subtitle held', async () => {
  await expect(extractSubtitle(zipSync({ 'a/readme.txt': strToU8('x') }))).rejects.toThrow('no subtitle file (readme.txt)');
});
it('does not wait for the disk on every save', () => {
  expect(storageIndex(mkdtempSync(join(tmpdir(), 'idx-')), 'x').prepare('PRAGMA synchronous').get()).toEqual({ synchronous: 1 });
});

it('keeps SubDL and SubSource answers compressed, and drops them once they are old', async () => {
  const hub = new ProviderHub((async () => new Response('{}')) as typeof fetch) as any;
  let calls = 0; const load = async () => { calls++; return { subtitles: [{ name: 'عربي', n: calls }] }; };
  const first = await hub.sharedAnswer('a', 1000, load);
  expect(hub.shared.get('a').value).toBeUndefined();
  expect(await hub.sharedAnswer('a', 1000, load)).toEqual(first);
  expect(calls).toBe(1);
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_000);
  await hub.sharedAnswer('b', 1000, load); now.mockRestore();
  expect([...hub.shared.keys()]).toEqual(['b']);
  await expect(hub.sharedAnswer('c', 1000, async () => { throw Error('down'); })).rejects.toThrow('down');
  expect(hub.shared.has('c')).toBe(false);
});
it('keeps less of a disk-backed timing cache in memory, and still answers all of it', () => {
  const cache = new TimingCache<string>(mkdtempSync(join(tmpdir(), 'tc-'))) as any, keys = Array.from({ length: 10 }, (_, i) => String(i).padStart(64, '0'));
  for (const k of keys) cache.set(k, k + 'x'.repeat(2_000_000));
  expect(cache.memoryBytes).toBeLessThanOrEqual(12_000_000);
  expect(cache.get(keys[0]!)).toHaveLength(2_000_064);
});
