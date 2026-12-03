import {describe,expect,it} from 'vitest';
import {streamFacts,hasEmbeddedArabic,arabicSubtitles,matchPercent,subtitleBadge,formatName,formatDescription,isWebDl,networkService,exactSize,shareBySize} from '../src/stream-format.js';

const aio={name:'x',description:'x',url:'https://tb.example/v.mkv',behaviorHints:{filename:'The.Batman.2022.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX.mkv',videoSize:23_400_000_000},
 streamData:{type:'debrid',size:23_400_000_000,addon:'Comet',library:false,service:{id:'torbox',cached:true},filename:'The.Batman.2022.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX.mkv',
  parsedFile:{title:'The Batman',year:'2022',resolution:'2160p',quality:'WEB-DL',encode:'HEVC',visualTags:['DV','HDR'],audioTags:['Atmos','DD+'],audioChannels:['5.1'],languages:['English'],releaseGroup:'FLUX'}}};
const torrentio={name:'Torrentio\n4k DV | HDR',title:'The.Batman.2022.2160p.BluRay.REMUX.HEVC.TrueHD.7.1.Atmos-FGT\n👤 120 💾 60 GB ⚙️ ThePirateBay\nMulti Audio / 🇬🇧 / 🇸🇦',infoHash:'a'.repeat(40),fileIdx:0};
const subs=[
 {id:'1',url:'u',lang:'ar',releaseName:'The.Batman.2022.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX'},
 {id:'2',url:'u',lang:'ar',releaseName:'The.Batman.2022.1080p.BluRay.x264-SPARKS'},
 {id:'3',url:'u',lang:'ar',releaseName:'The Batman AI',machineTranslated:true},
 {id:'4',url:'u',lang:'en',releaseName:'The.Batman.2022.2160p.BluRay.REMUX.HEVC.TrueHD.7.1.Atmos-FGT'},
];

