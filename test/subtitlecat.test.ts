import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SubtitleCatSource,subtitleCatCandidates,subtitleCatFiles,SUBTITLECAT_BASE } from '../src/subtitlecat.js';
import { ProviderHub } from '../src/providers.js';
import { loadConfig } from '../src/config.js';
import { applyUserConfig,validateUserConfig } from '../src/user-config.js';
import { buildLabel,buildRowLabel } from '../src/label/label.js';
import type { Candidate } from '../src/types.js';
// the new keyless sources would ask these tests' fetch mocks for every title
beforeEach(()=>vi.stubEnv('DISABLED_SOURCES','tsukihime,aninzb,thesubtitledb,moviesubtitles,subtitulamos,altyazidb'));afterEach(()=>vi.unstubAllEnvs());
const json=(x:unknown)=>new Response(JSON.stringify(x));
const srt='1\n00:00:15,000 --> 00:00:18,000\nمرحبا بالعالم\n';
const release='The.Shawshank.Redemption.1994.1080p.x264.YIFY';
const search=`<a href="subs/1634/${release}-eng.html">${release}-eng</a>`;
const detail=`<a href="/subs/1657/${release}-eng-ar.srt">Download</a><a href="/subs/1658/${release}-eng-en.srt">Download</a><a href="/translate.php?lang=ar">Translate</a>`;
const config=(extra:Record<string,unknown>={})=>({...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example',LANG_PREF:'ar'}),subtitlecat:true,...extra});
describe('Subtitle Cat release matching and URL constraints',()=>{
 it('filters unrelated titles and remake years before fetching details',()=>{
  const html='<a href="subs/1/Other.1994.html">Other.Movie.1994</a><a href="subs/2/The.Shawshank.Redemption.2024.html">The.Shawshank.Redemption.2024</a>'+search;
  expect(subtitleCatCandidates(html,{title:'The Shawshank Redemption',year:1994}).map(x=>x.url)).toEqual([SUBTITLECAT_BASE+'/subs/1634/'+release+'-eng.html']);
 });
 it('matches the explicit episode and excludes adjacent episodes and season packs',()=>{
  const html=['S01E01','S01E02','S02E02','S01.Complete'].map((episode,i)=>`<a href="subs/${i+1}/Show.${episode}.html">Game.of.Thrones.${episode}.1080p</a>`).join('');
  expect(subtitleCatCandidates(html,{title:'Game of Thrones',season:1,episode:2}).map(x=>x.release)).toEqual(['Game.of.Thrones.S01E02.1080p']);
 });
 it('rejects other episode download links on a matching detail page',()=>{
  const html=['S01E01','S01E02','S02E02','Unknown'].map(episode=>`<a href="/subs/2/The.Crow.Girl.${episode}-eng-ar.srt">Download</a>`).join('');
  const files=subtitleCatFiles(html,'ar','The.Crow.Girl.S01E02.1080p');
  expect(files).toHaveLength(1);expect(files[0]!.url).toContain('S01E02');
 });
 it('reads only existing Arabic SRT links, with entity decoding, spaces and deduplication',()=>{
  const url='/subs/2/A &amp; B-eng-ar.srt';
  const html=`<a href="${url}">Download</a><a href='${url}'>Duplicate</a><a href="/subs/2/Movie-eng-ara.srt">Arabic alias</a><a href="/subs/2/Movie-eng-en.srt">English</a><a href="/subs/2/Movie-orig.srt">Original</a><button data-lang="ar">Translate</button>`;
  const results=subtitleCatFiles(html,'arabic',release);expect(results).toHaveLength(2);expect(results.every(s=>s.language==='ar')).toBe(true);expect(results[0]?.url).toBe(SUBTITLECAT_BASE+'/subs/2/A%20&%20B-eng-ar.srt');
 });
 it.each(['https://evil.example/subs/1/Movie-ar.srt','//evil.example/subs/1/Movie-ar.srt','http://127.0.0.1/subs/1/Movie-ar.srt','/subs/1/Movie-ar.srt?translate=true','/subs/1/Movie-ar.srt#translate','/subs/1/a%2Fb-ar.srt','/subs/1/a%00-ar.srt'])('rejects invalid destinations: %s',url=>{
  expect(subtitleCatFiles(`<a href="${url}">Download</a>`,'ar',release)).toEqual([]);
 });
 it('bounds matching detail pages rather than querying every search result',()=>{
  const html=Array.from({length:20},(_,i)=>`<a href="subs/${i+1}/Movie.html">Movie.1994.1080p.${i}</a>`).join('');expect(subtitleCatCandidates(html,{title:'Movie',year:1994})).toHaveLength(6);
 });
});
describe('Subtitle Cat provider integration',()=>{
 it.each(['ar','ara','arabic'])('skips setup checks and proxies existing Arabic subtitles for %s',async language=>{
  const requests:string[]=[];let metadata=0;
  const hub=new ProviderHub((async(url,init)=>{
   const u=String(url);requests.push(u);
   if(u.includes('cinemeta')){metadata++;return json({meta:{name:'The Shawshank Redemption',releaseInfo:'1994'}});}
   if(u.includes('index.php')){expect(new URL(u).searchParams.get('search')).toBe('The Shawshank Redemption 1994');return new Response(search);}
   expect(new Headers(init?.headers).get('Referer')).toBe(SUBTITLECAT_BASE+'/');return new Response(u.endsWith('.srt')?srt:detail);
  }) as typeof fetch);
  const c=config({language});expect(await hub.validate(c)).toEqual([]);expect(requests).toEqual([]);
  const out=await hub.search(c,'movie','tt0111161');expect(out.errors).toEqual([]);expect(out.subtitles).toHaveLength(1);const subtitle=out.subtitles[0]!;
  expect(subtitle.lang).toBe('ar');expect(subtitle.upstream).toBe('subtitlecat');expect(subtitle.releaseName).toBe(release+'-eng');expect(subtitle.machineTranslated).not.toBe(true);expect(subtitle.moviehash).toBeUndefined();
  expect(subtitle.url).toMatch(/^https:\/\/subs.example\/file\/[A-Za-z0-9_-]{32}\.srt$/);
  const token=new URL(subtitle.url).pathname.split('/')[2]!.replace('.srt','');expect(await hub.download(token)).toContain('مرحبا');expect(metadata).toBe(1);expect(requests.some(url=>url.includes('translate.php'))).toBe(false);
 });
 it('searches series by title and SxxExx, and filters the wrong episode',async()=>{
  let query='';const source=new SubtitleCatSource((async(url)=>{
   const u=String(url);if(u.includes('cinemeta'))return json({meta:{name:'Game of Thrones',releaseInfo:'2011–2019'}});
   if(u.includes('index.php')){query=new URL(u).searchParams.get('search')!;return new Response('<a href="subs/1/GoT.S01E01.html">Game.of.Thrones.S01E01.1080p</a><a href="subs/2/GoT.S01E02.html">Game.of.Thrones.S01E02.1080p</a>');}
   expect(u).toContain('S01E02.html');return new Response('<a href="/subs/3/GoT.S01E02-eng-ar.srt">Download</a>');
  }) as typeof fetch);
  const results=await source.search('series','tt0944947:1:2','ar');expect(query).toBe('Game of Thrones S01E02');expect(results).toHaveLength(1);expect(results[0]?.release).toContain('S01E02');
  expect(await source.search('series','tt0944947','ar')).toEqual([]);expect(await source.search('movie','kitsu:123','ar')).toEqual([]);
 });
 it('does not search without a reliable metadata identity and isolates failure from other providers',async()=>{
  let broadSearch=false;
  const hub=new ProviderHub((async(url)=>{const u=String(url);if(u.includes('cinemeta'))return json({meta:{}});if(u.includes('subtitlecat'))broadSearch=true;return json([{id:'w',language:'ar',url:'https://cdn.example/a.srt'}]);}) as typeof fetch);
  const out=await hub.search(config({wyzieApiKey:'valid'}),'movie','tt0111161');expect(broadSearch).toBe(false);expect(out.subtitles).toHaveLength(1);expect(out.errors).toContain('Subtitle Cat unavailable right now; try again later');
 });
 it('does not download Subtitle Cat samples during setup validation',async()=>{
  let requests=0;
  const hub=new ProviderHub((async(url)=>{requests++;const u=String(url);return u.includes('cinemeta')?json({meta:{name:'The Shawshank Redemption',releaseInfo:'1994'}}):new Response(u.includes('index.php')?search:u.endsWith('.srt')?'<html>Unavailable</html>':detail);}) as typeof fetch);
  expect(await hub.validate(config())).toEqual([]);expect(requests).toBe(0);
 });
 it('includes the source in every private user install',()=>{
  const base={...loadConfig({PUBLIC_MODE:'true'}),subtitlecat:true};const user=validateUserConfig({wyzieApiKey:'valid',subtitlecat:false});expect(applyUserConfig(base,user).subtitlecat).toBe(true);expect(validateUserConfig({subtitlecat:false}).subtitlecat).toBe(true);expect(()=>validateUserConfig({subtitlecat:'true'})).toThrow('Invalid Subtitle Cat');
 });
 it('labels machine translations in English and Arabic without claiming a verified match',()=>{
  const c:Candidate={raw:{id:'cat:1',lang:'ar',url:'https://subs.example/a.srt',machineTranslated:true,upstream:'subtitlecat'},parsed:{parser:'none',confidence:0,sdh:false,dub:false},releaseText:release,score:1,reasons:[]};
  expect(buildLabel(c,0,1)).toContain('machine translated');expect(buildLabel(c,0,1,'ar')).toContain('ترجمة آلية');expect(buildRowLabel(c,0,1,'ar')).toContain('ترجمة آلية');expect(buildLabel(c,0,1)).not.toContain('in sync');
 });
 it('shares a running search and reuses its results, so a stream-time warm-up is not repeated',async()=>{
  let searches=0;let release!:()=>void;const gate=new Promise<void>(r=>release=r);
  const source=new SubtitleCatSource((async(url)=>{const u=String(url);if(u.includes('cinemeta'))return json({meta:{name:'Digger',releaseInfo:'2026'}});
   if(u.includes('index.php')){searches++;await gate;return new Response('<a href="subs/1/Digger.2026.html">Digger 2026 1080p</a>');}
   return new Response('<a href="/subs/1/Digger.2026-ar.srt">Download</a>');}) as typeof fetch);
  const warm=source.search('movie','tt31450459','ar'),played=source.search('movie','tt31450459','ar');release();
  expect(await played).toHaveLength(1);expect(await warm).toEqual(await played);
  expect(await source.search('movie','tt31450459','ar')).toHaveLength(1);expect(searches).toBe(1);
 });
 it('forgets a failed search so the next request tries again',async()=>{
  let calls=0;const source=new SubtitleCatSource((async(url)=>{const u=String(url);if(u.includes('cinemeta'))return json({meta:{name:'Digger',releaseInfo:'2026'}});calls++;return new Response('',{status:calls===1?503:200});}) as typeof fetch);
  await expect(source.search('movie','tt31450459','ar')).rejects.toThrow();
  expect(await source.search('movie','tt31450459','ar')).toEqual([]);expect(calls).toBe(2);
 });
});

