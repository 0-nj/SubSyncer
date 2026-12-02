import { parseRelease } from './parse/release.js';
import { WorkDeadlineError, WorkLimiter, WorkQueueFullError } from './work-limit.js';
import type { AIMetadata } from './ai/types.js';

export type MediaType = 'movie' | 'series';
export interface DiscoveryOptions { genre?: number; year?: number; page?: number; sort?: 'popular' | 'rating' | 'newest' | 'upcoming' | 'anime' | 'airing' | 'acclaimed' | 'streaming' }
export interface DiscoveryPage { items: LibraryMedia[]; nextPage?: number }
export interface LibraryEpisode {
  number: number; name: string; description?: string; image?: string;
  airDate?: string; runtime?: string; rating?: string;
}
export interface LibraryCastMember {id:number;name:string;character?:string;photo?:string}
/** An actor's page: who they are and the titles they appear in, most popular first. */
export interface LibraryPerson {id:number;name:string;photo?:string;biography?:string;birthday?:string;deathday?:string;placeOfBirth?:string;credits:LibraryMedia[]}
export interface LibraryMedia {
  tagline?:string;status?:string;seasonCount?:number;episodeCount?:number;castMembers?:LibraryCastMember[];
  originalLanguage?: string;
  seasons?: Array<{ number: number; name: string; episodes: number }>;
  id?: string; tmdbId?: number; type: MediaType; title: string; originalTitle?: string;
  poster?: string; background?: string; logo?: string; description?: string;
  year?: string; rating?: string; runtime?: string; genres?: string[]; cast?: string[]; director?: string[];
}
export interface MetadataOptions { apiKey?: string; accessToken?: string; fetch?: typeof fetch }
const image = (path: unknown, size = 'w500'): string | undefined => typeof path === 'string' && /^\/[\w./-]+$/.test(path) ? `https://image.tmdb.org/t/p/${size}${path}` : undefined;
const hasText = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const strings = (values: unknown, field?: string): string[] => Array.isArray(values) ? values.map(v => field ? v?.[field] : v).filter(v => typeof v === 'string').slice(0, 12) : [];

const englishGenres:Record<number,string>={28:'Action',12:'Adventure',16:'Animation',35:'Comedy',80:'Crime',99:'Documentary',18:'Drama',10751:'Family',14:'Fantasy',36:'History',27:'Horror',10402:'Music',9648:'Mystery',10749:'Romance',878:'Science Fiction',10770:'TV Movie',53:'Thriller',10752:'War',37:'Western',10759:'Action & Adventure',10762:'Kids',10763:'News',10764:'Reality',10765:'Sci-Fi & Fantasy',10766:'Soap',10767:'Talk',10768:'War & Politics'};
const arabicGenres:Record<number,string>={28:'أكشن',12:'مغامرة',16:'رسوم متحركة',35:'كوميديا',80:'جريمة',99:'وثائقي',18:'دراما',10751:'عائلي',14:'فانتازيا',36:'تاريخي',27:'رعب',10402:'موسيقى',9648:'غموض',10749:'رومانسية',878:'خيال علمي',10770:'فيلم تلفزيوني',53:'إثارة',10752:'حرب',37:'غربي',10759:'أكشن ومغامرة',10762:'أطفال',10763:'أخبار',10764:'واقع',10765:'خيال علمي وفانتازيا',10766:'دراما يومية',10767:'حواري',10768:'حرب وسياسة'};
const arabicGenre=(name:string)=>arabicGenres[Number(Object.keys(englishGenres).find(id=>englishGenres[Number(id)]===name))]??name;
/** Discovery is curated; saved subtitle downloads remain accessible. */
const explicitContent = /\b(?:porn(?:ography|ographic)?|erotic(?:a)?|sex(?:ual)?|camboy|camgirl|orgy|orgies|fetish|nude|nudity|prostitut(?:e|ion))\b|إباح|اباح|جنسي|عاري|دعارة/i;
export function safeDiscovery(raw:any):boolean {
  return raw.adult !== true && Number(raw.vote_count)>=10 && !explicitContent.test([raw.title,raw.name,raw.original_title,raw.original_name,raw.overview].filter(Boolean).join(' '));
}
function isAnime(raw:any):boolean {
  return (raw.genre_ids??[]).includes(16) && (['ja','zh','ko'].includes(raw.original_language) || (raw.origin_country??[]).some((country:string)=>['JP','CN','TW','KR'].includes(country)));
}