describe('English formatter layout with the Arabic subtitle answer',()=>{
 it('renders an AIOStreams row and scores the same release 99',async()=>{
  const f=await streamFacts(aio),arabic=await arabicSubtitles(subs as any,['ar']);
  expect(arabic).toHaveLength(2);
  const p=await matchPercent(f.filename,arabic);expect(p).toBe(99);
  const text=formatName(f)+'\n---\n'+formatDescription(f,{title:'The Batman',year:'2022'},subtitleBadge(hasEmbeddedArabic(f,aio),p,undefined,'🇸🇦'),'SubSyncer');
  console.log(text);
  expect(formatName(f)).toContain('⚡4K');expect(text).toContain('🇸🇦 99%');expect(text).toContain('[TB] Comet');
 });
 it('renders a plain addon row; a different release scores below 99, none is ✗, embedded is 100',async()=>{
  const f=await streamFacts(torrentio),arabic=await arabicSubtitles(subs as any,['ar']);
  const p=await matchPercent(f.filename??torrentio.title.split('\n')[0],arabic);
  expect(p).toBeGreaterThan(0);expect(p).toBeLessThan(99);
  console.log(formatName(f)+'\n---\n'+formatDescription(f,{title:'The Batman',year:'2022'},subtitleBadge(false,p,undefined,'🇸🇦'),'SubSyncer'));
  expect(subtitleBadge(false,undefined,undefined,'🇸🇦')).toBe('🇸🇦 ✗');expect(subtitleBadge(true,undefined,undefined,'🇸🇦')).toBe('🇸🇦 100%');expect(subtitleBadge(false,100,undefined,'🇸🇦')).toBe('🇸🇦 99%');
  expect(hasEmbeddedArabic(await streamFacts({name:'x',behaviorHints:{filename:'Show.S01E01.1080p.WEB.Arabic.Subs.mkv'}}),{})).toBe(true);
  expect(hasEmbeddedArabic(await streamFacts({name:'x',streamData:{parsedFile:{subtitleTracks:[{lang:'ara'}],visualTags:[],audioTags:[],audioChannels:[],languages:[]}}}),{})).toBe(true);
  expect(hasEmbeddedArabic(f,torrentio)).toBe(false);
 });
 it('skips subtitles for another episode',async()=>{
  const arabic=await arabicSubtitles([{id:'1',url:'u',lang:'ar',releaseName:'Show.S01E02.1080p.WEB-DL-GRP'}] as any,['ar']);
  expect(await matchPercent('Show.S01E01.1080p.WEB-DL-GRP.mkv',arabic)).toBeUndefined();
 });
});
describe('near-name matches',()=>{
 it('a bare title subtitle is not a 95% match',async()=>{
  const arabic=await arabicSubtitles([{id:'1',url:'u',lang:'ar',releaseName:'The.Batman.2022'}] as any,['ar']);
  expect(await matchPercent('The.Batman.2022.2160p.BluRay.REMUX.HEVC.TrueHD.7.1.Atmos-FraMeSToR.mkv',arabic)).toBeLessThan(50);
 });
});
describe('WEB-DL timing and same-size files',()=>{
 const flux=[{id:'1',url:'u',lang:'ar',releaseName:'Dexter.Resurrection.S02E04.2160p.ATVP.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX'}];
 it('tells WEB-DL from WEBRip and re-encodes',()=>{
  expect(isWebDl('Show.S01E01.2160p.ATVP.WEB-DL.DDP5.1.H.265-FLUX.mkv')).toBe(true);
  expect(isWebDl('Show.S01E01.1080p.WEB.h264-playWEB.mkv')).toBe(true);
  expect(isWebDl('Show.S01E01.1080p.AMZN.WEBRip.x264-GRP.mkv')).toBe(false);
  expect(isWebDl('Show.S01E01.1080p.WEB-DL.x265-GRP.mkv')).toBe(false);
  expect(isWebDl('Show.S01E01.1080p.BluRay.x264-playWEB.mkv')).toBe(false);
  expect(networkService('Apple TV+')).toBe('apple');expect(networkService('Netflix')).toBe('netflix');expect(networkService(undefined)).toBeUndefined();
 });
 it('another group\'s WEB-DL of the same service is at least 90, without the service in the file name too',async()=>{
  const arabic=await arabicSubtitles(flux as any,['ar']);
  expect(await matchPercent('Dexter.Resurrection.S02E04.2160p.ATVP.WEB-DL.DDP5.1.Atmos.DV.HDR10.H.265-Kitsune.mkv',arabic)).toBeGreaterThanOrEqual(90);
  expect(await matchPercent('Dexter.Resurrection.S02E04.2160p.WEB-DL.DDP5.1.Atmos.DV.H.265-Kitsune.mkv',arabic,{service:'apple'})).toBeGreaterThanOrEqual(90);
  expect(await matchPercent('Dexter.Resurrection.S02E04.1080p.WEB.h264-playWEB.mkv',arabic,{service:'apple'})).toBeGreaterThanOrEqual(90);
 });
 it('unknown service is at least 75; another service, a WEBRip or another edition gets no floor',async()=>{
  const arabic=await arabicSubtitles(flux as any,['ar']);
  const unknown=await matchPercent('Dexter.Resurrection.S02E04.2160p.WEB-DL.DDP5.1.H.265-Kitsune.mkv',arabic);
  expect(unknown).toBeGreaterThanOrEqual(75);expect(unknown).toBeLessThan(90);
  expect(await matchPercent('Dexter.Resurrection.S02E04.2160p.AMZN.WEB-DL.DDP5.1.H.265-Kitsune.mkv',arabic)).toBeLessThan(75);
  expect(await matchPercent('Dexter.Resurrection.S02E04.1080p.WEBRip.x265-Kitsune.mkv',arabic)).toBeLessThan(75);
  const ext=await arabicSubtitles([{id:'1',url:'u',lang:'ar',releaseName:'Film.2020.2160p.ATVP.WEB-DL.Extended.H.265-FLUX'}] as any,['ar']);
  expect(await matchPercent('Film.2020.2160p.ATVP.WEB-DL.Theatrical.H.265-Kitsune.mkv',ext)).toBeLessThan(75);
 });
 it('rows with the same exact size share the best answer; approximate sizes are not used',()=>{
  expect(exactSize({streamData:{size:11_512_345_678}})).toBe(11_512_345_678);
  expect(exactSize({behaviorHints:{videoSize:11_512_345_678}})).toBe(11_512_345_678);
  expect(exactSize({title:'💾 11.5 GB'})).toBeUndefined();
  const rows=shareBySize([{size:11_512_345_678,embedded:false,percent:99},{size:11_512_345_678,embedded:false,percent:36},{size:5,embedded:false,percent:20},{embedded:false,percent:10},{embedded:false}]);
  expect(rows.map(r=>r.percent)).toEqual([99,99,20,10,undefined]);
  const track=shareBySize([{size:7_000_000_000,embedded:false,percent:50},{size:7_000_000_000,embedded:true}]);
  expect(track.map(r=>[r.embedded,r.percent])).toEqual([[true,undefined],[true,undefined]]);
 });
});
