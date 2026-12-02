import {expect,it} from 'vitest';
import {applyPriors,hintFrom,hintPoints,keptPoints,NoDetailsStore,pickKey,tasteHint,PRIOR_CAP,SWITCH_MS,BURST_MS,type ReleaseHint} from '../src/no-details-priors.js';
import {fallbackPipeline} from '../src/pipeline.js';
import {RecentPlayback} from '../src/recent-playback.js';
import {loadConfig} from '../src/config.js';
import {parseRelease} from '../src/parse/release.js';
import type {Candidate,ParsedRelease} from '../src/types.js';

const OPEN_GAP=11*60_000;
const a='a'.repeat(32),b='b'.repeat(32),c='c'.repeat(32),d='d'.repeat(32);
const parsed=(p:Partial<ParsedRelease>):ParsedRelease=>({sdh:false,dub:false,parser:'general',confidence:3,...p});
const cand=(release:string,p:Partial<ParsedRelease>,extra:Record<string,unknown>={}):Candidate=>({raw:{id:release,url:'https://x/'+release,lang:'en',releaseName:release,...extra},parsed:parsed(p),releaseText:release,score:0,reasons:[]});

it('scores hints by field and weight, capped below a release-name source match',()=>{
 const hint:ReleaseHint={group:'flux',source:'web',resolution:'1080p',weight:1,from:'history'};
 expect(hintPoints(parsed({group:'flux',source:'web',resolution:'1080p'}),[hint])).toBe(PRIOR_CAP);
 expect(PRIOR_CAP).toBeLessThan(18);
 expect(hintPoints(parsed({group:'flux'}),[{...hint,weight:.5}])).toBe(5);
 expect(hintPoints(parsed({group:'ntb'}),[hint])).toBe(0);
 expect(hintFrom(parsed({}),1,'history')).toBeNull();
 expect(hintFrom(parsed({group:'flux',source:'web'}),.4,'taste',['source'])).toEqual({source:'web',weight:.4,from:'taste'});
});

it('reads the usual source and quality only from a clear majority of three or more plays',()=>{
 expect(tasteHint([parsed({source:'web',resolution:'2160p'}),parsed({source:'web',resolution:'2160p'})])).toBeNull();
 expect(tasteHint([parsed({source:'web',resolution:'2160p'}),parsed({source:'web',resolution:'1080p'}),parsed({source:'bluray',resolution:'2160p'})]))
  .toEqual({source:'web',resolution:'2160p',weight:.4,from:'taste'});
});

it('applies kept, replaced and download bonuses and leaves dropped rows alone',()=>{
 const keep=pickKey('Show.S01E02.1080p.WEB-FLUX','en')!,bad=pickKey('Show.S01E02.720p.HDTV-AAA','en')!;
 const rows=[cand('Show.S01E02.1080p.WEB-FLUX',{group:'flux'}),cand('Show.S01E02.720p.HDTV-AAA',{group:'aaa'}),
  cand('Other.Release.Name',{},{downloads:900,upstream:'opensubtitles-api'}),cand('Another.Release.Name',{},{downloads:30,upstream:'opensubtitles-api'}),
  {...cand('Gone.Release.Name',{group:'flux'}),dropped:'other episode'}];
 const out=applyPriors(rows,{hints:[{group:'flux',weight:1,from:'history'}],picks:new Map([[keep,{kept:4,switched:0,own:false}],[bad,{kept:0,switched:3,own:false}]])});
 expect(out[0]!.score).toBe(10+10);expect(out[0]!.reasons).toEqual(['likely your release (earlier episode)','kept by other viewers']);
 expect(out[1]!.score).toBe(-6);
 expect(out[2]!.score).toBe(4);expect(out[3]!.score).toBeGreaterThan(0);expect(out[3]!.score).toBeLessThan(4);
 expect(out[4]).toBe(rows[4]);
 expect(keptPoints({kept:1,switched:0,own:false})).toBe(0);expect(keptPoints({kept:1,switched:0,own:true})).toBeGreaterThan(0);
});

