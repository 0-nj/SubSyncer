import { describe, expect, it } from 'vitest';
import { mapPaced } from '../src/breathe.js';
import { matchTitle, mentionsTitle } from '../src/stream-match.js';
import { guessTorBoxFile } from '../src/video-sync/guess.js';

const hold = (ms: number) => { const end = performance.now() + ms; while (performance.now() < end); };

describe('long lists take turns with requests (2026-12-31)', () => {
  it('hands the thread back on the way and keeps the order', async () => {
    let turns = 0, done = false;
    const count = () => { turns++; if (!done) setImmediate(count); };
    setImmediate(count);
    const out = await mapPaced('test', [1, 2, 3, 4, 5, 6], async n => { hold(15); return n * 2; });
    done = true;
    expect(out).toEqual([2, 4, 6, 8, 10, 12]);
    expect(turns).toBeGreaterThanOrEqual(2);
  });

  it('passes over only names that cannot match', () => {
    const names = [{ title: 'The Office (US)' }, { title: 'Amélie' }], look = mentionsTitle(names);
    for (const [title, file] of [['The Office', 'The.Office.US.S01E01.720p.mkv'], ['Amelie', 'Amelie.2001.1080p.mkv']] as const) {
      expect(matchTitle(title, names, file).matched).toBe(true);
      expect(look(file)).toBe(true);
    }
    expect(look('Severance.S01E01.1080p.mkv')).toBe(false);
  });

  it('finds the episode in a large account, also when only the torrent names the show', async () => {
    const other = Array.from({ length: 3000 }, (_, i) => ({ id: i + 10, short_name: `Other.Show.${i}.S01E03.1080p.mkv`, size: 2e9 + i }));
    const data = [{ id: 1, name: 'Other', files: other }, { id: 2, name: 'Quiet.Harbor.S01.1080p.WEB-DL', files: [{ id: 1, short_name: 'S01E03.mkv', size: 3e9 }] }];
    const fetcher = (async (u: string) => {
      const url = new URL(String(u));
      if (url.pathname.includes('requestdl')) return Response.json({ success: true, data: 'https://cdn.example.com/f.mkv' });
      return Response.json({ success: true, data: url.pathname.includes('/torrents/') && url.searchParams.get('offset') === '0' ? data : [] });
    }) as unknown as typeof fetch;
    const found = await guessTorBoxFile({ torboxApiKey: 'turns-test' } as never, {} as never, 'series', 'tt1234567:1:3',
      { fetch: fetcher, retryMs: 1, info: async () => ({ titles: [{ title: 'Quiet Harbor' }], seasons: [{ n: 1, count: 8 }] }) });
    expect(found?.file.size).toBe(3e9);
    expect(found?.kind).toBe('only');
  });
});
