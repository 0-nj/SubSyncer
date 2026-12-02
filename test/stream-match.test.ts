import {describe,expect,it} from 'vitest';
import {normaliseTitle,likeness,titleMatches,matchTitle,mismatch,judge,type TitleInfo} from '../src/stream-match.js';
import {formatName,formatDescription} from '../src/stream-format.js';
import {normalisedScores} from '../src/stream-rank.js';

describe('title matching (AIOStreams-like, 0.85)',()=>{
 it('normalises names',()=>{
  expect(normaliseTitle('Amélie & Nino: Part 2')).toBe('amelieandninopart2');
  expect(normaliseTitle('Spider-Man: No Way Home')).toBe('spidermannowayhome');
 });
 it('keeps the title and its other names, drops other films',()=>{
  const titles=['The Batman','Batman','El Batman','ذا باتمان'];
  expect(titleMatches('The Batman',titles)).toBe(true);
  expect(titleMatches('The.Batman',titles)).toBe(true);
  expect(titleMatches('Batman Begins',titles)).toBe(false);
  expect(titleMatches('The Dark Knight',titles)).toBe(false);
  expect(titleMatches(undefined,titles)).toBe(false);
  expect(titleMatches('Batman aka The Batman',['The Batman'])).toBe(true);
  expect(likeness('thebatman','thebatmen')).toBeGreaterThanOrEqual(0.85);
  expect(likeness('batman','thebatman')).toBeLessThan(0.85);
 });
});

describe('ranking shown on the row',()=>{
 it('score share like nSeScore, tiers like rseMatched',()=>{
  expect(normalisedScores([8000,4000,-500])).toEqual([100,50,0]);
  expect(normalisedScores([-5,-1])).toEqual([undefined,undefined]);
  const f={visualTags:[],audioTags:[],audioChannels:[],languages:['English'],subtitles:[],subtitleTracks:[],resolution:'2160p',quality:'BluRay REMUX',nSeScore:87,rseMatched:['Remux T1','4K']};
  expect(formatName(f)).toMatch(/· 87%$/);
  expect(formatName({...f,nSeScore:4})).not.toMatch(/%/);
  expect(formatDescription(f,{},'🇸🇦 ✗','SubSyncer').split('\n').at(-1)).toContain('· ᴛ1');
  expect(formatDescription({...f,rseMatched:['HD Bluray T2']},{},'🇸🇦 ✗','SubSyncer')).not.toContain('ᴛ2');
 });
});

