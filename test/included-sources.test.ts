import { describe,it,expect } from 'vitest';
import { validateUserConfig,applyUserConfig } from '../src/user-config.js';
import { loadConfig } from '../src/config.js';
import { INCLUDED_OPENSUBTITLES } from '../src/included-sources.js';
import { parseRelease } from '../src/parse/release.js';
import { scoreAll,rank,applyTimingScore } from '../src/score/score.js';
import type { Candidate } from '../src/types.js';

describe('personal install defaults',()=>{
 const base=loadConfig({PUBLIC_MODE:'true'});
 it('includes all four sources when omitted or explicitly switched off',()=>{
  for(const raw of [{},{communityToken:'',yify:false,subtitlecat:false,upstreams:[]}]) {
   const c=applyUserConfig(base,validateUserConfig(raw));
   expect(c).toMatchObject({communityToken:'shared',subtitlecat:true,maxResults:6});expect(c).not.toHaveProperty('yify');
   expect(c.upstreamBases).toEqual([INCLUDED_OPENSUBTITLES]);
  }
 });
 it('includes sources for existing saved configurations without disabling custom addons',()=>{
  const c=applyUserConfig(base,{upstreams:['https://custom.example'],language:'en',resultLocale:'en',maxResults:50});
  expect(c).toMatchObject({communityToken:'shared',subtitlecat:true,maxResults:6});expect(c).not.toHaveProperty('yify');
  expect(c.upstreamBases).toEqual([INCLUDED_OPENSUBTITLES,'https://custom.example']);
 });
 it('deduplicates the included manifest when pasted in additional addons',()=>{
  const c=validateUserConfig({upstreams:[INCLUDED_OPENSUBTITLES+'/manifest.json',INCLUDED_OPENSUBTITLES]});
  expect(c.upstreams).toEqual([INCLUDED_OPENSUBTITLES]);
 });
 it.each([2,4,6,8,10])('accepts the supported result limit %s',maxResults=>expect(validateUserConfig({maxResults}).maxResults).toBe(maxResults));
 it.each([0,1,5,3,12,15,20,25,50,-1,8.5,'8',null])('rejects unsupported result limit %s',maxResults=>expect(()=>validateUserConfig({maxResults})).toThrow('Maximum results'));
 it.each([{opensubtitlesApiKey:'key'},{opensubtitlesApiKey:'key',opensubtitlesUsername:'me'},{opensubtitlesUsername:'me',opensubtitlesPassword:'password'}])('requires the complete OpenSubtitles account',c=>expect(()=>validateUserConfig(c)).toThrow());
 it('accepts a complete OpenSubtitles account without inheriting operator credentials',()=>{
  expect(validateUserConfig({opensubtitlesApiKey:'key',opensubtitlesUsername:'me',opensubtitlesPassword:'password'})).toMatchObject({opensubtitlesApiKey:'key',opensubtitlesUsername:'me',opensubtitlesPassword:'password'});
 });
});

describe('additional release evidence',()=>{
 async function candidate(releaseText:string,hash?:string):Promise<Candidate> {
  return {raw:{id:releaseText,releaseName:releaseText,url:'https://example.com/sub.srt',lang:'en',moviehash:hash,origin:'first-party'},releaseText,parsed:await parseRelease(releaseText),score:0,reasons:[]};
 }
 it('normalizes equivalent video/audio codecs and streaming tags',async()=>{
  const a=await parseRelease('Movie.2024.2160p.AMZN.WEB-DL.H.265.DDP5.1.Extended-GROUP');
  const b=await parseRelease('Movie.2024.4K.Amazon.WEB-DL.HEVC.E-AC-3.Extended-GROUP');
  for(const r of [a,b])expect(r).toMatchObject({videoCodec:'hevc',audioCodec:'eac3',streamingService:'amazon',edition:'extended',resolution:'2160p'});
 });
 it('does not invent an episode from a movie year or underscore-delimited codec tags',async()=>{
  const r=await parseRelease('Movie_2024_2160p_AMZN_WEB-DL_HEVC_AAC2.0-GROUP');
  expect(r).toMatchObject({year:2024,audioCodec:'aac',source:'web',videoCodec:'hevc'});
  expect(r.episode).toBeUndefined();expect(r.season).toBeUndefined();
 });
 it('prefers matching audio, service and cut over otherwise equivalent mismatches',async()=>{
  const target=await parseRelease('Movie.2024.1080p.AMZN.WEB-DL.x265.DDP5.1.Extended');
  const matching=await candidate('Movie.2024.1080p.AMZN.WEB-DL.HEVC.EAC3.Extended');
  const mismatching=await candidate('Movie.2024.1080p.NF.WEB-DL.x265.AAC.Theatrical');
  expect(rank(scoreAll([mismatching,matching],target,{}))[0]?.raw.id).toBe(matching.raw.id);
 });
 it('does not penalize missing technical metadata',async()=>{
  const blank=await candidate('');
  expect(scoreAll([blank],await parseRelease('Movie.1080p.AMZN.x265.DDP5.1.Extended'),{})[0]?.score).toBe(0);
 });
 it('keeps an exact file match above combined metadata, episode identity and timing bonuses',async()=>{
  const name='[Group] Movie.S01E01.2024.1080p.AMZN.WEB-DL.x265.DDP5.1.Extended.Sound.Hashira.Tengen.Uzui';
  const target=await parseRelease(name);
  const complete={...await candidate(name),verification:{ok:true,status:200,agreement:1}};
  const exact=await candidate('Unrelated.720p.BluRay.x264.AAC.Theatrical','abc123');
  const result=rank(applyTimingScore(scoreAll([complete,exact],target,{videoHash:'abc123'},{preferSubbed:true,dropMismatches:true,episodeTitle:'Sound Hashira Tengen Uzui'})));
  expect(result[0]?.raw.id).toBe(exact.raw.id);
 });
});

