import { describe, it, expect, vi, afterEach } from 'vitest';
import { anilistToImdb, anidbToImdb, tvmazeToImdb, imdbPathFor } from '../src/upstream/kitsu.js';
const json=(x:unknown)=>new Response(JSON.stringify(x),{headers:{'content-type':'application/json'}});
afterEach(()=>vi.unstubAllGlobals());
// Kitsu's map for One Piece (kitsu:12) and Cinemeta's episodes with air days
function stub(){
  vi.stubGlobal('fetch',(async(url:string|URL|Request)=>{
    const u=String(url);
    if(u.includes('/meta/series/kitsu:12'))return json({meta:{imdb_id:'tt0388629',videos:[{id:'kitsu:12:1157',imdb_id:'tt0388629',imdbSeason:23,imdbEpisode:2},{id:'kitsu:12:5',imdb_id:'tt0388629',imdbSeason:1,imdbEpisode:5}]}});
    if(u.includes('api.tvmaze.com/shows/1505'))return json({externals:{imdb:'tt0388629'},_embedded:{episodes:[{season:2026,number:1,airdate:'2026-04-05'},{season:2026,number:2,airdate:'2026-04-12'}]}});
    if(u.includes('v3-cinemeta.strem.io/meta/series/tt0388629'))return json({meta:{name:'One Piece',videos:[{season:23,episode:1,released:'2026-04-05T00:00:00.000Z'},{season:23,episode:2,released:'2026-04-12T00:00:00.000Z'}]}});
    return new Response('',{status:404});
  }) as typeof fetch);
}
describe('AniList / AniDB / TVmaze ids → IMDb (2026-11-30)',()=>{
  it('AniList and AniDB go through the bundled Kitsu crosswalk',async()=>{
    stub();
    expect(await anilistToImdb('anilist:21:1157')).toBe('tt0388629:23:2');
    expect(await anidbToImdb('anidb:69:5')).toBe('tt0388629:1:5');
    expect(await anilistToImdb('anilist:999999999:1')).toBeNull();
  });
  it('TVmaze numbers One Piece seasons by year: the IMDb episode aired that day',async()=>{
    stub();
    expect(await tvmazeToImdb('tvmaze:1505:2026:2')).toBe('tt0388629:23:2');
  });
  it('the subtitle path keeps the type and the player extras',async()=>{
    stub();
    expect(await imdbPathFor('/subtitles/series/anilist:21:1157/filename=x.mkv.json')).toBe('/subtitles/series/tt0388629:23:2/filename=x.mkv.json');
    expect(await imdbPathFor('/subtitles/series/tvmaze%3A1505%3A2026%3A2.json')).toBe('/subtitles/series/tt0388629:23:2.json');
  });
});
