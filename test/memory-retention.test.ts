import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SearchLibrary } from '../src/search-library.js';
import { dropExpiredLists, torboxInventory } from '../src/video-sync/sources.js';

const row = { id: 'a', language: 'ar', release: 'Film.2010.1080p', url: 'https://example.test/a.srt' };

describe('memory is not held longer than needed', () => {
  it('hands out copies of searched rows, with and without a stored library', async () => {
    for (const library of [new SearchLibrary(), new SearchLibrary(mkdtempSync(join(tmpdir(), 'retention-')))]) {
      const found = [{ ...row }];
      const rows = await library.list('yify', ['tt1'], async () => found);
      expect(rows).toEqual(found);
      expect(rows[0]).not.toBe(found[0]);
    }
  });

  it('drops a TorBox account list once it has expired', async () => {
    const fetcher = (async () => new Response(JSON.stringify({ success: true, data: [] }))) as typeof fetch;
    await torboxInventory('retention-test-key', fetcher);
    expect(dropExpiredLists(Date.now())).toBe(1);
    expect(dropExpiredLists(Date.now() + 10 * 60000)).toBe(0);
  });
});
