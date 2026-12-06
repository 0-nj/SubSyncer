import { publicFetch } from '../public-fetch.js';

/**
 * Character genders from the show's Fandom wiki, for animated titles only (TMDB gives the voice actor's gender there,
 * which is often the other one: Bart Simpson). After AMS Localization's fill_from_fandom (MIT), written here with
 * stricter rules: only whole gender categories count (Females / Males / Female characters / Male characters / Women /
 * Men), asked of MediaWiki directly, so "People from Queens" or "Men in Black agents" decide nothing; a page with both
 * or neither is unknown. The wiki is guessed from the English title and used only when it has pages for several of
 * the cast. A few requests at most within a hard time budget; any failure means no genders.
 */
// The AI job waits about 6 s for the whole cast list (TMDB first); a lookup still running fills the cache for the next episode.
export const FANDOM_BUDGET_MS = 5000, FANDOM_PROBE = 20, FANDOM_MAX_NAMES = 60;
const REQUEST_MS = 4000, MAX_BYTES = 1_000_000, MAX_CANDIDATES = 3;
const FEMALE = new Set(['Category:Females', 'Category:Female characters', 'Category:Women']);
const MALE = new Set(['Category:Males', 'Category:Male characters', 'Category:Men']);
const CATEGORIES = [...FEMALE, ...MALE].join('|');
const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,58})[a-z0-9]$/;

/** Wiki names to try for an English title: «The Legend of Korra» → legendofkorra, thelegendofkorra, legend-of-korra. */
export function fandomCandidates(title: string | undefined): string[] {
  const t = (title ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/\(\d{4}\)/g, '').replace(/\s*(?::|\s[-–—]\s).*$/, '').toLowerCase().replace(/['’]/g, '');
  const words = t.match(/[a-z0-9]+/g) ?? [];
  const core = words.filter(w => !['the', 'a', 'an'].includes(w));
  const use = core.length ? core : words;
  return [...new Set([use.join(''), words.join(''), use.join('-')])].filter(slug => SLUG.test(slug)).slice(0, MAX_CANDIDATES);
}

type Page = { title?: string; missing?: boolean; invalid?: boolean; categories?: Array<{ title?: unknown }> };
/** A page's gender from its gender categories only: exactly one side → m / f, both or neither → undefined. */
export function pageGender(page: Page): 'm' | 'f' | undefined {
  const titles = (Array.isArray(page.categories) ? page.categories : []).map(c => c?.title).filter((t): t is string => typeof t === 'string');
  const f = titles.some(t => FEMALE.has(t)), m = titles.some(t => MALE.has(t));
  return f !== m ? (f ? 'f' : 'm') : undefined;
}

/** {asked name: page} for names that have a page on this wiki (redirects and normalised titles followed). */
async function pages(wiki: string, names: string[], fetcher: typeof fetch, budget: AbortSignal): Promise<Map<string, Page>> {
  const found = new Map<string, Page>();
  for (let i = 0; i < names.length; i += 50) {
    const chunk = names.slice(i, i + 50);
    const url = new URL(`https://${wiki}.fandom.com/api.php`);
    for (const [k, v] of Object.entries({ action: 'query', titles: chunk.join('|'), redirects: '1', prop: 'categories', clcategories: CATEGORIES, cllimit: 'max', format: 'json', formatversion: '2' })) url.searchParams.set(k, v);
    const response = await fetcher(url.href, { headers: { Accept: 'application/json', 'User-Agent': 'SubSyncer' }, redirect: 'error', signal: AbortSignal.any([budget, AbortSignal.timeout(REQUEST_MS)]), maxBytes: MAX_BYTES } as RequestInit);
    if (!response.ok) { await response.body?.cancel().catch(() => {}); throw Error('Fandom ' + response.status); }
    const query = (await response.json() as any)?.query ?? {};
    const step = new Map<string, string>();
    for (const kind of ['normalized', 'redirects']) for (const r of Array.isArray(query[kind]) ? query[kind] : []) if (typeof r?.from === 'string' && typeof r?.to === 'string') step.set(r.from, r.to);
    const byTitle = new Map<string, Page>();
    for (const page of Array.isArray(query.pages) ? query.pages as Page[] : []) if (page && typeof page.title === 'string' && !page.missing && !page.invalid) byTitle.set(page.title, page);
    for (const name of chunk) {
      let title = name;
      for (let hops = 0; step.has(title) && hops < 5; hops++) title = step.get(title)!;
      const page = byTitle.get(title);
      if (page) found.set(name, page);
    }
  }
  return found;
}

/**
 * name → 'm' | 'f' for the cast names the show's wiki has a gender category for; empty when no wiki fits, on any
 * failure or when the time budget runs out. `names` are character names in billing order.
 */
export async function fandomGenders(title: string | undefined, names: string[], fetcher: typeof fetch = publicFetch as typeof fetch, budgetMs = FANDOM_BUDGET_MS): Promise<Map<string, 'm' | 'f'>> {
  const out = new Map<string, 'm' | 'f'>();
  const unique = [...new Set(names.filter(n => n && n.length <= 80 && !/[|#<>[\]{}]/.test(n)))].slice(0, FANDOM_MAX_NAMES);
  if (unique.length < 2) return out;
  const budget = AbortSignal.timeout(budgetMs), probe = unique.slice(0, FANDOM_PROBE);
  const work = (async () => {
    for (const wiki of fandomCandidates(title)) {
      if (budget.aborted) return;
      let hits: Map<string, Page>;
      try { hits = await pages(wiki, probe, fetcher, budget); } catch { continue; }
      // a wiki of the same name about something else has pages for few of these characters
      if (hits.size < 2 || hits.size < probe.length * 0.25) continue;
      const rest = unique.length > probe.length ? await pages(wiki, unique.slice(probe.length), fetcher, budget).catch(() => new Map<string, Page>()) : new Map<string, Page>();
      for (const [name, page] of [...hits, ...rest]) { const gender = pageGender(page); if (gender) out.set(name, gender); }
      return;
    }
  })();
  // never wait past the budget, even if a fetcher ignores the abort signal
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>(resolve => { timer = setTimeout(() => resolve('late'), budgetMs + 50); });
  try { if (await Promise.race([work.catch(() => undefined), late]) === 'late') return new Map(); } finally { clearTimeout(timer); }
  return out;
}