describe('matching set like the AIOStreams screenshots',()=>{
 const N=(...t:string[])=>t.map(title=>({title}));
 const film:TitleInfo={titles:N('The Batman','Batman'),year:2022,seasons:[]};
 const movie={imdb:'tt1877830',type:'movie' as const};
 it('exact title (similarity 1), parts and country tags',()=>{
  expect(matchTitle('The Batman',film.titles).matched).toBe(true);
  expect(matchTitle('The Batmen',film.titles).matched).toBe(false);
  expect(matchTitle('Batman Begins',film.titles).matched).toBe(false);
  expect(matchTitle('The Batman / El Batman',film.titles).matched).toBe(true);
  expect(matchTitle('Batman aka The Batman',N('The Batman')).matched).toBe(true);
  expect(matchTitle('The Office US',N('The Office'),'The.Office.US.S01E01.mkv')).toEqual({matched:true,country:'US'});
  expect(matchTitle('The Office',N('The Office (US)','The Office US'),'The.Office.US.S01E01.mkv').matched).toBe(true);
 });
 it('films: year within 1, a year is required, no episodes, same IMDb id',()=>{
  expect(mismatch({title:'The Batman',year:'2022'},film,movie)).toBeNull();
  expect(mismatch({title:'The Batman',year:'2021'},film,movie)).toBeNull();
  expect(mismatch({title:'The Batman',year:'2004'},film,movie)).toBe('year');
  expect(mismatch({title:'The Batman'},film,movie)).toBe('year');
  expect(mismatch({title:'Batman Begins',year:'2005'},film,movie)).toBe('title');
  expect(mismatch({title:'The Batman',year:'2022',seasons:[1],episodes:[3]},film,movie)).toBe('episode');
  expect(mismatch({title:'The Batman',year:'2022',filename:'The.Batman.2022.tt0372784.mkv'},film,movie)).toBe('id');
  expect(mismatch({title:'The Batman',year:'2022',filename:'The.Batman.2022.tt1877830.mkv'},film,movie)).toBeNull();
 });
 const show:TitleInfo={id:1,titles:N('Jujutsu Kaisen'),year:2020,yearEnd:2023,releaseYears:[2020,2023],seasons:[{n:1,count:24},{n:2,count:23}]};
 const ep={imdb:'tt12343534',type:'series' as const,season:2,episode:1};
 it('series: season and episode, packs, absolute numbers, aired years, no year needed',()=>{
  expect(mismatch({title:'Jujutsu Kaisen',seasons:[2],episodes:[1]},show,ep)).toBeNull();
  expect(mismatch({title:'Jujutsu Kaisen',seasons:[2]},show,ep)).toBeNull();
  expect(mismatch({title:'Jujutsu Kaisen'},show,ep)).toBeNull();
  expect(mismatch({title:'Jujutsu Kaisen',seasons:[1,2,3]},show,ep)).toBeNull();
  expect(mismatch({title:'Jujutsu Kaisen',seasons:[1],episodes:[1]},show,ep)).toBe('episode');
  expect(mismatch({title:'Jujutsu Kaisen',seasons:[2],episodes:[5]},show,ep)).toBe('episode');
  expect(mismatch({title:'Jujutsu Kaisen',episodes:[25]},show,ep)).toBeNull();
  expect(mismatch({title:'Jujutsu Kaisen',seasons:[2],episodes:[1,2,3]},show,ep)).toBeNull();
  expect(mismatch({title:'Jujutsu Kaisen',year:'2023',seasons:[2],episodes:[1]},show,ep)).toBeNull();
  expect(mismatch({title:'Jujutsu Kaisen',year:'2015',seasons:[2],episodes:[1]},show,ep)).toBe('year');
 });
 it('ambiguous same-name series: discard unless year, country or episode name confirms',()=>{
  const us:TitleInfo={id:2316,titles:N('The Office'),year:2005,yearEnd:2013,releaseYears:[2005,2006,2007,2008,2009,2010,2011,2012,2013],seasons:[{n:1,count:6},{n:2,count:22}],country:'US',conflicts:[{year:2001}]};
  const req={imdb:'tt0386676',type:'series' as const,season:2,episode:1,episodeTitles:[{title:'The Dundies',lang:'en'}]};
  expect(mismatch({title:'The Office',seasons:[2],episodes:[1]},us,req)).toBe('ambiguous');
  expect(mismatch({title:'The Office',seasons:[2],episodes:[1],country:'US'},us,req)).toBeNull();
  expect(mismatch({title:'The Office',seasons:[2],episodes:[1],country:'UK'},us,req)).toBe('title');
  expect(mismatch({title:'The Office',year:'2005',seasons:[2],episodes:[1]},us,req)).toBeNull();
  expect(mismatch({title:'The Office',seasons:[2],episodes:[1],episodeTitle:'The Dundies'},us,req)).toBeNull();
  expect(mismatch({title:'The Office',seasons:[2],episodes:[1],episodeTitle:'Work Experience',country:'US',languages:['English']},us,req)).toBe('episodeTitle');
  const uk:TitleInfo={...us,year:2001,country:'UK',conflicts:[{year:2005}]};
  expect(mismatch({title:'The Office',seasons:[2],episodes:[1]},uk,{...req,episodeTitles:[]})).toBeNull();
 });
 it('language inference from the matched name; not English, not Japanese for anime',()=>{
  const t:TitleInfo={titles:[{title:'Squid Game',lang:'en'},{title:'오징어 게임',lang:'ko'}],seasons:[]};
  const r={type:'series' as const};
  expect(judge({title:'오징어 게임',languages:[]},t,r).language).toBe('Korean');
  expect(judge({title:'Squid Game',languages:[]},t,r).language).toBeUndefined();
  expect(judge({title:'오징어 게임',languages:['English']},t,r).language).toBeUndefined();
  const a:TitleInfo={titles:[{title:'呪術廻戦',lang:'ja'}],seasons:[]};
  expect(judge({title:'呪術廻戦',languages:[]},a,{...r,isAnime:true}).language).toBeUndefined();
 });
 it('without TMDB only the IMDb id and episode checks apply',()=>{
  expect(mismatch({title:'Anything'},null,movie)).toBeNull();
  expect(mismatch({title:'X',seasons:[3],episodes:[1]},null,ep)).toBe('episode');
 });
});
