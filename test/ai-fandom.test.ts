import { afterEach, describe, expect, it, vi } from 'vitest';
import { castGenders } from '../src/ai/characters.js';
import { fandomCandidates, fandomGenders, pageGender } from '../src/ai/fandom.js';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const cat = (...titles: string[]) => titles.map(title => ({ ns: 14, title }));
afterEach(() => { vi.unstubAllEnvs(); });

/** A MediaWiki api.php for one wiki: page title → categories; redirects by name. */
function wiki(pages: Record<string, string[]>, redirects: Record<string, string> = {}) {
  return (url: URL) => {
    expect(url.searchParams.get('prop')).toBe('categories');
    expect(url.searchParams.get('clcategories')).toBe('Category:Females|Category:Female characters|Category:Women|Category:Males|Category:Male characters|Category:Men');
    const titles = url.searchParams.get('titles')!.split('|');
    const reds = titles.filter(t => redirects[t]).map(t => ({ from: t, to: redirects[t] }));
    const out = titles.map(t => redirects[t] ?? t).map(t => pages[t] ? { title: t, ...(pages[t]!.length ? { categories: cat(...pages[t]!) } : {}) } : { title: t, missing: true });
    return json({ batchcomplete: true, query: { ...(reds.length ? { redirects: reds } : {}), pages: out } });
  };
}

describe('Fandom genders for animated titles', () => {
  it('guesses wiki names from the English title, valid slugs only', () => {
    expect(fandomCandidates('The Simpsons')).toEqual(['simpsons', 'thesimpsons']);
    expect(fandomCandidates('The Legend of Korra')).toEqual(['legendofkorra', 'thelegendofkorra', 'legend-of-korra']);
    expect(fandomCandidates("Bob's Burgers")).toEqual(['bobsburgers', 'bobs-burgers']);
    expect(fandomCandidates('Avatar: The Last Airbender')).toEqual(['avatar']);
    expect(fandomCandidates('Pokémon (1997)')).toEqual(['pokemon']);
    expect(fandomCandidates('Up')).toEqual([]);
    expect(fandomCandidates('進撃の巨人')).toEqual([]);
  });
  it('reads only whole gender categories; both or neither is unknown', () => {
    expect(pageGender({ categories: cat('Category:Males') })).toBe('m');
    expect(pageGender({ categories: cat('Category:Female characters') })).toBe('f');
    expect(pageGender({ categories: cat('Category:Females', 'Category:Males') })).toBeUndefined();
    expect(pageGender({})).toBeUndefined();
    for (const other of ['Category:People from Queens', 'Category:The Boys members', 'Category:Men in Black agents', 'Category:Heroes', 'Category:Mothers'])
      expect(pageGender({ categories: cat(other) })).toBeUndefined();
  });
  it('gives the Simpsons their own genders, not their voice actors\'', async () => {
    vi.stubEnv('TMDB_API_KEY', 'tmdb-test');
    const simpsons = wiki({ 'Bart Simpson': ['Category:Males'], 'Marge Simpson': ['Category:Females'], 'Homer Simpson': [], 'Milhouse Van Houten': ['Category:Male characters'], 'Lisa Simpson': ['Category:Females', 'Category:Males'] }, { Milhouse: 'Milhouse Van Houten' });
    const asked: string[] = [];
    const fetcher = (async (raw: string, init?: RequestInit) => {
      const u = new URL(raw); asked.push(u.host + u.pathname);
      if (u.host === 'api.themoviedb.org') {
        if (u.pathname === '/3/find/tt0096697') return json({ tv_results: [{ id: 456 }] });
        if (u.pathname === '/3/tv/456') return json({ name: 'The Simpsons', genres: [{ id: 16 }, { id: 35 }], aggregate_credits: { cast: [
          { gender: 1, roles: [{ character: 'Bart Simpson (voice)' }] }, { gender: 2, roles: [{ character: 'Homer Simpson' }] }, { gender: 1, roles: [{ character: 'Marge Simpson' }] },
          { gender: 1, roles: [{ character: 'Lisa Simpson' }] }, { gender: 1, roles: [{ character: 'Milhouse' }] }, { gender: 2, roles: [{ character: 'Nurse' }] }] } });
      }
      expect(u.protocol).toBe('https:');
      expect(new Headers(init?.headers).get('user-agent')).toBe('SubSyncer');
      if (u.host === 'simpsons.fandom.com' && u.pathname === '/api.php') return simpsons(u);
      throw Error('unexpected ' + raw);
    }) as typeof fetch;
    expect(await castGenders('tt0096697:2:3', 'series', fetcher)).toBe('Bart Simpson (m), Marge Simpson (f), Milhouse (m)');
    // the second episode of the show reuses the show's lookup
    const fandomCalls = asked.filter(a => a.includes('fandom')).length;
    expect(fandomCalls).toBe(1);
    await castGenders('tt0096697:2:4', 'series', fetcher);
    expect(asked.filter(a => a.includes('fandom')).length).toBe(fandomCalls);
  });
  it('skips a wiki of the same name about something else and tries the next name', async () => {
    const names = ['Finn', 'Jake', 'Princess Bubblegum', 'Marceline', 'Ice King', 'Lumpy Space Princess', 'BMO', 'Gunter'];
    const asked: string[] = [];
    const fetcher = (async (raw: string) => {
      const u = new URL(raw); asked.push(u.host);
      if (u.host === 'adventuretime.fandom.com') return wiki({ Finn: ['Category:Males'] })(u); // one hit in eight: another work
      if (u.host === 'adventure-time.fandom.com') return wiki({ Finn: ['Category:Males'], Jake: ['Category:Males'], 'Princess Bubblegum': ['Category:Females'], Marceline: ['Category:Female characters'] })(u);
      throw Error('unexpected ' + raw);
    }) as typeof fetch;
    const found = await fandomGenders('Adventure Time', names, fetcher);
    expect(asked).toEqual(['adventuretime.fandom.com', 'adventure-time.fandom.com']);
    expect(Object.fromEntries(found)).toEqual({ Finn: 'm', Jake: 'm', 'Princess Bubblegum': 'f', Marceline: 'f' });
    // no wiki fits: no genders
    const none = await fandomGenders('Adventure Time', names, (async (raw: string) => wiki({ Finn: ['Category:Males'] })(new URL(raw))) as typeof fetch);
    expect(none.size).toBe(0);
  });
  it('gives nothing on errors and never waits past its time budget', async () => {
    const names = ['Bart Simpson', 'Homer Simpson', 'Marge Simpson'];
    expect((await fandomGenders('The Simpsons', names, (async () => { throw Error('down'); }) as typeof fetch)).size).toBe(0);
    expect((await fandomGenders('The Simpsons', names, (async () => new Response('nope', { status: 503 })) as typeof fetch)).size).toBe(0);
    expect((await fandomGenders('The Simpsons', names, (async () => new Response('<html>', { status: 200 })) as typeof fetch)).size).toBe(0);
    let calls = 0;
    const hang = (async () => { calls++; return new Promise<Response>(() => {}); }) as typeof fetch; // ignores the abort signal
    const started = Date.now();
    expect((await fandomGenders('The Simpsons', names, hang, 300)).size).toBe(0);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(calls).toBeLessThanOrEqual(2);
  });
  it('makes no request for fewer than two names', async () => {
    let calls = 0;
    const fetcher = (async () => { calls++; return json({}); }) as unknown as typeof fetch;
    expect((await fandomGenders('The Simpsons', ['Bart Simpson', 'Bart Simpson'], fetcher)).size).toBe(0);
    expect(calls).toBe(0);
  });
});
