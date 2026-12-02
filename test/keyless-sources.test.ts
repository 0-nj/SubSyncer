import { afterEach,describe,it,expect,vi } from 'vitest';
import { ProviderHub } from '../src/providers.js';
import { loadConfig } from '../src/config.js';
import { episodeLinks, nameSimilarity, tvsubtitlesSearch, tvsubtitlesZipUrl } from '../src/tvsubtitles.js';
import { gestdownSearch } from '../src/gestdown.js';
import { anidbTarget, animetoshoSearch } from '../src/animetosho.js';
import { episodeRange, fileEpisode, runningNumber, runningNumbers } from '../src/anime-numbering.js';
function json(x:unknown){return new Response(JSON.stringify(x),{headers:{'content-type':'application/json'}});}
const meta=(name:string,tvdb?:number)=>json({meta:{name,...(tvdb?{tvdb_id:tvdb}:{})}});
const row=`<tr><td>1x01</td><td><a href="episode-203.html"><b>Pilot</b></a></td><td>13</td><td><nobr><a href="episode-203-en.html"><img src="images/flags/en.gif" width="18" height="12" alt="en" border=0></a>&nbsp;<a href="subtitle-14819.html"><img src="images/flags/ar.gif" width="18" height="12" alt="ar" border=0></a>&nbsp;<a href="subtitle-9.html"><img src="images/flags/gr.gif" alt="gr"></a></nobr></td></tr><tr><td>1x02</td><td><a href="subtitle-15000.html"><img src="images/flags/ar.gif"></a></td></tr>`;
describe('TVsubtitles',()=>{
 it('reads one episode row and resolves the download page script',async()=>{
  expect(episodeLinks(row,1,1)).toEqual([{href:'episode-203-en.html',flag:'en'},{href:'subtitle-14819.html',flag:'ar'},{href:'subtitle-9.html',flag:'gr'}]);
  expect(nameSimilarity('Prison Break','Prison Break')).toBe(1);expect(nameSimilarity('Prison Break','Breaking In')).toBeLessThan(0.5);
  const fetcher=(async()=>new Response("var s1= 'fil'\nvar s2= 'es/P'\nvar s3= 'ri'\nvar s4= 'son Break_1x01_ar.zip'")) as typeof fetch;
  expect(await tvsubtitlesZipUrl(fetcher,'14819')).toBe('https://www.tvsubtitles.net/files/Prison%20Break_1x01_ar.zip');
  await expect(tvsubtitlesZipUrl((async()=>new Response("var s1='../';var s2='x';var s3='y';var s4='.zip'")) as typeof fetch,'1')).rejects.toThrow();
 });
 it('finds the show by name and keeps only the asked languages',async()=>{
  const fetcher=(async(url:string|URL|Request)=>{const u=String(url);
   if(u.includes('cinemeta'))return meta('Prison Break',75340);
   if(u.endsWith('/search2.php'))return new Response('<a href="/tvshow-351.html">Men Behaving Badly (1992-1998)</a><a href="/tvshow-2.html">Prison Break (2005-2017)</a>');
   if(u.endsWith('/tvshow-2-1.html'))return new Response(row);
   if(u.endsWith('/episode-203-en.html'))return new Response('<a href="subtitle-11131.html">a</a><a href="subtitle-1165.html">b</a>');
   return new Response('',{status:404});}) as typeof fetch;
  const rows=await tvsubtitlesSearch(fetcher,'series','tt0455275','1','1',['ar']);
  expect(rows).toEqual([{id:'14819',language:'ar',release:'Prison Break S01E01',url:'https://www.tvsubtitles.net/download-14819.html'}]);
  expect((await tvsubtitlesSearch(fetcher,'series','tt0455275','1','1',['ar','en'])).map(r=>r.id)).toEqual(['11131','1165','14819']);
 });
});
describe('Gestdown',()=>{
 it('looks the show up by TVDB id and asks for each language by its English name',async()=>{
  const asked:string[]=[];
  const fetcher=(async(url:string|URL|Request)=>{const u=String(url);
   if(u.includes('cinemeta'))return meta('Severance',371980);
   if(u.endsWith('/shows/external/tvdb/371980'))return json({shows:[{id:'show-1'}]});
   asked.push(decodeURIComponent(u.split('/').pop()!));
   return json({matchingSubtitles:u.endsWith('/English')?[{subtitleId:'abc-1',version:'WEB.H264-NTB'}]:[]});}) as typeof fetch;
  const rows=await gestdownSearch(fetcher,'series','tt11280740','1','1',['ar','en']);
  expect(asked.sort()).toEqual(['Arabic','English']);
  expect(rows).toEqual([{id:'abc-1',language:'en',release:'WEB.H264-NTB',url:'https://api.gestdown.info/subtitles/download/abc-1'}]);
  expect(await gestdownSearch(fetcher,'movie','tt11280740',undefined,undefined,['ar'])).toEqual([]);
 });
});
describe('AnimeTosho',()=>{
 it('maps IMDb seasons to AniDB anime through the bundled anime-lists',()=>{
  expect(anidbTarget('series','tt22248376',2,10)).toEqual({aid:18886,kind:'episode',episode:10});
  expect(anidbTarget('series','tt0388629',23,3)).toEqual({aid:69,kind:'running'});   // One Piece: AniDB numbers it 1..N
  expect(anidbTarget('series','tt0000001',1,1)).toBeNull();
 });
 it('reads the Arabic track of the episode release, multi-sub releases first',async()=>{
  const details:string[]=[];
  const fetcher=(async(url:string|URL|Request)=>{const u=String(url);
   if(u.includes('cinemeta'))return meta('Frieren: Beyond Journey\'s End');
   if(u.includes('/v1/series/anidb/18886'))return json({data:{releases:[
    {id:1,metadata_fetched:true,title:'[SubsPlease] Sousou no Frieren S2 - 09 (1080p)'},
    {id:2,metadata_fetched:true,title:'[SubsPlease] Sousou no Frieren S2 - 10 (1080p)'},
    {id:3,metadata_fetched:true,title:'[Erai-raws] Sousou no Frieren 2nd Season - 10 [1080p CR WEB-DL AVC AAC][MultiSub][5A357DEE]'},
    {id:4,metadata_fetched:false,title:'[Erai-raws] Sousou no Frieren 2nd Season - 10 [720p][MultiSub]'},
   ]}});
   const id=new URL(u).searchParams.get('id')!;details.push(id);
   return json({files:[{attachments:[
    {id:id+'0',type:'subtitle',url:'https://storage.animetosho.net/attachments/1/'+id+'.xz',info:{language_code:'ara',format:'ASS'}},
    {id:id+'1',type:'subtitle',url:'https://storage.animetosho.net/attachments/1/'+id+'e.xz',info:{language_code:'eng',format:'ASS'}},
    {id:id+'2',type:'subtitle',url:'https://elsewhere.example/x.xz',info:{language_code:'ara'}},
   ]}]});}) as typeof fetch;
  const rows=await animetoshoSearch(fetcher,'series','tt22248376','2','10',['ar']);
  expect(details.sort()).toEqual(['2','3']);
  expect(rows.map(r=>[r.id,r.language])).toEqual([['30','ar'],['20','ar']]);
  expect(rows.every(r=>r.url.startsWith('https://storage.animetosho.net/'))).toBe(true);
 });
});
describe('long anime numbering',()=>{
 it('reads one episode or a range from release and file names',()=>{
  expect(fileEpisode('[Erai-raws] One Piece - 1120 [1080p][HEVC][Multiple Subtitle]')).toBe(1120);
  expect(fileEpisode('ONE.PIECE.S01E1120.1080p.NF.WEB-DL.AAC2.0.H.264-VARYG.mkv')).toBe(1120);
  expect(fileEpisode('[HatSubs] One Piece 1120 (WEB 1080p) [12431C24].mkv')).toBe(1120);
  expect(fileEpisode('[SubsPlease] Sousou no Frieren S2 - 09 (1080p)')).toBe(9);
  expect(fileEpisode('One Piece S01E1109-E1122 1080p CR WEB-DL')).toBeUndefined();
  expect(episodeRange('One Piece S01E1109-E1122 1080p CR WEB-DL')).toEqual({from:1109,to:1122});
  expect(episodeRange('[HatSubs] One Piece 1112-1122 (WEB 1080p)')).toEqual({from:1112,to:1122});
  expect(episodeRange('[Anime Time] One Piece (1108-1120) [1080p]')).toEqual({from:1108,to:1120});
  expect(episodeRange('Show 1920x1080 720-1080p')).toBeUndefined();
 });
 it('counts the episodes of earlier seasons',()=>{
  expect(runningNumber({1:8,2:22,3:30},3,4)).toBe(34);
  expect(runningNumber({1:8,3:30},3,4)).toBeUndefined();               // a missing season cannot be counted
  expect(runningNumber({1:8,2:22},2,23)).toBeUndefined();              // past the end of the season
 });
 it('trusts the running number in the file name, else keeps each source answer',async()=>{
  const fetcher=(async(url:string|URL|Request)=>String(url).includes('cinemeta')?json({meta:{name:'One Piece',videos:[{season:1,episode:1},{season:1,episode:2},{season:2,episode:1},{season:0,episode:1}]}}):new Response('',{status:404})) as typeof fetch;
  expect(await runningNumbers(fetcher,'tt0388629',23,3,{filename:'One.Piece.S01E1157.1080p.mkv'})).toEqual([1157]);
  expect(await runningNumbers(fetcher,'tt0388629',18,2,{animeEpisode:748,filename:'One Piece - 747.mkv'})).toEqual([748]);   // kitsu:12:748 beats all
  expect(await runningNumbers(fetcher,'tt0388628',2,1,{filename:'One.Piece.S02E01.mkv'})).toEqual([3]);   // a seasonal name says nothing more
  expect(await runningNumbers(fetcher,'tt0388628',1,1120)).toEqual([1120]);                 // one-season numbering
  // another site's season cut: "S02E01" while the player asks S2E2 is no running number 1 (Hunter x Hunter BD vs Cinemeta)
  expect(await runningNumbers(fetcher,'tt0388628',2,2,{filename:'Hunter.x.Hunter.2011.S02E01.mkv'})).not.toContain(1);
  expect(await runningNumbers(fetcher,'tt0388628',2,1,{filename:'[Judas] Hunter x Hunter (2011) - 121.mkv'})).toEqual([121]);
 });
 it('takes the episode file out of a pack',async()=>{
  const fetcher=(async(url:string|URL|Request)=>{const u=String(url);
   if(u.includes('cinemeta'))return json({meta:{name:'One Piece',videos:[...Array.from({length:1100},(_,i)=>({season:1,episode:i+1})),...Array.from({length:30},(_,i)=>({season:2,episode:i+1}))]}});
   if(u.includes('/v1/series/anidb/69'))return json({data:{releases:[{id:7,status:'complete',title:'One Piece S01E1109-E1122 1080p CR WEB-DL DUAL-VARYG (Multi-Subs)'}]}});
   if(u.includes('?q='))return json([]);
   return json({files:[1119,1120].map(n=>({filename:'One Piece S01E'+n+' 1080p CR WEB-DL.mkv',attachments:[{id:'a'+n,type:'subtitle',url:'https://storage.animetosho.net/attachments/x/'+n+'.xz',info:{language_code:'ara'}}]}))});}) as typeof fetch;
  const rows=await animetoshoSearch(fetcher,'series','tt0388629','2','20',['ar']);
  expect(rows).toEqual([{id:'a1120',language:'ar',release:'One Piece S01E1120 1080p CR WEB-DL.mkv',url:'https://storage.animetosho.net/attachments/x/1120.xz'}]);
 });
});
describe('long anime on the key-based sources',()=>{
 afterEach(()=>vi.unstubAllEnvs());
 it('asks for S1E<running number> instead of the player season and episode',async()=>{
  vi.stubEnv('DISABLED_SOURCES','gestdown,tvsubtitles,animetosho,tsukihime,aninzb,thesubtitledb,moviesubtitles,subtitulamos,altyazidb');
  const asked:string[]=[];
  const sizes={1:8,2:22,3:17,4:13,5:9,6:22};
  const fetcher=(async(url:string|URL|Request)=>{const u=String(url);
   if(u.includes('cinemeta'))return json({meta:{name:'One Piece',videos:Object.entries(sizes).flatMap(([s,n])=>Array.from({length:n},(_,i)=>({season:Number(s),episode:i+1})))}});
   if(u.includes('api.subdl.com')){const q=new URL(u).searchParams;asked.push(q.get('imdb_id')+' S'+q.get('season_number')+'E'+q.get('episode_number'));}
   return json({subtitles:[]});}) as typeof fetch;
  const hub=new ProviderHub(fetcher);
  const c={...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example',LANG_PREF:'ar'}),subdlApiKey:'key'};
  await hub.search(c,'series','tt0131179:6:20');                                   // Detective Conan: Cinemeta's count
  await hub.search(c,'series','tt0388629:9:1',{filename:'One Piece - 089.mkv'});   // One Piece: the file's own number
  await hub.search(c,'series','tt0388629:18:2',{animeEpisode:748});                  // asked as kitsu:12:748
  await hub.search(c,'series','tt0903747:2:5');                                    // an ordinary show keeps its numbers
  expect(asked).toEqual(['tt0131179 S1E89','tt0388629 S1E89','tt0388629 S1E748','tt0903747 S2E5']);
 });
});

describe('TVDB absolute numbers',()=>{
 afterEach(()=>vi.unstubAllEnvs());
 it('trust TVDB\'s absolute number of Cinemeta\'s episode over counting seasons',async()=>{
  vi.stubEnv('TVDB_API_KEY','key');
  const fetcher=(async(url:string|URL|Request)=>String(url).includes('cinemeta')?json({meta:{name:'Show',videos:[{season:1,episode:1},{season:1,episode:2},{season:2,episode:1,tvdb_id:555}]}}):new Response('',{status:404})) as typeof fetch;
  const tvdbCalls:string[]=[];
  const realFetch=globalThis.fetch;
  globalThis.fetch=(async(url:string|URL|Request)=>{const u=String(url);tvdbCalls.push(u.replace('https://api4.thetvdb.com/v4/',''));
   if(u.endsWith('/login'))return json({data:{token:'t'}});
   if(u.endsWith('/episodes/555'))return json({data:{absoluteNumber:4}});
   return new Response('',{status:404});}) as typeof fetch;
  try{
   vi.resetModules();
   const { runningNumbers:fresh }=await import('../src/anime-numbering.js');
   expect(await fresh(fetcher,'tt0388627',2,1)).toEqual([4,3]);        // TVDB says 4 (a special counted in between), counting says 3
   expect(tvdbCalls).toContain('episodes/555');
  }finally{globalThis.fetch=realFetch;}
 });
});

import { tvsubtitlesBase, _resetTvsubtitlesTls } from '../src/tvsubtitles.js';
describe('TVsubtitles with an expired certificate (2026-11-28)',()=>{
 it('switches to http for a while and keeps working',async()=>{
  _resetTvsubtitlesTls();const asked:string[]=[];
  const fetcher=(async(url:string|URL|Request)=>{const u=String(url);asked.push(u);if(u.startsWith('https://www.tvsubtitles.net'))throw Object.assign(new Error('fetch failed'),{cause:{code:'CERT_HAS_EXPIRED'}});return new Response("var s1='files/';var s2='Show';var s3='_1x01_';var s4='ar.zip'");}) as typeof fetch;
  expect(await tvsubtitlesZipUrl(fetcher,'5')).toBe('http://www.tvsubtitles.net/files/Show_1x01_ar.zip');
  expect(asked[0]).toMatch(/^https:/);expect(asked[1]).toMatch(/^http:/);expect(tvsubtitlesBase()).toMatch(/^http:/);
  _resetTvsubtitlesTls();expect(tvsubtitlesBase()).toMatch(/^https:/);
 });
 it('another network error is not a certificate problem: no http',async()=>{
  _resetTvsubtitlesTls();
  const fetcher=(async()=>{throw new Error('ECONNRESET');}) as typeof fetch;
  await expect(tvsubtitlesZipUrl(fetcher,'5')).rejects.toThrow();expect(tvsubtitlesBase()).toMatch(/^https:/);
 });
});
