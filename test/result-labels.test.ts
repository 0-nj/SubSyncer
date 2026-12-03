import {it,expect} from 'vitest';
import {loadConfig} from '../src/config.js';
import {runPipeline} from '../src/pipeline.js';
import {buildAIResultLabel} from '../src/label/label.js';
import {buildRowLabel,formatResultLabel} from '../src/label/label.js';
import type {Candidate} from '../src/types.js';
import {timingReady} from '../src/label/timing.js';
it('uses Arabic descriptions without release titles, IDs, Latin quality labels or parentheses',async()=>{
 const c={...loadConfig({PUBLIC_MODE:'true',LANG_PREF:'ar'}),verify:false,resultLocale:'ar' as const,resultRankTotal:10};
 const result=await runPipeline([{id:'opensubtitles-v3:12345',url:'https://cdn.example/a.srt',lang:'ara',releaseName:'Blue.Film.2026.1080p.WEB-DL'}],{},c);
 const label=result.subtitles[0]!.label!;expect(label).toContain('٠١. العربية');expect(label).toContain('توقيت غير مؤكد');expect(label).not.toContain('ويب ديل');expect(label).not.toContain('فل اتش دي');expect(label).not.toMatch(/[A-Za-z()]/);
 const ai=buildAIResultLabel('openrouter','Blue.Film.1080p.WEB-DL','ar',8,10);expect(ai).toContain('٠٩. العربية');expect(ai).toContain('ترجمة آلية');expect(ai).toContain('OpenRouter');expect(ai.replace('OpenRouter','')).not.toMatch(/[A-Za-z()]/);expect([ai,label].sort()).toEqual([label,ai]);
});
it('retains the English movie title while removing opaque provider and IMDb IDs',async()=>{
 const c={...loadConfig({PUBLIC_MODE:'true',LANG_PREF:'ar'}),verify:false,resultLocale:'en' as const};
 const result=await runPipeline([{id:'subsource:12345',url:'https://cdn.example/a.srt',lang:'ara',title:'tt123',releaseName:'1080p.WEB-DL'}],{},c,{mediaTitle:'Blue Film'});
 const label=result.subtitles[0]!.label!;expect(label).toContain('Blue Film');expect(label).not.toContain('tt123');expect(label).not.toContain('subsource:12345');expect(label).toContain('timing unconfirmed');
});

it('uses only processing and anchored timing in Arabic client labels',async()=>{
 const {buildRowLabel}=await import('../src/label/label.js');
 const candidate={raw:{id:'one',lang:'ara',url:'https://cdn.example/a.srt'},releaseText:'Show.S01E01.1080p.WEB-DL',parsed:{parser:'none' as const,confidence:0,sdh:false,dub:false,source:'web-dl',resolution:'1080p'},score:1,reasons:['episode match'],verification:{ok:true,status:200,agreement:.9,timingAnchored:true,timingSource:'embedded' as const,rate:1,offset:2.8}};
 expect(buildRowLabel(candidate,0,1,'ar')).toContain('توقيت مؤكد +٢.٨');
 expect(buildRowLabel(candidate,0,1,'ar')).not.toMatch(/تطابق الحلقة|ويب ديل|فل اتش دي/);
 expect(buildRowLabel({...candidate,verification:{...candidate.verification,timingAnchored:false}},0,1,'ar')).toContain('توقيت غير مؤكد');
 expect(buildRowLabel({...candidate,reasons:['timing corrected'],verification:{...candidate.verification,rate:25/24}},0,1,'ar')).toContain('تم إصلاح الانحراف');
});
it('distinguishes absent details, deferred checks and cut mismatches in both languages',()=>{
 const c:Candidate={raw:{id:'one',lang:'ar',url:'',timingContext:'missing-video-details'},parsed:{parser:'none',confidence:0,sdh:false,dub:false},releaseText:'Movie',score:1,reasons:[]};
 expect(buildRowLabel(c,0,1)).toContain('video details missing');
 expect(buildRowLabel(c,0,1,'ar')).toContain('بيانات الفيديو غير متوفرة');
 expect(buildRowLabel({...c,raw:{...c.raw,selectionRecheck:true}},0,1)).toContain('checks when selected');
 const mismatch={...c,verification:{ok:true,status:200,timingAnchored:true,timingSource:'embedded' as const,differentCut:true}};
 expect(buildRowLabel(mismatch,0,1)).toContain('timing mismatch · different cut');
 expect(buildRowLabel(mismatch,0,1,'ar')).toContain('نسخة مونتاج مختلفة');
 expect(buildRowLabel({...mismatch,verification:{...mismatch.verification,differentCut:false,groupConsistent:false}},0,1)).not.toContain('different cut');
 expect(formatResultLabel(c,0,1,'en','{rank}. {language} · {sync} · {percent}')).not.toContain('?%');
});
it('labels strong embedded onset agreement with rejected boundaries as partial without authorizing a shift',()=>{
 const c:Candidate={raw:{id:'one',lang:'ar',url:''},parsed:{parser:'none',confidence:0,sdh:false,dub:false},releaseText:'Episode.2160p.WEB-DL',score:1,reasons:['timing mismatch'],verification:{ok:true,status:200,timingAnchored:true,timingSource:'embedded' as const,differentCut:false,groupConsistent:false,agreement:.835,runnerUp:.442,groupCoverage:.768,offset:-.5,rate:1,maxMovement:.5}};
 expect(buildRowLabel(c,0,1)).toContain('partial match');
 expect(buildRowLabel(c,0,1,'ar')).toContain('تطابق جزئي');
 expect(formatResultLabel(c,0,1,'en','{sync}')).toBe('✍🏻 🟡 partial match');
 expect(timingReady(c.verification,true)).toBe(false);
 expect(buildRowLabel({...c,verification:{...c.verification!,differentCut:true}},0,1)).toContain('timing mismatch · different cut');
 expect(buildRowLabel({...c,verification:{...c.verification!,agreement:.4}},0,1)).not.toContain('partial match');
 expect(buildRowLabel({...c,verification:{...c.verification!,runnerUp:.8}},0,1)).not.toContain('partial match');
});

it('AI rows name the install subtitle language, not always Arabic', () => {
  const compact='{rank}. {language} · {sync} · {percent}';
  expect(buildAIResultLabel('openrouter','Movie','en',1,3,[],compact,'ro')).toMatch(/^2\. Romanian \(🤖\)/);
  expect(buildAIResultLabel('openrouter','Movie','en',1,3,[],compact,'ro')).not.toContain('Arabic');
  expect(buildAIResultLabel('gemini','Movie','ar',0,1,[],undefined,'ro')).toContain('الرومانية');
  expect(buildAIResultLabel('gemini','Movie','ar',0,1,[],undefined)).toContain('العربية');
});

it('support: each returned row records which provider supplied it', async () => {
  const c={...loadConfig({PUBLIC_MODE:'true',LANG_PREF:'ro'}),verify:false,resultRankTotal:4};
  const result=await runPipeline([{id:'subsro:1',url:'https://cdn.example/r.srt',lang:'ron',source:'subsro',releaseName:'Film.2026.1080p'} as never],{},c);
  expect(result.rowSources?.['https://cdn.example/r.srt']?.source).toBe('subsro');
});
