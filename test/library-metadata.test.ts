import { describe, expect, it, vi } from 'vitest';
import { LibraryMetadata } from '../src/library-metadata.js';

describe('subtitle library metadata', () => {
  it('resolves the Vinland Saga release to TMDB series details and caches artwork and story', async () => {
    const fetcher=vi.fn<typeof fetch>(async url => {
      const u=new URL(String(url));
      if(u.pathname.endsWith('/search/tv')) {
        expect(u.searchParams.get('query')).toBe('Vinland Saga');
        return Response.json({results:[{id:88803,name:'Vinland Saga'}]});
      }
      return Response.json({id:88803,name:'Vinland Saga',overview:'Thorfinn follows a band of Vikings.',first_air_date:'2019-07-08',poster_path:'/poster.jpg',backdrop_path:'/background.jpg',vote_average:8.5,genres:[{name:'Animation'}],external_ids:{imdb_id:'tt10233448'},images:{logos:[{file_path:'/logo.png',iso_639_1:'en'}]},credits:{cast:[{name:'Yuto Uemura'}]}});
    });
    const client=new LibraryMetadata({apiKey:'secret-server-only-key',fetch:fetcher});
    const input={title:'Vinland.Saga.S01.WEBRip.x264-ION10'};
    const media=await client.resolve(input);
    expect(media).toMatchObject({type:'series',title:'Vinland Saga',id:'tt10233448',year:'2019',rating:'8.5',genres:['Animation'],cast:['Yuto Uemura'],logo:'https://image.tmdb.org/t/p/w500/logo.png'});
    expect(JSON.stringify(media)).not.toContain('secret-server-only-key');
    await client.resolve(input);expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('uses IMDb identity, not release-name search, when a movie or episode ID is present', async () => {
    const fetcher=vi.fn<typeof fetch>(async url=>new URL(String(url)).pathname.includes('/find/')?Response.json({tv_results:[{id:5}]}):Response.json({id:5,name:'Correct Series',external_ids:{imdb_id:'tt123'}}));
    const client=new LibraryMetadata({accessToken:'server-token',fetch:fetcher});
    expect(await client.resolve({mediaId:'tt123:1:2',mediaType:'series',title:'Wrong release name'})).toMatchObject({title:'Correct Series'});
    expect(fetcher.mock.calls.every(([url])=>!String(url).includes('server-token'))).toBe(true);
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe('Bearer server-token');
  });
  it('does not assign a poster to an unrelated search result and leaves failed lookups available to retry', async () => {
    const fetcher=vi.fn<typeof fetch>(async()=>Response.json({results:[{id:123,title:'Other Movie'}]}));
    const client=new LibraryMetadata({apiKey:'key',fetch:fetcher});
    expect(await client.resolve({title:'Unknown.Movie.2020.WEB-DL'})).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('loads real weekly movie and TV trending feeds independently and uses the selected UI language', async () => {
    const fetcher=vi.fn<typeof fetch>(async()=>Response.json({results:[{id:1,title:'Movie',name:'Series',overview:'A story',poster_path:'/poster.jpg',vote_average:7,vote_count:100}]}));
    const client=new LibraryMetadata({apiKey:'key',fetch:fetcher});
    expect(await client.trending('movie')).toHaveLength(1);expect(await client.trending('series','ar')).toHaveLength(1);
    expect(new URL(String(fetcher.mock.calls[0]?.[0])).pathname).toBe('/3/trending/movie/week');
    const tv=new URL(String(fetcher.mock.calls[1]?.[0]));expect(tv.pathname).toBe('/3/trending/tv/week');expect(tv.searchParams.get('language')).toBe('ar-SA');
    await expect(new LibraryMetadata({}).trending('movie')).rejects.toThrow('not configured');
  });
});

it('prefers localized artwork in Arabic pages and exposes original language, seasons and episodes',async()=>{
 const fetcher=vi.fn<typeof fetch>(async url=>String(url).includes('/season/')?Response.json({episodes:[{episode_number:2,name:'Second'}]}):Response.json({id:5,name:'اسم عربي',original_language:'ja',external_ids:{imdb_id:'tt123'},seasons:[{season_number:0,name:'Specials'},{season_number:1,name:'Season 1',episode_count:24}],images:{logos:[{iso_639_1:'ar',file_path:'/ar.png'},{iso_639_1:'en',file_path:'/en.png'}]}}));
 const client=new LibraryMetadata({apiKey:'private-key',fetch:fetcher});
 expect(await client.byTMDB('series',5,'ar')).toMatchObject({logo:'https://image.tmdb.org/t/p/w500/ar.png',originalLanguage:'ja',seasons:[{number:1,episodes:24}]});
 expect(await client.episodes(5,1,'en')).toEqual([{number:2,name:'Second'}]);
});


it('uses TMDB adult classification for explicit search without discovery vote or synopsis filters',async()=>{
 const normal={id:1,media_type:'movie',title:'A Summer Romance',overview:'Two friends fall in love.',vote_average:7,vote_count:100,adult:false};
 const fetcher=vi.fn<typeof fetch>(async()=>Response.json({results:[normal,{...normal,id:2,adult:true},{...normal,id:3,overview:'An erotic film about anonymous sex.'},{...normal,id:4,vote_average:4},{...normal,id:5,vote_count:9},{...normal,id:6,vote_count:undefined},{...normal,id:7,vote_count:10,vote_average:1}]}));
 const client=new LibraryMetadata({apiKey:'key',fetch:fetcher});
 expect((await client.search('romance')).map(m=>m.tmdbId)).toEqual([1,3,4,5,6,7]);
 expect(new URL(String(fetcher.mock.calls[0]?.[0])).searchParams.get('include_adult')).toBe('false');
});
it('excludes anime and donghua from trending series while retaining other animation and live-action Japanese titles',async()=>{
 const normal={id:1,name:'Series',vote_average:7,vote_count:100,original_language:'en',genre_ids:[18]};
 const client=new LibraryMetadata({apiKey:'key',fetch:async()=>Response.json({results:[normal,{...normal,id:2,original_language:'ja',genre_ids:[16]},{...normal,id:3,origin_country:['JP'],genre_ids:[16]},{...normal,id:4,original_language:'ja'},{...normal,id:5,genre_ids:[16]},{...normal,id:6,original_language:'zh',genre_ids:[16]}]})});
 expect((await client.trending('series')).map(m=>m.tmdbId)).toEqual([1,4,5]);
});
it('keeps title, story, artwork, genres and duration localized in Arabic',async()=>{
 const client=new LibraryMetadata({apiKey:'key',fetch:async url=>{
  const ar=new URL(String(url)).searchParams.get('language')==='ar-SA';
  return Response.json({id:1,title:ar?'عنوان':'Title',overview:ar?'قصة':'Story',runtime:121,genres:[{name:ar?'دراما':'Drama'}],poster_path:'/poster.jpg',release_date:'2020-01-01',vote_average:8});
 }});
 expect(await client.byTMDB('movie',1,'ar')).toMatchObject({title:'عنوان',description:'قصة',genres:['دراما'],runtime:'121 دقيقة',year:'2020',rating:'8.0'});
});

it('returns six movies and six series in the original trending order',async()=>{
 const client=new LibraryMetadata({apiKey:'key',fetch:async()=>Response.json({results:Array.from({length:12},(_,i)=>({id:i+1,name:'Title '+i,vote_average:3,vote_count:10,genre_ids:[18]}))})});
 expect((await client.trending('movie')).map(m=>m.tmdbId)).toEqual([1,2,3,4,5,6]);
 const series=await client.trending('series','ar');expect(series.map(m=>m.tmdbId)).toEqual([1,2,3,4,5,6]);expect(series[0]?.genres).toEqual(['دراما']);
});

it('completes concurrent metadata resolution and direct detail requests without exhausting its own queue',async()=>{
 let active=0,peak=0;
 const fetcher=vi.fn<typeof fetch>(async url=>{
  active++;peak=Math.max(peak,active);
  await new Promise(resolve=>setTimeout(resolve,5));active--;
  const path=new URL(String(url)).pathname;
  if(path.includes('/find/'))return Response.json({movie_results:[{id:Number(/tt(\d+)/.exec(path)![1])}]});
  const id=Number(path.split('/').pop());return Response.json({id,title:'Movie '+id,external_ids:{imdb_id:'tt'+id}});
 });
 const client=new LibraryMetadata({apiKey:'server-key',fetch:fetcher});
 const pending=Array.from({length:12},(_,i)=>client.resolve({mediaId:'tt'+(i+1),mediaType:'movie'}));
 const direct=client.byTMDB('movie',99);
 const results=await Promise.all([...pending,direct]);
 expect(results.map(media=>media?.tmdbId)).toEqual([...Array.from({length:12},(_,i)=>i+1),99]);
 expect(peak).toBeLessThanOrEqual(4);
 expect(fetcher).toHaveBeenCalledTimes(25);
},1500);

it('maps episode stories, safe stills, dates, duration and ratings without returning raw provider fields',async()=>{
 const client=new LibraryMetadata({apiKey:'private-episode-key',fetch:async()=>Response.json({episodes:[
  {id:81,episode_number:1,name:'First',overview:'The story begins.',still_path:'/episode.jpg',air_date:'2026-10-01',runtime:45,vote_average:8.25,api_key:'private-episode-key'},
  {episode_number:2,name:'Second',still_path:'https://untrusted.example/photo.jpg',air_date:'unknown',runtime:0,vote_average:0},
  {episode_number:0,name:'Invalid number'}
 ]})});
 const episodes=await client.episodes(5,1);
 expect(episodes).toEqual([{number:1,name:'First',description:'The story begins.',image:'https://image.tmdb.org/t/p/w780/episode.jpg',airDate:'2026-10-01',runtime:'45 min',rating:'8.3'},{number:2,name:'Second'}]);
 expect(JSON.stringify(episodes)).not.toContain('private-episode-key');
});

it('fills only missing Arabic episode names and stories by identity while preserving localized numbering',async()=>{
 const fetcher=vi.fn<typeof fetch>(async url=>Response.json({episodes:new URL(String(url)).searchParams.get('language')==='ar-SA'?
  [{id:11,episode_number:1,name:'عنوان عربي',overview:''},{id:12,episode_number:2,name:null,overview:'قصة عربية',runtime:24}]:
  [{id:12,episode_number:1,name:'English second',overview:'English second story'},{id:11,episode_number:8,name:'English first',overview:'English first story'}]
 }));
 const client=new LibraryMetadata({apiKey:'key',fetch:fetcher});
 const episodes=await client.episodes(5,1,'ar');
 expect(episodes).toEqual([{number:1,name:'عنوان عربي',description:'English first story'},{number:2,name:'English second',description:'قصة عربية',runtime:'24 دقيقة'}]);
 expect(await client.episodes(5,1,'ar')).toEqual(episodes);expect(fetcher).toHaveBeenCalledTimes(2);
});

it('retains available Arabic episodes when the English fallback request fails',async()=>{
 const client=new LibraryMetadata({apiKey:'key',fetch:async url=>new URL(String(url)).searchParams.get('language')==='ar-SA'?Response.json({episodes:[{episode_number:1,name:'عنوان'}]}):new Response('',{status:503})});
 expect(await client.episodes(5,1,'ar')).toEqual([{number:1,name:'عنوان'}]);
});

it('curates ten recommendations in provider order and excludes adult content, low votes and anime series',async()=>{
 const base={name:'Related series',title:'Related movie',vote_count:10,genre_ids:[18],original_language:'en',poster_path:'/related.jpg'};
 const fetcher=vi.fn<typeof fetch>(async()=>Response.json({results:[
  {...base,id:1},{...base,id:2,adult:true},{...base,id:3,vote_count:9},{...base,id:4,overview:'An erotic story'},
  {...base,id:5,original_language:'ja',genre_ids:[16]},...Array.from({length:12},(_,i)=>({...base,id:i+6}))
 ]}));
 const client=new LibraryMetadata({apiKey:'private-recommendation-key',fetch:fetcher});
 const series=await client.recommendations('series',1,'ar');
 expect(series.map(item=>item.tmdbId)).toEqual([6,7,8,9,10,11,12,13,14,15]);expect(series.every(item=>item.type==='series')).toBe(true);
 const url=new URL(String(fetcher.mock.calls[0]?.[0]));expect(url.pathname).toBe('/3/tv/1/recommendations');expect(url.searchParams.get('language')).toBe('ar-SA');
 expect(JSON.stringify(series)).not.toContain('private-recommendation-key');
 await client.recommendations('series',1,'ar');expect(fetcher).toHaveBeenCalledTimes(1);
 expect((await client.recommendations('movie',1)).map(item=>item.tmdbId)).toEqual([5,6,7,8,9,10,11,12,13,14]);
 expect(new URL(String(fetcher.mock.calls[1]?.[0])).pathname).toBe('/3/movie/1/recommendations');
});

it('shares concurrent recommendation requests and retries sanitized provider failures',async()=>{
 let attempt=0;const fetcher=vi.fn<typeof fetch>(async()=>{if(attempt++===0)throw Error('provider token private-token');await new Promise(resolve=>setTimeout(resolve,5));return Response.json({results:[{id:2,title:'Related',vote_count:100}]});});
 const client=new LibraryMetadata({accessToken:'private-token',fetch:fetcher});
 await expect(client.recommendations('movie',1)).rejects.toThrow(/^Recommendations unavailable; try again later$/);
 const results=await Promise.all(Array.from({length:8},()=>client.recommendations('movie',1)));
 expect(results.every(items=>items[0]?.tmdbId===2)).toBe(true);expect(fetcher).toHaveBeenCalledTimes(2);
 expect(JSON.stringify(results)).not.toContain('private-token');
});

it('rejects invalid recommendation parameters without fetching and reports missing provider configuration',async()=>{
 const fetcher=vi.fn<typeof fetch>(),client=new LibraryMetadata({apiKey:'key',fetch:fetcher});
 for(const id of [0,-1,1.5,Number.MAX_SAFE_INTEGER+1])await expect(client.recommendations('movie',id)).rejects.toThrow('Choose a valid');
 await expect(client.recommendations('movie',1,'fr')).rejects.toThrow('Choose a valid');
 expect(fetcher).not.toHaveBeenCalled();await expect(new LibraryMetadata({}).recommendations('movie',1)).rejects.toThrow('not configured');
});

it('discovers localized movies and series using their documented year and sorting fields',async()=>{
 const fetcher=vi.fn<typeof fetch>(async()=>Response.json({results:[{id:1,title:'Movie',name:'Series',vote_count:20,genre_ids:[18],release_date:'2020-01-01',first_air_date:'2020-01-01'}],total_pages:3}));
 const client=new LibraryMetadata({apiKey:'private-discovery-key',fetch:fetcher});
 expect(await client.discover('movie',{genre:18,year:2020,page:2,sort:'newest'},'ar')).toMatchObject({items:[{type:'movie',genres:['دراما'],year:'2020'}],nextPage:3});
 const movie=new URL(String(fetcher.mock.calls[0]?.[0]));expect(movie.pathname).toBe('/3/discover/movie');
 expect(Object.fromEntries(movie.searchParams)).toMatchObject({language:'ar-SA',with_genres:'18',primary_release_year:'2020',page:'2',sort_by:'primary_release_date.desc',include_adult:'false','vote_count.gte':'10'});
 expect(movie.searchParams.has('first_air_date_year')).toBe(false);
 await client.discover('series',{genre:18,year:2020,sort:'newest'});
 const series=new URL(String(fetcher.mock.calls[1]?.[0]));expect(series.pathname).toBe('/3/discover/tv');
 expect(Object.fromEntries(series.searchParams)).toMatchObject({first_air_date_year:'2020',sort_by:'first_air_date.desc',page:'1',language:'en-US'});expect(series.searchParams.has('primary_release_year')).toBe(false);
 await client.discover('movie',{sort:'rating'});expect(new URL(String(fetcher.mock.calls[2]?.[0])).searchParams.get('sort_by')).toBe('vote_average.desc');
 await client.discover('series');const defaults=new URL(String(fetcher.mock.calls[3]?.[0]));expect(defaults.searchParams.get('sort_by')).toBe('popularity.desc');expect(defaults.searchParams.has('with_genres')).toBe(false);expect(defaults.searchParams.has('first_air_date_year')).toBe(false);
 expect(JSON.stringify(await client.discover('movie',{genre:18,year:2020,page:2,sort:'newest'},'ar'))).not.toContain('private-discovery-key');expect(fetcher).toHaveBeenCalledTimes(4);
});

it('curates discovery pages, caps visible results at twenty and preserves pagination even when filtering removes a whole page',async()=>{
 const base={name:'Series',vote_count:100,genre_ids:[18],original_language:'en'};
 const client=new LibraryMetadata({apiKey:'key',fetch:async url=>Response.json({results:new URL(String(url)).searchParams.get('page')==='2'?[{...base,id:1,adult:true}]:[
  {...base,id:1,adult:true},{...base,id:2,vote_count:9},{...base,id:3,overview:'An erotic story'},
  {...base,id:4,original_language:'ja',genre_ids:[16]},{...base,id:5,origin_country:['CN'],genre_ids:[16]},
  ...Array.from({length:25},(_,i)=>({...base,id:i+6}))
 ],total_pages:3})});
 const first=await client.discover('series');expect(first.items.map(item=>item.tmdbId)).toEqual(Array.from({length:20},(_,i)=>i+6));expect(first.nextPage).toBe(2);
 expect(await client.discover('series',{page:2})).toEqual({items:[],nextPage:3});expect((await client.discover('series',{page:3})).nextPage).toBeUndefined();
});

it('stops discovery pagination at the supported page ceiling and shares concurrent cached loads',async()=>{
 const fetcher=vi.fn<typeof fetch>(async()=>{await new Promise(resolve=>setTimeout(resolve,5));return Response.json({results:[],total_pages:900});});
 const client=new LibraryMetadata({apiKey:'key',fetch:fetcher});
 const concurrent=await Promise.all(Array.from({length:8},()=>client.discover('movie',{page:499})));
 expect(concurrent.every(page=>page.nextPage===500)).toBe(true);expect(fetcher).toHaveBeenCalledTimes(1);
 expect(await client.discover('movie',{page:500})).toEqual({items:[]});
});

it('rejects invalid discovery filters locally and sanitizes upstream failures without caching them as empty feeds',async()=>{
 const fetcher=vi.fn<typeof fetch>(),client=new LibraryMetadata({apiKey:'key',fetch:fetcher});
 for(const options of [{genre:0},{genre:1.5},{genre:Number.MAX_SAFE_INTEGER+1},{year:1899},{year:new Date().getUTCFullYear()+2},{year:2020.5},{page:0},{page:501},{page:1.5}]){
  await expect(client.discover('movie',options)).rejects.toThrow('Choose valid browse filters');
 }
 await expect(client.discover('movie',{},'fr')).rejects.toThrow('Choose valid browse filters');expect(fetcher).not.toHaveBeenCalled();
 await expect(new LibraryMetadata({}).discover('movie')).rejects.toThrow('not configured');
 let attempt=0;const retryClient=new LibraryMetadata({accessToken:'private-token',fetch:async()=>{if(attempt++===0)throw Error('Authorization Bearer private-token');return Response.json({results:[],total_pages:0});}});
 await expect(retryClient.discover('movie')).rejects.toThrow(/^Browse unavailable; try again later$/);expect(await retryClient.discover('movie')).toEqual({items:[]});expect(attempt).toBe(2);
});


it('projects title-detail tagline, counts and cast portraits without leaking raw provider fields',async()=>{
 const client=new LibraryMetadata({apiKey:'private-key',fetch:async()=>Response.json({id:95350,name:'Series',tagline:'A real tagline',status:'Returning Series',number_of_seasons:3,number_of_episodes:24,credits:{cast:[
  {id:1,name:'Actor',character:'Lead',profile_path:'/portrait.jpg',private_api_key:'private-key'},
  {id:2,name:'Actor without portrait',profile_path:'https://untrusted.example/p.jpg'},
  {id:-1,name:'Invalid actor'},...Array.from({length:20},(_,i)=>({id:i+3,name:'Actor '+i}))
 ]}})});
 const media=await client.byTMDB('series',95350);
 expect(media).toMatchObject({tagline:'A real tagline',status:'Returning Series',seasonCount:3,episodeCount:24});
 expect(media?.castMembers).toHaveLength(12);
 expect(media?.castMembers?.[0]).toEqual({id:1,name:'Actor',character:'Lead',photo:'https://image.tmdb.org/t/p/w185/portrait.jpg'});
 expect(media?.castMembers?.[1]).toEqual({id:2,name:'Actor without portrait'});
 expect(JSON.stringify(media)).not.toMatch(/private-key|untrusted|private_api_key/);
});

it('serves cached landing artwork from weekly TMDB trending without exposing credentials or unsafe entries', async () => {
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    expect(new URL(String(url)).pathname).toBe('/3/trending/all/week');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer landing-test-token');
    if (new URL(String(url)).searchParams.get('page') === '2') return Response.json({results:[{media_type:'movie',title:'Movie again',poster_path:'/movie.jpg',vote_count:20},{media_type:'movie',title:'Next movie',poster_path:'/next.jpg',vote_count:20}]});
    return Response.json({results:[
      {media_type:'movie',title:'Movie',poster_path:'/movie.jpg',vote_count:20},
      {media_type:'tv',name:'Series',poster_path:'/series.jpg',vote_count:20},
      {media_type:'movie',title:'Adult',adult:true,poster_path:'/adult.jpg',vote_count:20},
      {media_type:'person',name:'Person',poster_path:'/person.jpg',vote_count:20},
      {media_type:'movie',title:'No poster',vote_count:20},
      {media_type:'movie',title:'Invalid poster',poster_path:'https://example.com/image.jpg',vote_count:20},
    ]});
  });
  const client = new LibraryMetadata({accessToken:'landing-test-token',fetch:fetcher});
  const posters = await client.trendingPosters();
  expect(posters).toEqual([
    {title:'Movie',poster:'https://image.tmdb.org/t/p/w342/movie.jpg'},
    {title:'Series',poster:'https://image.tmdb.org/t/p/w342/series.jpg'},
    {title:'Next movie',poster:'https://image.tmdb.org/t/p/w342/next.jpg'},
  ]);
  expect(JSON.stringify(posters)).not.toContain('landing-test-token');
  expect(await client.trendingPosters()).toEqual(posters);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(await new LibraryMetadata({}).trendingPosters()).toEqual([]);
});

it('keeps mainstream plot descriptions and unreleased movies visible in direct title searches', async () => {
  const fetcher=vi.fn<typeof fetch>(async url=>{
    const u=new URL(String(url));expect(u.searchParams.get('include_adult')).toBe('false');
    return Response.json({results:u.searchParams.get('query')?.startsWith('sons')?[
      {id:1409,media_type:'tv',name:'Sons of Anarchy',overview:'An outlaw club is involved in pornography and arms trafficking.',adult:false,vote_count:3423},
      {id:3,media_type:'tv',name:'Adult result',adult:true,vote_count:100},
      {id:4,media_type:'person',name:'Person',adult:false},
    ]:[{id:1003596,media_type:'movie',title:'Avengers: Doomsday',adult:false,vote_count:0}]});
  });
  const client=new LibraryMetadata({apiKey:'server-test-key',fetch:fetcher});
  expect((await client.search('sons of ana')).map(m=>m.tmdbId)).toEqual([1409]);
  expect((await client.search('Avengers Doomsday')).map(m=>m.tmdbId)).toEqual([1003596]);
});

it('shows unreleased, unrated titles in Upcoming while retaining adult and date checks',async()=>{
 const fetcher=vi.fn<typeof fetch>(async()=>Response.json({results:[
  {id:1,title:'Upcoming',release_date:'2099-01-01',vote_count:0},
  {id:2,title:'Already released',release_date:'2000-01-01',vote_count:20},
  {id:3,title:'Adult title',release_date:'2099-01-01',vote_count:0,adult:true}
 ],total_pages:1}));
 const client=new LibraryMetadata({apiKey:'key',fetch:fetcher});
 expect((await client.discover('movie',{sort:'upcoming'})).items.map(i=>i.tmdbId)).toEqual([1]);
 const url=new URL(String(fetcher.mock.calls[0]?.[0]));expect(url.searchParams.get('primary_release_date.gte')).toBe(new Date().toISOString().slice(0,10));expect(url.searchParams.has('vote_count.gte')).toBe(false);
});
it('uses the Critically Acclaimed preset for movies without fetching a TV catalog',async()=>{
 const fetcher=vi.fn<typeof fetch>(async()=>Response.json({results:[{id:1,title:'Acclaimed movie',vote_count:800,vote_average:8.5}],total_pages:2}));
 const client=new LibraryMetadata({apiKey:'key',fetch:fetcher});
 expect(await client.discover('movie',{sort:'acclaimed'})).toMatchObject({items:[{type:'movie',tmdbId:1}],nextPage:2});
 const url=new URL(String(fetcher.mock.calls[0]?.[0]));
 expect(url.pathname).toBe('/3/discover/movie');
 expect(url.searchParams.get('sort_by')).toBe('vote_average.desc');
 expect(url.searchParams.get('vote_average.gte')).toBe('8');
 expect(url.searchParams.get('vote_count.gte')).toBe('500');
 expect(await client.discover('series',{sort:'acclaimed'})).toEqual({items:[]});
 expect(fetcher).toHaveBeenCalledTimes(1);
});
it('discovers streaming series premiered in the past sixty days including unrated premieres',async()=>{
 const fetcher=vi.fn<typeof fetch>(async()=>Response.json({results:[
  {id:1,name:'New streaming series',vote_count:0},
  {id:2,name:'Adult series',vote_count:0,adult:true}
 ],total_pages:1}));
 const client=new LibraryMetadata({apiKey:'key',fetch:fetcher});
 expect((await client.discover('series',{sort:'streaming'},'ar')).items).toMatchObject([{type:'series',tmdbId:1}]);
 const url=new URL(String(fetcher.mock.calls[0]?.[0]));
 expect(url.pathname).toBe('/3/discover/tv');
 expect(url.searchParams.get('first_air_date.gte')).toBe(new Date(Date.parse(new Date().toISOString().slice(0,10))-60*86400000).toISOString().slice(0,10));
 expect(url.searchParams.get('first_air_date.lte')).toBe(new Date().toISOString().slice(0,10));
 expect(url.searchParams.get('watch_region')).toBe('US');
 expect(url.searchParams.get('with_watch_monetization_types')).toBe('flatrate');
 expect(url.searchParams.get('vote_count.gte')).toBe('0');
 expect(url.searchParams.get('language')).toBe('ar-SA');
 expect(await client.discover('movie',{sort:'streaming'})).toEqual({items:[]});
 expect(fetcher).toHaveBeenCalledTimes(1);
});
it('offers Anime separately and uses the TV on-the-air endpoint only for Airing now',async()=>{
 const fetcher=vi.fn<typeof fetch>(async()=>Response.json({results:[
  {id:1,name:'Anime',genre_ids:[16],original_language:'ja',vote_count:20},
  {id:2,name:'Live action',genre_ids:[18],original_language:'ja',vote_count:20},
  {id:3,name:'Western animation',genre_ids:[16],original_language:'en',vote_count:20}
 ],total_pages:1}));
 const client=new LibraryMetadata({apiKey:'key',fetch:fetcher});
 expect((await client.discover('series',{sort:'anime'})).items.map(i=>i.tmdbId)).toEqual([1]);
 const anime=new URL(String(fetcher.mock.calls[0]?.[0]));expect(anime.searchParams.get('with_genres')).toBe('16');expect(anime.searchParams.get('with_original_language')).toBe('ja');
 expect((await client.discover('series',{sort:'airing'})).items.map(i=>i.tmdbId)).toEqual([2,3]);
 expect(new URL(String(fetcher.mock.calls[1]?.[0])).pathname).toBe('/3/tv/on_the_air');
 expect(await client.discover('movie',{sort:'airing'})).toEqual({items:[]});expect(fetcher).toHaveBeenCalledTimes(2);
});
it('keeps default trending at six and returns twelve for expanded shelves without mixing caches',async()=>{
 const fetcher=vi.fn<typeof fetch>(async()=>Response.json({results:Array.from({length:16},(_,i)=>({id:i+1,title:'Movie '+i,vote_count:20}))}));
 const client=new LibraryMetadata({apiKey:'key',fetch:fetcher});
 expect(await client.trending('movie')).toHaveLength(6);expect(await client.trending('movie','en',12)).toHaveLength(12);expect(await client.trending('movie')).toHaveLength(6);expect(fetcher).toHaveBeenCalledTimes(2);
});
