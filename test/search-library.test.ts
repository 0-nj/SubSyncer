import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SearchLibrary } from '../src/search-library.js';

const row = (id: string) => ({ id, language: 'ar', release: 'Film.2010.1080p', url: 'https://example.test/' + id + '.srt' });
const dir = () => mkdtempSync(join(tmpdir(), 'search-library-'));
const settle = () => new Promise(done => setTimeout(done, 10));

describe('stored lists of keyless sources', () => {
  it('searches once, then answers from the stored list, also after a restart', async () => {
    const d = dir(), load = vi.fn(async () => [row('a'), row('b')]);
    expect(await new SearchLibrary(d).list('yify', ['movie', 'tt1', 'ar'], load)).toHaveLength(2);
    expect(await new SearchLibrary(d).list('yify', ['movie', 'tt1', 'ar'], load)).toEqual([row('a'), row('b')]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('keeps sources, titles and languages apart', async () => {
    const lib = new SearchLibrary(dir()), load = vi.fn(async () => [row('a')]);
    await lib.list('yify', ['movie', 'tt1', 'ar'], load);
    await lib.list('yify', ['movie', 'tt1', 'en'], load);
    await lib.list('yify', ['movie', 'tt2', 'ar'], load);
    await lib.list('gestdown', ['movie', 'tt1', 'ar'], load);
    expect(load).toHaveBeenCalledTimes(4);
  });

  it('answers a stale list at once and replaces it in the background', async () => {
    let now = 0;
    const lib = new SearchLibrary(dir(), () => now);
    await lib.list('yify', ['tt1'], async () => [row('old')]);
    now = 7 * 3600_000;
    const slow = vi.fn(async () => [row('new')]);
    expect(await lib.list('yify', ['tt1'], slow)).toEqual([row('old')]);
    await settle();
    expect(slow).toHaveBeenCalledTimes(1);
    expect(await lib.list('yify', ['tt1'], slow)).toEqual([row('new')]);
    expect(slow).toHaveBeenCalledTimes(1);
  });

  it('keeps the stored list when the background search fails', async () => {
    let now = 0;
    const lib = new SearchLibrary(dir(), () => now);
    await lib.list('yify', ['tt1'], async () => [row('kept')]);
    now = 7 * 3600_000;
    expect(await lib.list('yify', ['tt1'], async () => { throw new Error('site down'); })).toEqual([row('kept')]);
    await settle();
    expect(await lib.list('yify', ['tt1'], async () => [row('x')])).toEqual([row('kept')]);
  });

  it('never answers an old empty list, nor one past 14 days', async () => {
    let now = 0;
    const lib = new SearchLibrary(dir(), () => now);
    await lib.list('yify', ['empty'], async () => []);
    expect(await lib.list('yify', ['empty'], async () => [row('late')])).toEqual([]);
    now = 3600_000 + 1;
    expect(await lib.list('yify', ['empty'], async () => [row('late')])).toEqual([row('late')]);
    await lib.list('yify', ['old'], async () => [row('a')]);
    now += 15 * 86400_000;
    expect(await lib.list('yify', ['old'], async () => [row('b')])).toEqual([row('b')]);
  });

  it('shares one search between simultaneous misses, and does nothing without a directory', async () => {
    const lib = new SearchLibrary(dir()), load = vi.fn(async () => { await settle(); return [row('a')]; });
    await Promise.all([lib.list('yify', ['tt1'], load), lib.list('yify', ['tt1'], load)]);
    expect(load).toHaveBeenCalledTimes(1);
    const off = new SearchLibrary(undefined), again = vi.fn(async () => [row('a')]);
    await off.list('yify', ['tt1'], again); await off.list('yify', ['tt1'], again);
    expect(again).toHaveBeenCalledTimes(2);
    expect(off.enabled).toBe(false);
  });

  it('ignores a damaged stored list', async () => {
    const d = dir();
    await new SearchLibrary(d).list('yify', ['tt1'], async () => [row('a')]);
    const db = new DatabaseSync(join(d, 'search-library.sqlite'));
    db.exec("UPDATE lists SET rows='[{\"id\":1}'"); db.close();
    const load = vi.fn(async () => [row('b')]);
    expect(await new SearchLibrary(d).list('yify', ['tt1'], load)).toEqual([row('b')]);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
