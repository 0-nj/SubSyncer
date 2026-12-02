import { afterEach, describe, expect, it, vi } from 'vitest';
import { castGenders, characterList, characterName } from '../src/ai/characters.js';
import { translateBatch } from '../src/ai/provider.js';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
afterEach(() => { vi.unstubAllEnvs(); });

describe('cast list for the AI', () => {
  it('keeps named characters and leaves out unnamed roles', () => {
    expect(characterName('Walter White')).toBe('Walter White');
    expect(characterName('Skyler White (voice)')).toBe('Skyler White');
    expect(characterName('Jesse Pinkman / Cap\'n Cook')).toBe('Jesse Pinkman');
    for (const role of ['Nurse', 'Guard #2', 'Police Officer', 'Self', 'Himself', 'Young Woman', 'Man in Bar 2', 'waiter', "Chad's Girlfriend", "Gus' Messenger", 'E.M.T', 'Student on Bus', 'Jock']) expect(characterName(role)).toBeUndefined();
    expect(characterName('Detective Hank Schrader')).toBe('Detective Hank Schrader');
  });
  it('lists m/f in billing order, drops unknown gender and names listed with both', () => {
    expect(characterList([
      { character: 'Walter White', gender: 2 }, { character: 'Skyler White', gender: 1 }, { character: 'Nurse', gender: 1 },
      { character: 'Holly', gender: 0 }, { character: 'Sam', gender: 1 }, { character: 'Sam', gender: 2 }, { character: 'Walter White', gender: 2 },
    ])).toBe('Walter White (m), Skyler White (f)');
    expect(characterList([{ character: 'Walter White', gender: 2 }])).toBeUndefined();
  });
  it('builds an episode list from its cast and guests, then the regulars; animation gets none', async () => {
    vi.stubEnv('TMDB_API_KEY', 'tmdb-test');
    const asked: string[] = [];
    const fetcher = (async (url: string) => {
      const u = new URL(url); asked.push(u.pathname); expect(u.searchParams.get('api_key')).toBe('tmdb-test');
      if (u.pathname === '/3/find/tt9000001') return json({ tv_results: [{ id: 501 }] });
      if (u.pathname === '/3/tv/501') return json({ genres: [{ id: 18 }], aggregate_credits: { cast: [
        { gender: 2, roles: [{ character: 'Walter White' }] }, { gender: 1, roles: [{ character: 'Skyler White' }] }] } });
      if (u.pathname === '/3/tv/501/season/1/episode/2/credits') return json({ cast: [{ character: 'Walter White', gender: 2 }], guest_stars: [{ character: 'Gretchen Schwartz', gender: 1 }, { character: 'Doctor', gender: 2 }] });
      if (u.pathname === '/3/find/tt9000002') return json({ tv_results: [{ id: 502 }] });
      if (u.pathname === '/3/tv/502') return json({ genres: [{ id: 16 }], aggregate_credits: { cast: [{ gender: 1, roles: [{ character: 'Naruto Uzumaki' }] }] } });
      throw Error('unexpected ' + url);
    }) as typeof fetch;
    expect(await castGenders('tt9000001:1:2', 'series', fetcher)).toBe('Walter White (m), Gretchen Schwartz (f), Skyler White (f)');
    expect(await castGenders('tt9000002:1:1', 'series', fetcher)).toBeUndefined();
    expect(await castGenders('not-an-id', 'movie', fetcher)).toBeUndefined();
  });
  it('gives no list (and no error) when TMDB fails', async () => {
    vi.stubEnv('TMDB_API_KEY', 'tmdb-test');
    const fetcher = (async () => new Response('down', { status: 503 })) as unknown as typeof fetch;
    expect(await castGenders('tt9000003', 'movie', fetcher)).toBeUndefined();
  });
  it('sends the list to the model as context', async () => {
    let sent: any;
    const fetcher = (async (_url: string, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ translations: [{ id: 1, text: 'سكايلر، أين كنتِ؟' }] }) } }] });
    }) as typeof fetch;
    await translateBatch([{ id: 1, start: 0, end: 1000, text: 'Skyler, where were you?' }], { provider: 'openrouter', apiKey: 'k', model: 'm/x', targetLanguage: 'ar', sourceLanguage: 'auto' },
      { fetch: fetcher, context: { title: 'Show', characters: 'Walter White (m), Skyler White (f)' } });
    expect(JSON.parse(sent.messages[1].content).context.characters).toBe('Walter White (m), Skyler White (f)');
    expect(sent.messages[0].content).toContain('context.characters');
  });
});
