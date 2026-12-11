import {describe,expect,it} from 'vitest';
import {filenameMatchPercent} from '../src/label/filename-match.js';
import {buildRowLabel} from '../src/label/label.js';
import {resultFormatExamples,resultFormatPresets} from '../src/label/formats.js';
import {runPipeline} from '../src/pipeline.js';
import {loadConfig} from '../src/config.js';
import type {Candidate,Verification} from '../src/types.js';
const video='Movie.2026.1080p.WEB-DL-GROUP.mkv';
const row:Candidate={raw:{id:'one',lang:'ar',url:'https://subs.example/a.srt',fileName:video.replace('.mkv','.srt'),source:'SubDL'},parsed:{parser:'none',confidence:0,sdh:false,dub:false},releaseText:video.replace('.mkv',''),score:9999,reasons:[],filenameMatch:85};
const measured:Verification={ok:true,status:200,timingAnchored:true,timingSource:'embedded',offset:0,rate:1,agreement:.8,maxMovement:0};
describe('filename match percentage',()=>{
 it('ignores paths, casing, punctuation, media extensions and subtitle language suffixes',()=>{
  expect(filenameMatchPercent('C:\\Subs\\movie 2026 1080p web dl group.ar.srt','/Movies/'+video)).toBe(100);
  expect(filenameMatchPercent('فيلم.2026.1080p.srt','فيلم 2026 1080p.mkv')).toBe(100);
 });
 it('reduces similarity for changed, missing or extra release details',()=>{
  expect(filenameMatchPercent('Movie.2026.720p.WEB-DL-OTHER.srt',video)).toBe(67);
  expect(filenameMatchPercent('Movie.srt',video)).toBe(29);
  expect(filenameMatchPercent('Movie.2026.1080p.WEB-DL-GROUP.Extended.srt',video)).toBe(92);
  expect(filenameMatchPercent('Different.Show.srt',video)).toBe(0);
  expect(filenameMatchPercent('Movie.Movie.Movie.srt','Movie.mkv')).toBe(50);
 });
 it('does not fabricate a match without usable names',()=>{
  for(const subtitle of ['', '---','tt1234567','unknown release'])expect(filenameMatchPercent(subtitle,video)).toBeUndefined();
  expect(filenameMatchPercent(video,undefined)).toBeUndefined();
  expect(filenameMatchPercent(video,'')).toBeUndefined();
 });
 it.each([
  undefined,
  {...measured,timingAnchored:false},
  {...measured,runnerUp:.75},
  {...measured,differentCut:true},
  {...measured,agreement:.55},
  {...measured,offset:300,maxMovement:300},
  {...measured,ok:false},
 ])('labels filename similarity when timing cannot be confirmed or safely repaired',verification=>{
  const c={...row,verification};
  const label=buildRowLabel(c,0,1,'en','{sync} · {percent}');
  // 2026-12-11: no colour on the name match; red stays for a measured timing mismatch.
  expect(label).toContain('name 85%');expect(label).not.toMatch(/[🟢🟠🟡🔴] (?:name|85%)/);expect(label).not.toMatch(/🟢 (?:in sync|sync fixed|drift fixed|timing match)/);
  expect(buildRowLabel(c,0,1,'en')).toContain('name 85%');
  expect(buildRowLabel(c,0,1,'ar','{sync} · تطابق التوقيت {percent}')).toContain('الاسم ٨٥%');
  expect(buildRowLabel(c,0,1,'ar','{sync} · تطابق التوقيت {percent}')).not.toContain('تطابق التوقيت ٨٥%');
 });
 it('preserves measured percentages for synced or safely correctable timing',()=>{
  for(const verification of [measured,{...measured,offset:2,maxMovement:2}]){
   // Presets show no timing percent (2026-12-05); custom templates still read it from {subtitle.percent}.
   expect(buildRowLabel({...row,verification},0,1,'en','{percent}')).toBe('');
   expect(buildRowLabel({...row,verification},0,1,'en','{subtitle.percent}%')).toBe('80%');
  }
 });
 it('supports zero similarity and keeps unknown fields empty without a filename',()=>{
  expect(buildRowLabel({...row,filenameMatch:0},0,1,'en','{percent}')).toBe('name 0%');
  expect(buildRowLabel({...row,filenameMatch:undefined},0,1,'en','{source} · {percent}')).toBe('SubDL');
 });
 it('renders all presets and previews without calling filename similarity timing agreement',()=>{
  for(const preset of resultFormatPresets.filter(p=>p.format)){
   const label=buildRowLabel(row,0,1,preset.locale==='ar'?'ar':'en',preset.format);
   expect(label).toContain(preset.locale==='ar'?'الاسم ٨٥%':'name 85%');
   expect(label).not.toContain('تطابق التوقيت');
  }
  expect(resultFormatExamples().en?.[1]?.fields.percent).toBe('name 92%');
  expect(resultFormatExamples().ar?.[1]?.fields.percent).toBe('الاسم ٩٢%');
 });
 it('uses request and original subtitle filenames through the actual result pipeline',async()=>{
  const config={...loadConfig({PUBLIC_MODE:'true'}),verify:false,autoShift:false,resultLocale:'en' as const,resultFormat:'{source} · {sync} · {percent}',dropMismatches:false,langPref:['ar']};
  const subs=[row.raw];
  const result=await runPipeline(subs,{filename:video},config);
  expect(result.subtitles[0]?.label).toContain('name 100%');
  expect(result.subtitles[0]).toHaveProperty('releaseName',row.raw.fileName);
  expect(result.subtitles[0]?.label).toBe('SubDL · 🟡 unconfirmed · no timing reference · name 100%');
  expect(result.stats.timingReady).toBe(0);
  const unknown=await runPipeline(subs,{},config);
  expect(unknown.subtitles[0]?.label).not.toContain('%');
  const opaque=await runPipeline([{id:'provider:1234',lang:'ar',url:row.raw.url}],{filename:video},config);
  expect(opaque.subtitles[0]?.label).not.toContain('%');
 });
 it('shows no name match once timing is confirmed or fixed, and keeps the timing label beside it otherwise',()=>{
  // 2026-12-11 Breaking Bad: "🟢 sync fixed · 🔴 35% match" – a step retime has no whole-file percent, so the name came back.
  const fixed={...row,filenameMatch:35,reasons:['timing corrected'],verification:{...measured,agreement:.64,differentCut:false,lineRetime:true}};
  for(const locale of ['en','ar']){
   const label=buildRowLabel(fixed,0,1,locale);
   expect(label).not.toMatch(/35|٣٥/);expect(label).toMatch(locale==='ar'?/🟢/:/🟢 sync fixed/);
   expect(buildRowLabel(fixed,0,1,locale,'{sync} · {percent}')).not.toMatch(/35|٣٥/);
  }
  expect(buildRowLabel({...row,verification:measured},0,1,'en')).not.toContain('name');
  expect(buildRowLabel({...row,filenameMatch:26,verification:undefined},0,1,'en')).toMatch(/🟡 unconfirmed .*name 26%$/);
 });
});
