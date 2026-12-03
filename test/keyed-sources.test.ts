import { describe, expect, it } from 'vitest';
import { titloviSearch, subsroSearch, altyazidbApiSearch, checkKeyedSource } from '../src/keyed-sources.js';
import { validateUserConfig, maskUserConfig } from '../src/user-config.js';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const cinemeta = (url: string) => url.startsWith('https://v3-cinemeta.strem.io/') ? json({ meta: { name: 'Show', year: '2020', videos: [] } }) : undefined;

describe('language-specific keyed sources', () => {
  it('Titlovi: logs in, searches the Balkan languages and keeps the requested episode', async () => {
    const asked: string[] = [];
    const fetcher = (async (url: string) => {
      asked.push(String(url));
      const c = cinemeta(String(url)); if (c) return c;
      if (String(url).includes('/gettoken')) return json({ Token: 'tok', UserId: 7, ExpirationDate: new Date(Date.now() + 86400000).toISOString() });
      return json({ SubtitleResults: [
        { Id: 1, Lang: 'Srpski', Release: 'Show.S01E02.WEB', Season: 1, Episode: 2, Link: 'https://titlovi.com/download/?type=1&mediaid=1' },
        { Id: 2, Lang: 'Hrvatski', Release: 'Show.S01E03.WEB', Season: 1, Episode: 3, Link: 'https://titlovi.com/download/?type=1&mediaid=2' },
        { Id: 3, Lang: 'Srpski', Release: 'bad link', Season: 1, Episode: 2, Link: 'https://evil.example/x' },
      ], PagesAvailable: 1 });
    }) as typeof fetch;
    const rows = await titloviSearch(fetcher, { username: 'u1', password: 'p1' }, 'series', 'tt100', '1', '2', ['sr', 'hr']);
    expect(rows).toEqual([{ id: '1', language: 'sr', release: 'Show.S01E02.WEB', url: 'https://titlovi.com/download/?type=1&mediaid=1' }]);
    const search = new URL(asked.find(u => u.includes('/search?'))!);
    expect(search.searchParams.get('lang')).toBe('Srpski|Hrvatski'); expect(search.searchParams.get('imdbID')).toBe('tt100'); expect(search.searchParams.get('season')).toBe('1');
    expect(await titloviSearch(fetcher, { username: 'u1', password: 'p1' }, 'movie', 'tt100', undefined, undefined, ['fr'])).toEqual([]);
  });
  it('Subs.ro: one language per request (a comma list answers 400), key header, language codes mapped', async () => {
    const urls: string[] = []; let headers: any;
    const fetcher = (async (u: string, init?: RequestInit) => { urls.push(String(u)); headers = init?.headers; const lang = new URL(String(u)).searchParams.get('language');
      return lang === 'ro' ? json({ status: 200, items: [{ id: 55, language: 'ro', title: 'Film', year: 2020, description: 'Film.2020.1080p' }] }) : json({ status: 200, items: [{ id: 56, language: 'ung', description: 'x' }, { id: 55, language: 'ro', description: 'dup' }] }); }) as typeof fetch;
    const rows = await subsroSearch(fetcher, 'k-123', 'tt0111161', ['ro', 'hu', 'ro']);
    expect(urls).toEqual(['https://subs.ro/api/v1.0/search/imdbid/0111161?language=ro', 'https://subs.ro/api/v1.0/search/imdbid/0111161?language=ung']); expect(headers['X-Subs-Api-Key']).toBe('k-123');
    expect(rows.map(r => [r.id, r.language, r.url])).toEqual([['55', 'ro', 'https://subs.ro/api/v1.0/subtitle/55/download'], ['56', 'hu', 'https://subs.ro/api/v1.0/subtitle/56/download']]);
  });
  it('Subs.ro: one failing language keeps the others; all failing is an error', async () => {
    const half = (async (u: string) => new URL(String(u)).searchParams.get('language') === 'en' ? new Response('{}', { status: 400 }) : json({ status: 200, items: [{ id: 7, language: 'ro', description: 'a' }] })) as typeof fetch;
    expect((await subsroSearch(half, 'k', 'tt1', ['ro', 'en'])).map(r => r.id)).toEqual(['7']);
    await expect(subsroSearch((async () => new Response('{}', { status: 400 })) as unknown as typeof fetch, 'k', 'tt1', ['ro', 'en'])).rejects.toThrow();
  });
  it('AltyaziDB API: Turkish rows by IMDb id and episode, with the key header', async () => {
    let url = '', headers: any;
    const fetcher = (async (u: string, init?: RequestInit) => { url = String(u); headers = init?.headers; return json({ success: true, data: [{ id: 358225, language: 'tr', season: 1, episode: '3', versions: [{ group: 'FLUX', file: 'Lucky.S01E03.1080p.WEB-FLUX' }] }] }); }) as typeof fetch;
    const rows = await altyazidbApiSearch(fetcher, 'adb-key', 'series', 'tt12345678', '1', '3', ['tr']);
    expect(new URL(url).searchParams.get('episode')).toBe('3'); expect(headers['X-API-Key']).toBe('adb-key');
    expect(rows).toEqual([{ id: '358225', language: 'tr', release: 'Lucky.S01E03.1080p.WEB-FLUX', url: 'https://altyazidb.com/api/v1/subtitle?sub_id=358225' }]);
  });
  it('checks keys: 401 is a wrong key, a server error says nothing', async () => {
    expect(await checkKeyedSource((async () => new Response('', { status: 401 })) as unknown as typeof fetch, 'subsro', { subsroApiKey: 'x' })).toBe(false);
    expect(await checkKeyedSource((async () => json({ ok: true })) as unknown as typeof fetch, 'jimaku', { jimakuApiKey: 'x' })).toBe(true);
    await expect(checkKeyedSource((async () => new Response('', { status: 503 })) as unknown as typeof fetch, 'altyazidb', { altyazidbApiKey: 'x' })).rejects.toThrow();
  });
  it('saves the credentials as secrets and wants both Titlovi fields', () => {
    const saved = validateUserConfig({ language: 'sr', titloviUsername: 'me', titloviPassword: 'pw', subsroApiKey: 'ro-key', jimakuApiKey: 'jp-key', altyazidbApiKey: 'tr-key' });
    const masked = JSON.stringify(maskUserConfig(saved));
    for (const secret of ['pw', 'ro-key', 'jp-key', 'tr-key']) expect(masked).not.toContain('"' + secret + '"');
    expect(() => validateUserConfig({ titloviUsername: 'me' })).toThrow('Titlovi.com');
  });
});