/** Season-only releases can leave S01 and WEBRip in the general parser's title. */
export function releaseTitle(value: string): string {
  return value.replace(/[._]/g,' ').replace(/\b(?:S\d{1,2}(?:E\d{1,3})?|WEB[ -]?(?:Rip|DL)|Blu[ -]?Ray|HDTV|\d{3,4}p|x26[45]|H26[45])\b.*$/i,'').trim();
}

/** Credentials remain on the server. Metadata failures never hide downloadable subtitles. */
export class LibraryMetadata {
  private cache = new Map<string, { expires: number; value: unknown }>();
  private pending = new Map<string, Promise<unknown>>();
  private work = new WorkLimiter(4, 128);
  constructor(private options: MetadataOptions = { apiKey: process.env.TMDB_API_KEY, accessToken: process.env.TMDB_ACCESS_TOKEN }) {}
  get configured(): boolean { return !!(this.options.apiKey || this.options.accessToken); }
  /** A load refused for capacity (queue full, waited past its deadline) says nothing about the title: it falls back for
   *  this call only and is never cached, so a burst of other lookups cannot leave a title without metadata.
   *  `strictAdmission` passes such a refusal on instead, for a lookup nested inside another cached load. */
  private async cached<T>(key: string, load: () => Promise<T>, fallback: T, useFallback = true, strictAdmission = false): Promise<T> {
    const hit = this.cache.get(key); if (hit && hit.expires > Date.now()) return hit.value as T;
    const pending = this.pending.get(key); if (pending) return pending as Promise<T>;
    const task = Promise.resolve().then(load).then(value => {
      this.cache.set(key, { value, expires: Date.now() + 6 * 3600000 }); return value;
    }).catch(error => {
      const admission = error instanceof WorkQueueFullError || error instanceof WorkDeadlineError;
      if (!useFallback || (admission && strictAdmission)) throw error;
      if (admission) return fallback;
      this.cache.set(key, { value: fallback, expires: Date.now() + 60000 }); return fallback;
    }).finally(() => { this.pending.delete(key); while (this.cache.size > 500) this.cache.delete(this.cache.keys().next().value!); });
    this.pending.set(key, task); return task;
  }
  private async json(url: URL): Promise<any> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (url.hostname === 'api.themoviedb.org') {
      if (this.options.apiKey) url.searchParams.set('api_key', this.options.apiKey);
      else if (this.options.accessToken) headers.Authorization = 'Bearer ' + this.options.accessToken;
      else throw Error('TMDB is not configured');
    }
    // Limit network requests, not resolution workflows: resolve() may await byTMDB().
    // Holding a slot across that nested lookup can deadlock every metadata route.
    return this.work.run(async () => {
      const response = await (this.options.fetch ?? fetch)(url, { headers, signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw Error('Metadata unavailable');
      return response.json();
    });
  }
  private tmdb(path: string, locale: string, params: Record<string, string> = {}): Promise<any> {
    const url = new URL('https://api.themoviedb.org/3/' + path);
    url.searchParams.set('language', locale === 'ar' ? 'ar-SA' : 'en-US');
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return this.json(url);
  }
  private fromTMDB(raw: any, type: MediaType): LibraryMedia {
    const imdb = raw.imdb_id || raw.external_ids?.imdb_id;
    const logos = raw.images?.logos ?? [];
    const logo = logos.find((v: any) => v.iso_639_1 === (raw._locale==='ar'?'ar':'en')) ?? logos.find((v: any) => v.iso_639_1 === 'en') ?? logos.find((v: any) => !v.iso_639_1);
    const minutes = raw.runtime || raw.episode_run_time?.[0];
    return { id: /^tt\d+$/.test(imdb ?? '') ? imdb : undefined, tmdbId: raw.id, type, originalLanguage: raw.original_language,
      seasons: type === 'series' ? (raw.seasons ?? []).filter((s:any)=>s.season_number>0).map((s:any)=>({number:s.season_number,name:s.name,episodes:s.episode_count})) : undefined,
      title: raw.title || raw.name || raw.original_title || raw.original_name || 'Untitled', originalTitle:raw.original_title || raw.original_name,
      tagline:hasText(raw.tagline)?raw.tagline:undefined,status:hasText(raw.status)?raw.status:undefined,
      seasonCount:type==='series'&&Number.isInteger(raw.number_of_seasons)&&raw.number_of_seasons>0?raw.number_of_seasons:undefined,episodeCount:type==='series'&&Number.isInteger(raw.number_of_episodes)&&raw.number_of_episodes>0?raw.number_of_episodes:undefined,
      castMembers:Array.isArray(raw.credits?.cast)?raw.credits.cast.filter((member:any)=>Number.isSafeInteger(member?.id)&&member.id>0&&hasText(member.name)).slice(0,12).map((member:any)=>({id:member.id,name:member.name,...(hasText(member.character)?{character:member.character}:{}),...(image(member.profile_path,'w185')?{photo:image(member.profile_path,'w185')}:{})})):undefined,
      description: raw.overview || undefined, poster: image(raw.poster_path), background: image(raw.backdrop_path, 'w1280'),
      logo: image(logo?.file_path), year: (raw.release_date || raw.first_air_date || '').slice(0, 4),
      rating: raw.vote_average > 0 ? Number(raw.vote_average).toFixed(1) : undefined,
      runtime: minutes ? minutes + (raw._locale==='ar'?' دقيقة':' min') : undefined, genres: raw.genres?strings(raw.genres, 'name').map(name=>raw._locale==='ar'?arabicGenre(name):name):(raw.genre_ids??[]).map((id:number)=>(raw._locale==='ar'?arabicGenres:englishGenres)[id]).filter(Boolean),
      cast: strings(raw.credits?.cast, 'name'), director: strings(raw.credits?.crew?.filter((v: any) => v.job === 'Director'), 'name') };
  }
  private async details(type: MediaType, id: number, locale: string): Promise<LibraryMedia> {
    const raw = await this.tmdb(`${type === 'series' ? 'tv' : 'movie'}/${id}`, locale, { append_to_response: 'images,credits,external_ids', include_image_language: 'ar,en,null' });
    raw._locale=locale;
    if(locale==='ar'){
      const english=await this.tmdb(`${type === 'series'?'tv':'movie'}/${id}`,'en');
      if(!raw.overview)raw.overview=english.overview;
    }
    return this.fromTMDB(raw, type);
  }
  async resolve(metadata: AIMetadata, locale = 'en'): Promise<LibraryMedia | null> {
    return this.cached('meta:' + locale + ':' + JSON.stringify([metadata.mediaId, metadata.mediaType, metadata.title, metadata.release]), async () => {
      const parsed = await parseRelease(metadata.release || metadata.title || '');
      const type: MediaType = metadata.mediaType ?? (/\bS\d{1,2}(?:E\d{1,3})?\b/i.test(metadata.title || '') || parsed.season !== undefined ? 'series' : 'movie');
      const tmdb=/^tmdb:(\d+)(?::|$)/.exec(metadata.mediaId||'');
      if(tmdb)return this.byTMDB(type,Number(tmdb[1]),locale,true);
      const imdb = /^(tt\d+)(?::|$)/.exec(metadata.mediaId || '')?.[1];
      if (this.configured) {
        let id: number | undefined;
        if (imdb) {
          const found = await this.tmdb('find/' + imdb, locale, { external_source: 'imdb_id' });
          id = (type === 'movie' ? found.movie_results : found.tv_results)?.[0]?.id;
        } else {
          const title = releaseTitle(parsed.title || metadata.title || '');
          if (!title) return null;
          const found = await this.tmdb('search/' + (type === 'movie' ? 'movie' : 'tv'), locale, { query: title, ...(parsed.year ? { [type === 'movie' ? 'year' : 'first_air_date_year']: String(parsed.year) } : {}) });
          // Require the search result to match the release title, avoiding unrelated posters.
          const normalized = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
          id = found.results?.find((r: any) => [r.title, r.original_title, r.name, r.original_name].some(v => typeof v === 'string' && normalized(v) === normalized(title)))?.id;
        }
        if (id) { const media = await this.byTMDB(type,id,locale,true); if (media) return media; }
      }
      if (!imdb) return null;
      const data = await this.json(new URL(`https://v3-cinemeta.strem.io/meta/${type}/${imdb}.json`));
      const m = data.meta; if (!m) return null;
      return { id: imdb, type, title: m.name, description: m.description, poster: m.poster, background: m.background, logo: m.logo,
        year: m.releaseInfo, rating: m.imdbRating, runtime: locale==='ar'?m.runtime?.replace(/\b(?:min|minutes?)\b/g,'دقيقة'):m.runtime, genres: strings(m.genres).map(name=>locale==='ar'?arabicGenre(name):name), cast: strings(m.cast), director: strings(m.director) };
    }, null);
  }
  async byTMDB(type: MediaType, id: number, locale = 'en', strictAdmission = false): Promise<LibraryMedia | null> {
    if (!Number.isSafeInteger(id) || id < 1 || !this.configured) return null;
    return this.cached(`detail:${type}:${id}:${locale}`, () => this.details(type,id,locale), null, true, strictAdmission);
  }
  async trending(type: MediaType, locale = 'en', limit = 6): Promise<LibraryMedia[]> {
    if (!this.configured) throw Error('TMDB is not configured');
    return this.cached('trending:' + type + ':' + locale + ':' + limit, async () => {
      const data = await this.tmdb(`trending/${type === 'series' ? 'tv' : 'movie'}/week`, locale);
      return (data.results ?? []).filter((raw:any)=>safeDiscovery(raw) && !(type==='series' && isAnime(raw))).slice(0, limit === 12 ? 12 : 6).map((raw: any) => this.fromTMDB({...raw,_locale:locale}, type));
    }, []);
  }
  /** Public landing artwork only; credentials never leave the server. */
  async trendingPosters(): Promise<Array<{ title: string; poster: string }>> {
    if (!this.configured) return [];
    return this.cached('landing:trending:unique:week', async () => {
      const pages = await Promise.all([1, 2].map(page => this.tmdb('trending/all/week', 'en', { page: String(page) })));
      const seen = new Set<string>();
      return pages.flatMap(data => data.results ?? []).filter((raw: any) =>
        ['movie', 'tv'].includes(raw.media_type) && safeDiscovery(raw) && image(raw.poster_path, 'w342'))
        .filter((raw: any) => { if (seen.has(raw.poster_path)) return false; seen.add(raw.poster_path); return true; })
        .slice(0, 30).map((raw: any) => ({ title: String(raw.title || raw.name || ''), poster: image(raw.poster_path, 'w342')! }));
    }, []);
  }
  async search(query: string, locale = 'en'): Promise<LibraryMedia[]> {
    if (!this.configured) throw Error('TMDB is not configured');
    const text = query.trim().slice(0,120); if (text.length < 2) return [];
    return this.cached('search:v2:'+locale+':'+text, async()=>{
      const data=await this.tmdb('search/multi',locale,{query:text,include_adult:'false'});
      return (data.results??[]).filter((r:any)=>['movie','tv'].includes(r.media_type) && r.adult !== true).slice(0,24).map((r:any)=>this.fromTMDB({...r,_locale:locale},r.media_type==='tv'?'series':'movie'));
    },[]);
  }
  async person(id: number, locale = 'en'): Promise<LibraryPerson> {
    if (!Number.isSafeInteger(id) || id < 1 || !['en','ar'].includes(locale)) throw Error('Choose a valid person');
    if (!this.configured) throw Error('TMDB is not configured');
    return this.cached<LibraryPerson>(`person:${id}:${locale}`, async () => {
      const raw = await this.tmdb(`person/${id}`, locale, { append_to_response: 'combined_credits' });
      if (!Number.isSafeInteger(raw?.id) || !hasText(raw.name) || raw.adult === true) throw Error('Invalid metadata response');
      // Arabic biographies are often missing on TMDB; fall back to English rather than show nothing.
      let biography = hasText(raw.biography) ? raw.biography : undefined;
      if (!biography && locale === 'ar') { try { const en = await this.tmdb(`person/${id}`, 'en'); if (hasText(en.biography)) biography = en.biography; } catch { /* Keep the page without a biography. */ } }
      const seen = new Set<string>();
      const credits = (Array.isArray(raw.combined_credits?.cast) ? raw.combined_credits.cast : [])
        // Acting roles only: no talk, news or reality shows, and no appearances as themselves.
        .filter((r: any) => ['movie','tv'].includes(r.media_type) && Number.isSafeInteger(r.id) && r.id > 0 && r.poster_path && safeDiscovery(r)
          && !(Array.isArray(r.genre_ids) && r.genre_ids.some((g: number) => [10763, 10764, 10767].includes(g)))
          && !/\b(?:self|himself|herself|themselves)\b/i.test(String(r.character ?? '')))
        .sort((a: any, b: any) => (Number(b.vote_count) || 0) - (Number(a.vote_count) || 0))
        .filter((r: any) => { const key = r.media_type + ':' + r.id; if (seen.has(key)) return false; seen.add(key); return true; })
        .slice(0, 40).map((r: any) => this.fromTMDB({ ...r, _locale: locale }, r.media_type === 'tv' ? 'series' : 'movie'));
      return { id: raw.id, name: raw.name, photo: image(raw.profile_path, 'w500'), biography,
        birthday: hasText(raw.birthday) ? raw.birthday : undefined, deathday: hasText(raw.deathday) ? raw.deathday : undefined,
        placeOfBirth: hasText(raw.place_of_birth) ? raw.place_of_birth : undefined, credits };
    }, { id, name: '', credits: [] }, false);
  }
  async recommendations(type: MediaType, id: number, locale = 'en'): Promise<LibraryMedia[]> {
    if (!['movie','series'].includes(type) || !Number.isSafeInteger(id) || id < 1 || !['en','ar'].includes(locale)) throw Error('Choose a valid movie or series');
    if (!this.configured) throw Error('TMDB is not configured');
    try {
      return await this.cached(`recommendations:${type}:${id}:${locale}`, async () => {
        const data = await this.tmdb(`${type === 'series' ? 'tv' : 'movie'}/${id}/recommendations`, locale);
        if (!Array.isArray(data.results)) throw Error('Invalid metadata response');
        return data.results.filter((raw:any) => Number.isSafeInteger(raw.id) && raw.id > 0 && raw.id !== id && safeDiscovery(raw) && !(type === 'series' && isAnime(raw)))
          .slice(0,10).map((raw:any) => this.fromTMDB({...raw,_locale:locale},type));
      }, [], false);
    } catch { throw Error('Recommendations unavailable; try again later'); }
  }
  async discover(type: MediaType, options: DiscoveryOptions = {}, locale = 'en'): Promise<DiscoveryPage> {
    const {genre,year,page=1,sort='popular'}=options;
    if (!['movie','series'].includes(type) || !['en','ar'].includes(locale) ||
      (genre!==undefined&&(!Number.isSafeInteger(genre)||genre<1)) ||
      (year!==undefined&&(!Number.isInteger(year)||year<1900||year>new Date().getUTCFullYear()+1)) ||
      !Number.isInteger(page)||page<1||page>500||!['popular','rating','newest','upcoming','anime','airing','acclaimed','streaming'].includes(sort)) throw Error('Choose valid browse filters');
    if (!this.configured) throw Error('TMDB is not configured');
    if((['airing','streaming'].includes(sort)&&type!=='series')||(sort==='acclaimed'&&type!=='movie'))return {items:[]};
    const today=new Date().toISOString().slice(0,10);
    try {
      return await this.cached(`discover:${type}:${locale}:${genre??''}:${year??''}:${page}:${sort}:${today}`,async()=>{
        const params:Record<string,string>={include_adult:'false','vote_count.gte':'10',page:String(page),
          sort_by:sort==='rating'?'vote_average.desc':sort==='newest'?(type==='movie'?'primary_release_date.desc':'first_air_date.desc'):'popularity.desc'};
        if(genre!==undefined)params.with_genres=String(genre);
        if(year!==undefined)params[type==='movie'?'primary_release_year':'first_air_date_year']=String(year);
        if(sort==='upcoming'){delete params['vote_count.gte'];params[(type==='movie'?'primary_release_date':'first_air_date')+'.gte']=today;params.sort_by='popularity.desc';}
        if(sort==='anime'){params.with_genres=genre!==undefined&&genre!==16?'16,'+genre:'16';params.with_original_language='ja';}
        // Match TMDB's Critically Acclaimed movies and New on Streaming TV presets.
        if(sort==='acclaimed'){params.sort_by='vote_average.desc';params['vote_average.gte']='8';params['vote_count.gte']='500';}
        if(sort==='streaming'){
          params['first_air_date.gte']=new Date(Date.parse(today)-60*86400000).toISOString().slice(0,10);
          params['first_air_date.lte']=today;params.watch_region='US';params.with_watch_monetization_types='flatrate';params['vote_count.gte']='0';
        }
        const filteredAiring=sort==='airing'&&(genre!==undefined||year!==undefined);
        if(filteredAiring){params['air_date.gte']=today;params['air_date.lte']=new Date(Date.parse(today)+7*86400000).toISOString().slice(0,10);}
        const data=await this.tmdb(sort==='airing'&&!filteredAiring?'tv/on_the_air':'discover/'+(type==='series'?'tv':'movie'),locale,params);
        if(!Array.isArray(data.results)||!Number.isInteger(data.total_pages)||data.total_pages<0)throw Error('Invalid metadata response');
        const items=data.results.filter((raw:any)=>raw&&Number.isSafeInteger(raw.id)&&raw.id>0&&safeDiscovery(['upcoming','streaming'].includes(sort)?{...raw,vote_count:Math.max(10,Number(raw.vote_count)||0)}:raw)&&(sort==='anime'?isAnime(raw):!(type==='series'&&isAnime(raw)))&&(sort!=='upcoming'||String(raw[type==='movie'?'release_date':'first_air_date']||'')>=today))
          .slice(0,20).map((raw:any)=>this.fromTMDB({...raw,_locale:locale},type));
        return {items,...(page<Math.min(data.total_pages,500)?{nextPage:page+1}:{})};
      },{items:[]},false);
    } catch { throw Error('Browse unavailable; try again later'); }
  }
  async episodes(id: number, season: number, locale='en'): Promise<LibraryEpisode[]> {
    if(!Number.isSafeInteger(id)||id<1||!Number.isSafeInteger(season)||season<1||season>100)throw Error('Invalid season');
    return this.cached(`episodes:${id}:${season}:${locale}`,async()=>{
      const data=await this.tmdb(`tv/${id}/season/${season}`,locale);
      const episodes=(data.episodes??[]).filter((e:any)=>Number.isSafeInteger(e.episode_number)&&e.episode_number>0);
      let english:any[]=[];
      if(locale==='ar' && episodes.some((e:any)=>!hasText(e.name)||!hasText(e.overview))) {
        // Keep the selected season's numbering; only borrow fields from the same episode.
        try { english=(await this.tmdb(`tv/${id}/season/${season}`,'en')).episodes??[]; } catch { /* The localized episode list remains usable. */ }
      }
      return episodes.map((e:any)=>{
        const fallback=english.find((other:any)=>e.id!=null ? other.id===e.id : other.episode_number===e.episode_number);
        const name=hasText(e.name)?e.name:fallback?.name;
        const description=hasText(e.overview)?e.overview:fallback?.overview;
        return {number:e.episode_number,name:hasText(name)?name:(locale==='ar'?'الحلقة ':'Episode ')+e.episode_number,
          ...(hasText(description)?{description}:{}),
          ...(image(e.still_path,'w780')?{image:image(e.still_path,'w780')}:{}),
          ...(typeof e.air_date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(e.air_date)?{airDate:e.air_date}:{}),
          ...(typeof e.runtime==='number'&&Number.isFinite(e.runtime)&&e.runtime>0?{runtime:e.runtime+(locale==='ar'?' دقيقة':' min')}:{}),
          ...(typeof e.vote_average==='number'&&e.vote_average>0&&e.vote_average<=10?{rating:e.vote_average.toFixed(1)}:{})};
      });
    },[]);
  }
}
