import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderHub } from '../src/providers.js';
import { loadConfig } from '../src/config.js';
import { extractSrt, toRawSubtitles } from '../src/upstream/subdl.js';
import { zipSync, strToU8 } from 'fflate';
// These tests watch one provider's requests through a mock fetch; the keyless sources would add their own.
beforeEach(()=>vi.stubEnv('DISABLED_SOURCES','gestdown,tvsubtitles,animetosho,tsukihime,aninzb,thesubtitledb,moviesubtitles,subtitulamos,altyazidb'));
afterEach(()=>vi.unstubAllEnvs());

const config = (r: Record<string, unknown>) => ({ ...loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example', LANG_PREF: 'ar' }), ...r });
const json = (x: unknown) => new Response(JSON.stringify(x), { headers: { 'content-type': 'application/json' } });

describe('OpenSubtitles search query', () => {
  it('searches an episode by its series id with sorted, canonical parameters', async () => {
    const urls: string[] = [];
    const hub = new ProviderHub((async (url: string) => { urls.push(String(url)); return json({ data: [] }); }) as typeof fetch);
    await hub.search(config({ opensubtitlesApiKey: 'os-key' }), 'series', 'tt0903747:02:05', { videoHash: 'ABCDEF0123456789' });
    const url = new URL(urls[0]!);
    expect([...url.searchParams.keys()]).toEqual(['episode_number', 'languages', 'moviehash', 'parent_imdb_id', 'season_number']);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ parent_imdb_id: '903747', season_number: '2', episode_number: '5', moviehash: 'abcdef0123456789' });
    expect(url.searchParams.has('imdb_id')).toBe(false);
  });

  it('searches a movie by its own id without leading zeros', async () => {
    const urls: string[] = [];
    const hub = new ProviderHub((async (url: string) => { urls.push(String(url)); return json({ data: [] }); }) as typeof fetch);
    await hub.search(config({ opensubtitlesApiKey: 'os-key' }), 'movie', 'tt0111161');
    expect(new URL(urls[0]!).searchParams.get('imdb_id')).toBe('111161');
  });
});

describe('SubDL season packs', () => {
  const cue = (text: string) => strToU8('1\n00:00:01,000 --> 00:00:02,000\n' + text + '\n');
  it('picks the requested episode by S1E5, 1x05 or an anime " - 05" name, beyond 32 files', () => {
    for (const pattern of ['Show.S1E%d.srt', 'Show.1x%02d.srt', '[Group] Show - %02d [1080p].ass']) {
      const files: Record<string, Uint8Array> = {};
      for (let e = 1; e <= 40; e++) files[pattern.replace(/%(02)?d/, String(e).padStart(pattern.includes('%02d') ? 2 : 1, '0'))] = cue('Episode ' + e);
      expect(extractSrt(zipSync(files), { season: 1, episode: 37 }), pattern).toContain('Episode 37');
    }
  });

  it('gives each episode of a pack its own proxy URL', () => {
    const rows = toRawSubtitles({ subtitles: [{ url: '/subtitle/123-456.zip', language: 'AR', release_name: 'Show.S01.Pack' }] }, 'https://subs.example', { season: 1, episode: 5 });
    expect(rows[0]!.url).toBe('https://subs.example/subdl/123-456/1/5.srt');
  });
});