it('counts kept picks, replaced picks and ignores preloading bursts',()=>{
 let now=1_000_000_000;const store=new NoDetailsStore(undefined,()=>now);
 const row=(r:string)=>({url:'https://s.example/file/'+r+'.srt',lang:'eng',releaseName:r});
 const good='Show.S01E02.WEB-FLUX',wrong='Show.S01E02.HDTV-AAA';
 // a: wrong first, replaced by good after a minute; b: good, kept; c: app preloads both at once.
 store.listed(a,'tt1:1:2',[row(good),row(wrong)]);store.opened('/file/'+wrong+'.srt');
 now+=60_000;store.opened('/file/'+good+'.srt');
 now+=OPEN_GAP;store.listed(b,'tt1:1:2',[row(good)]);store.opened('/file/'+good+'.srt');
 now+=OPEN_GAP;store.listed(c,'tt1:1:2',[row(good),row(wrong)]);store.opened('/file/'+good+'.srt');now+=BURST_MS/2;store.opened('/file/'+wrong+'.srt');
 // Two installs shown the same shared link moments ago: an open is nobody's.
 store.listed(a,'tt1:1:2',[row('Show.S01E02.Shared.Link')]);store.listed(b,'tt1:1:2',[row('Show.S01E02.Shared.Link')]);store.opened('/file/Show.S01E02.Shared.Link.srt');
 store.opened('/nothing/listed.srt');
 now+=SWITCH_MS;
 const stats=store.pickStats(d,'tt1:1:2');
 expect(stats.get(pickKey(good,'eng')!)).toEqual({kept:2,switched:0,own:false});
 expect(stats.get(pickKey(wrong,'eng')!)).toEqual({kept:0,switched:1,own:false});
 expect(store.pickStats(b,'tt1:1:2').get(pickKey(good,'eng')!)!.own).toBe(true);
 expect(store.pickStats(d,'tt1:1:3').size).toBe(0);
 expect(stats.get(pickKey('Show.S01E02.Shared.Link','eng')!)).toBeUndefined();
});

it('takes the crowd release from two other installs and a majority, never from the asker alone',async()=>{
 const store=new NoDetailsStore();
 const flux=await parseRelease('Show.S01E01.1080p.WEB-DL.DDP5.1.H.264-FLUX.mkv');
 store.recordRelease(a,'tt1:1:1',flux);
 expect(store.crowdHint(b,'tt1:1:5')).toBeNull();
 store.recordRelease(b,'tt1:1:3',flux);
 expect(store.crowdHint(a,'tt1:1:5')).toBeNull(); // a's own play does not count for a
 const hint=store.crowdHint(c,'tt1:1:5')!;
 expect(hint).toMatchObject({group:'flux',source:'web',resolution:'1080p',from:'crowd'});
 expect(hint.weight).toBeGreaterThan(0);expect(hint.weight).toBeLessThanOrEqual(.7);
 expect(store.crowdHint(c,'tt2')).toBeNull();
});

it('keeps the last named file of a show when a later play names none',()=>{
 const recent=new RecentPlayback();
 recent.record(a,'series','tt1:1:1',{filename:'Show.S01E01.1080p.WEB-FLUX.mkv'});
 recent.record(a,'series','tt1:1:2',{});
 recent.record(a,'series','tt1:1:3',{});
 expect(recent.entries(a)[0]).toMatchObject({mediaId:'tt1:1:3',named:{mediaId:'tt1:1:1',filename:'Show.S01E01.1080p.WEB-FLUX.mkv'}});
 recent.record(a,'series','tt1:1:4',{filename:'Show.S01E04.720p.HDTV-AAA.mkv'});
 expect(recent.entries(a)[0]!.named).toBeUndefined();
});

it('ranks by the hints only when the app named nothing',async()=>{
 const config={...loadConfig({PUBLIC_MODE:'true',LANG_PREF:'en'}),verify:false};
 const subs=[{id:'1',url:'https://x/1.srt',lang:'eng',releaseName:'Show.S01E02.720p.HDTV.x264-AAA'},{id:'2',url:'https://x/2.srt',lang:'eng',releaseName:'Show.S01E02.1080p.WEB-DL.DDP5.1.H.264-FLUX'}];
 const noDetails={hints:[hintFrom(await parseRelease('Show.S01E01.1080p.WEB-DL.DDP5.1.H.264-FLUX.mkv'),1,'history')!]};
 const plain=await fallbackPipeline(subs,{},config,{season:1,episode:2});
 const hinted=await fallbackPipeline(subs,{},config,{season:1,episode:2,noDetails});
 expect(hinted.subtitles[0]!.url).toBe('https://x/2.srt');
 const named=await fallbackPipeline(subs,{filename:'Show.S01E02.720p.HDTV.x264-AAA.mkv'},config,{season:1,episode:2,noDetails});
 expect(named.subtitles[0]!.url).toBe('https://x/1.srt');
 expect(plain.subtitles).toHaveLength(2);
});
