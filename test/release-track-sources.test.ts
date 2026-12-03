import { describe,it,expect } from 'vitest';
import { tsukihimeSearch, tsukihimeTrackUrl } from '../src/tsukihime.js';
import { aninzbSearch, aninzbTrackLanguage } from '../src/aninzb.js';
import { thesubtitledbSearch, thesubtitledbPaths, dropWrongLength } from '../src/thesubtitledb.js';
function json(x:unknown){return new Response(JSON.stringify(x),{headers:{'content-type':'application/json'}});}
// Frieren (tt22248376) S1 is AniDB 17617 in assets/anime-imdb-anidb.json
describe('TsukiHime',()=>{
 it('maps the track storage path like its archive does',()=>{
  expect(tsukihimeTrackUrl(1880107,true)).toBe('https://storage.tsukihime.org/tosho/attach/001CB02B/1880107.xz');
  expect(tsukihimeTrackUrl(255,false)).toBe('https://storage.tsukihime.org/attach/000000FF/255.xz');
 });
 it('opens releases holding a wanted language and keeps the video file\'s full tracks only',async()=>{
  const asked:string[]=[];
  const fetcher=(async(url:string|URL|Request)=>{const u=String(url);asked.push(u.replace('https://api.tsukihime.org/v1',''));
   if(u.endsWith('/animes/anidb/17617'))return json({id:19});
   if(u.includes('/animes/19/episodes/5'))return json({results:[
    {id:1,name:'[A] Frieren - 05 [1080p]',sublangs:['en'],animetosho:true},
    {id:2,name:'[B] Frieren S01E05 Multi',sublangs:['en','ar'],animetosho:true},
    {id:3,name:'[C] Frieren - 04',sublangs:['ar'],animetosho:false}]});
   if(u.endsWith('/torrents/2'))return json({animetosho:true,files:[{filename:'note.txt'},{filename:'[B] Frieren S01E05.mkv',attachments:[
    {id:10,type:1,info:{codec:'SRT',lang:'ar',name:'Arabic (CR)'}},
    {id:11,type:1,info:{codec:'ASS',lang:'en',name:'Signs & Songs'}},
    {id:12,type:1,info:{codec:'ASS',lang:'ar',name:'Arabic',forced:1}},
    {id:13,type:0,info:{name:'font.ttf'}}]}]});
   if(u.endsWith('/torrents/3'))return json({files:[{filename:'[C] Frieren - 04.mkv',attachments:[{id:20,type:1,info:{codec:'ASS',lang:'ar'}}]}]});
   return new Response('',{status:404});}) as typeof fetch;
  const rows=await tsukihimeSearch(fetcher,'series','tt22248376','1','5',['ar']);
  expect(rows).toEqual([{id:'t10',language:'ar',release:'[B] Frieren S01E05',url:'https://storage.tsukihime.org/tosho/attach/0000000A/10.xz'}]);
  // a release without a wanted language is never opened
  expect(asked.some(p=>p==='/torrents/1')).toBe(false);
  expect(await tsukihimeSearch(fetcher,'series','tt0000001','1','5',['ar'])).toEqual([]);
 });
});
describe('aninzb',()=>{
 it('reads a track\'s language from its file name',()=>{
  expect(aninzbTrackLanguage('https://api.aninzb.moe/files/re/1/artifact/subtitles/%5BJ%5D%20X%20-%20S01E05.3.ara.ass')).toBe('ar');
  expect(aninzbTrackLanguage('https://api.aninzb.moe/files/re/1/x.mkv')).toBeUndefined();
 });
 it('asks by AniDB id, keeps that anime only and skips a language with two tracks',async()=>{
  const f=(n:string)=>'https://api.aninzb.moe/files/re/9/artifact/subtitles/'+n;
  const fetcher=(async(url:string|URL|Request)=>{const u=String(url);
   expect(u).toBe('https://api.aninzb.moe/?anidb=17617&episode=5&source=release');
   return json({items:[
    {anidb:17617,episode:5,filename:'[J] Frieren - S01E05',subtitles:[f('a.2.eng.ass'),f('a.3.ara.ass')]},
    {anidb:17617,episode:5,filename:'[K] Frieren - S01E05',subtitles:[f('b.2.ara.ass'),f('b.3.ara.ass')]},
    {anidb:20040,episode:5,filename:'[J] Kanotomo - S01E05',subtitles:[f('c.2.ara.ass')]},
    {anidb:17617,episode:5,filename:'[L] Frieren - S01E05',subtitles:['https://evil.example/d.2.ara.ass']}]});}) as typeof fetch;
  const rows=await aninzbSearch(fetcher,'series','tt22248376','1','5',['ar']);
  expect(rows).toEqual([{id:'re_9_artifact_subtitles_a.3.ara.ass',language:'ar',release:'[J] Frieren - S01E05',url:f('a.3.ara.ass')}]);
 });
});
describe('TheSubtitleDB',()=>{
 it('asks each language alone, keeps text formats of the episode and flags AI rows',async()=>{
  const asked:string[]=[];
  const fetcher=(async(url:string|URL|Request)=>{const u=new URL(String(url));asked.push(u.pathname+'?'+u.searchParams.get('lang'));
   if(u.searchParams.get('lang')!=='ar')return new Response('',{status:404});
   return json({subtitles:{items:[
    {id:1,language:'ar',format:'ass',release_name:' [Mugi] Frieren - 05 [CR]',season:1,episode:5},
    {id:2,language:'ar',format:'srt',release_name:'AI',ai_transcribed:true},
    {id:3,language:'ar',format:'sub',release_name:'MicroDVD'},
    {id:4,language:'ar',format:'srt',release_name:'other ep',season:1,episode:6}]}});}) as typeof fetch;
  const rows=await thesubtitledbSearch(fetcher,'series','tt22248376','1','5',['ar','pt-br']);
  expect(asked.sort()).toEqual(['/v1/by-imdb/tt22248376/season/1/episode/5?ar','/v1/by-imdb/tt22248376/season/1/episode/5?pb']);
  expect(rows).toEqual([
   {id:'1',language:'ar',release:'[Mugi] Frieren - 05 [CR]',url:'https://api.thesubtitledb.org/get/1'},
   {id:'2',language:'ar',release:'AI',url:'https://api.thesubtitledb.org/get/2',ai:true}]);
  expect(await thesubtitledbSearch(fetcher,'series','tt22248376',undefined,undefined,['ar'])).toEqual([]);
 });
});
describe('TheSubtitleDB lookups',()=>{
 it('asks by IMDb or TMDB id, and an anime also by its AniDB episode',()=>{
  expect(thesubtitledbPaths('series','tt0388629','22','15',{aid:69,n:1100}).map(p=>p.path)).toEqual(['/v1/by-imdb/tt0388629/season/22/episode/15','/v1/by-anidb/69/episode/1100']);
  expect(thesubtitledbPaths('movie','tmdb:496243',undefined,undefined).map(p=>p.path)).toEqual(['/v1/by-tmdb/movie/496243']);
  expect(thesubtitledbPaths('series','tmdb:1434','1','1').map(p=>p.path)).toEqual(['/v1/by-tmdb/tv/1434/season/1/episode/1']);
 });
 it('keeps anime-numbered rows and drops a row found twice',async()=>{
  const fetcher=(async(url:string|URL|Request)=>{const u=new URL(String(url));
   if(u.pathname.startsWith('/v1/by-anidb/'))return json({subtitles:{items:[{id:7,language:'ar',format:'srt',release_name:'One Piece - 1100',season:1,episode:1100},{id:8,language:'ar',format:'srt',release_name:'dup'}]}});
   return json({subtitles:{items:[{id:8,language:'ar',format:'srt',release_name:'dup',season:22,episode:15}]}});}) as typeof fetch;
  const rows=await thesubtitledbSearch(fetcher,'series','tt0388629','22','15',['ar'],{aid:69,n:1100});
  expect(rows.map(r=>r.id)).toEqual(['8','7']);
 });
});
describe('TheSubtitleDB wrong-length rows',()=>{
 it('drops a film and another episode filed under an hour-long episode, keeps rows with no length',()=>{
  // Breaking Bad S1E1 Arabic, 2026-12-01: The.Pretty.One.2013 (5407 s) and "01 - Live Free Or Die" (S5E1, 2525 s)
  const rows=[5407,2813,3442,2752,3393,3447,3386,3446,2525,3432,3430,undefined].map((d,i)=>({id:String(i),...(d?{durationS:d}:{})}));
  expect(dropWrongLength(rows).map(r=>r.id)).toEqual(['1','2','3','4','5','6','7','9','10','11']);
  // fewer than 3 timed rows: nothing to judge by
  expect(dropWrongLength([{id:'a',durationS:100},{id:'b',durationS:5000}]).length).toBe(2);
 });
 it('the search drops them and returns rows without the length field',async()=>{
  const fetcher=(async()=>json({subtitles:{items:[5407,3442,3393,3447,2525].map((d,i)=>({id:i+1,language:'ar',format:'srt',release_name:'r'+i,duration_s:d}))}})) as typeof fetch;
  const rows=await thesubtitledbSearch(fetcher,'series','tt0903747','1','1',['ar']);
  expect(rows).toEqual([2,3,4].map(id=>({id:String(id),language:'ar',release:'r'+(id-1),url:'https://api.thesubtitledb.org/get/'+id})));
 });
});
describe('tracks out of the played file',()=>{
 it('knows the played file by name (punctuation aside) and size, or CRC when no size is given',async()=>{
  const {sameVideoFile}=await import('../src/public-sources.js');
  const name='[Moxie] One Piece - 892 (BD Remux 1080p AAC FLAC) [681E12E6].mkv';
  expect(sameVideoFile(name,5_000_000,{filename:'_Moxie_One_Piece_-_892_BD_Remux_1080p_AAC_FLAC_681E12E6_.mkv',videoSize:5_000_000})).toBe(true);
  expect(sameVideoFile(name,5_000_001,{filename:name,videoSize:5_000_000})).toBe(false);
  expect(sameVideoFile(name,undefined,{filename:name})).toBe(true);
  expect(sameVideoFile('[A] Frieren - 05.mkv',undefined,{filename:'[A] Frieren - 05.mkv'})).toBe(false);
  expect(sameVideoFile(name,5_000_000,{filename:'[Other] One Piece - 892.mkv',videoSize:5_000_000})).toBe(false);
  expect(sameVideoFile(name,5_000_000,{videoSize:5_000_000})).toBe(false);
 });
 it('marks TsukiHime tracks of the played file, and the provider row counts as an exact file match',async()=>{
  const fetcher=(async(url:string|URL|Request)=>{const u=String(url);
   if(u.endsWith('/animes/anidb/17617'))return json({id:19});
   if(u.includes('/animes/19/episodes/6'))return json({results:[{id:7,name:'[B] Frieren S01E06 [ABCDEF12]',sublangs:['en'],animetosho:true}]});
   if(u.endsWith('/torrents/7'))return json({animetosho:true,files:[{filename:'[B] Frieren S01E06 [ABCDEF12].mkv',size:900,attachments:[{id:11,type:1,info:{codec:'ASS',lang:'en',name:'English'}}]}]});
   return new Response('',{status:404});}) as typeof fetch;
  expect((await tsukihimeSearch(fetcher,'series','tt22248376','1','6',['en'],{filename:'[B] Frieren S01E06 [ABCDEF12].mkv',videoSize:900}))[0]?.sameFile).toBe(true);
  expect((await tsukihimeSearch(fetcher,'series','tt22248376','1','6',['en'],{filename:'[B] Frieren S01E06 [ABCDEF12].mkv',videoSize:901}))[0]?.sameFile).toBeUndefined();
  const {hasHashMatch}=await import('../src/score/score.js');
  const row={id:'tsukihime:t11',url:'https://x.invalid/a.srt',lang:'en',origin:'first-party' as const,moviehash:true};
  expect(hasHashMatch(row,{videoHash:'0123456789abcdef'})).toBe(true);
 });
});
