import { afterEach, describe, expect, it } from 'vitest';
import { yifyRows, restrictSources, sourceAllowed } from '../src/yify.js';
import { shouldOfferWyzieAI } from '../src/wyzie-fallback.js';
import { builtinAIConfig } from '../src/ai-config.js';
import { isRemovedSubtitleSource } from '../src/public-sources.js';

const page=`<tr data-id="1"><td><span class="sub-lang">Arabic</span></td><td><a href="/subtitles/inception-2010-arabic-yify-1"><span class="text-muted">subtitle</span> Inception.2010.720p.BrRip.x264.YIFY<br />
Inception.2010.1080p.BrRip.x264.YIFY</a></td></tr>
<tr data-id="2"><td><span class="sub-lang">English</span></td><td><a href="/subtitles/inception-2010-english-yify-2"><span class="text-muted">subtitle</span> Inception.2010.BluRay</a></td></tr>`;
const env={...process.env};
afterEach(()=>{process.env={...env};});

describe('YIFY source',()=>{
 it('reads the requested language with every listed release and a zip download',()=>{
  expect(yifyRows(page,'ar')).toEqual([{id:'inception-2010-arabic-yify-1',language:'ar',release:'Inception.2010.720p.BrRip.x264.YIFY / Inception.2010.1080p.BrRip.x264.YIFY',url:'https://yifysubtitles.ch/subtitle/inception-2010-arabic-yify-1.zip'}]);
 });
 it('stays removed unless YIFY_SOURCE is on',()=>{
  const row={id:'yify:x',upstream:'yify',url:'https://example.com/file/a.srt'};
  delete process.env.YIFY_SOURCE;expect(isRemovedSubtitleSource(row)).toBe(true);
  process.env.YIFY_SOURCE='true';expect(isRemovedSubtitleSource(row)).toBe(false);
 });
 it('ONLY_SOURCES drops every other source',()=>{
  process.env.ONLY_SOURCES='yify';
  const c=restrictSources({upstreamBases:['https://a'],subdlApiKey:'k',wyzieApiKey:'w',subtitlecat:true,communityToken:'shared'} as any);
  expect(c).toMatchObject({upstreamBases:[],subdlApiKey:undefined,wyzieApiKey:undefined,subtitlecat:false,communityToken:undefined});
  expect(sourceAllowed('yify')).toBe(true);
  delete process.env.ONLY_SOURCES;expect(sourceAllowed('subdl')).toBe(true);
 });
});

describe('built-in OpenRouter key',()=>{
 it('is off without the key and marked builtin with it',()=>{
  delete process.env.BUILTIN_OPENROUTER_KEY;expect(builtinAIConfig('ar')).toBeUndefined();
  process.env.BUILTIN_OPENROUTER_KEY='sk-or-test';
  expect(builtinAIConfig('ar')).toMatchObject({provider:'openrouter',apiKey:'sk-or-test',builtin:true,targetLanguage:'ar'});
  // DeepSeek V4.1 Flash 1214 by default, thinking low, show card on (2026-12-18).
  delete process.env.BUILTIN_OPENROUTER_MODEL;expect(builtinAIConfig('ar')).toMatchObject({model:'deepseek/deepseek-v4.1-flash-1214',thinking:'low',showCard:true});
 });
});

import { stripAds } from '../src/shift/ads.js';
describe('credit cue with the colon stored first (YIFY Inception Arabic)',()=>{
 it('removes the whole credit cue and keeps dialogue',()=>{
  const srt='1\r\n00:00:01,597 --> 00:00:51,119\r\n:تمّت الترجمة بواسطة\r\nDon4EveR & MrTamed\r\n<font color=#FF8040>تَـــــــعـدِيـل الـتَّــــــــوقِـيـت\r\n</font><font color=#00FF00>@  Dr . Ahmed Ayad @</font>\r\n\r\n2\r\n00:01:25,297 --> 00:01:26,819\r\n!تعالَ هنا"\r\n"!لدينا رجل على الشاطئ\r\n';
  const out=stripAds(srt,{removeCredits:true}).content;
  expect(out).not.toMatch(/Don4EveR|Ahmed Ayad|الترجمة/);
  expect(out).toContain('لدينا رجل على الشاطئ');
 });
});

describe('signed translator line with © (YIFY Disclosure Day Arabic)',()=>{
 it('removes the credit and keeps the title card',()=>{
  const srt='1\r\n00:00:03,164 --> 00:00:33,164\r\n|| <font color="#0000ff"><font color="#19fcff">Mr-MiKe</font></font> © <font color="#fff447">ترجمة</font> ||\r\n\r\n2\r\n00:00:35,588 --> 00:00:41,488\r\n‫|| <font color="#ff0000">يوم كشف الحقيقة</font> ||\r\n';
  const out=stripAds(srt,{removeCredits:true}).content;
  expect(out).not.toMatch(/Mr-MiKe/);
  expect(out).toContain('يوم كشف الحقيقة');
 });
});

describe('closing © signature with a farewell line',()=>{
 it('removes the closing credit cue',()=>{
  const srt='1\n00:01:00,000 --> 00:01:02,000\nمرحبا\n\n2\n02:18:35,870 --> 02:18:43,870\n‫|| <font color="#19fcff">Mr-MiKe</font> © <font color="#fff447">ترجمة</font> ||\n‫<font color="#12ff23">أتمنى أن تكون الترجمة قد نالت إعجابكم</font>\n';
  const out=stripAds(srt,{removeCredits:true}).content;
  expect(out).not.toMatch(/Mr-MiKe|إعجابكم/);
  expect(out).toContain('مرحبا');
 });
});

describe('ONLY_SOURCES=wyzie-ai',()=>{
 it('drops every source and the install AI, but allows the built-in Wyzie AI',()=>{
  process.env.ONLY_SOURCES='wyzie-ai';
  const c=restrictSources({upstreamBases:['https://a'],wyzieApiKey:'w',ai:{provider:'openrouter'}} as any);
  expect(c).toMatchObject({upstreamBases:[],wyzieApiKey:undefined,ai:undefined});
  expect(sourceAllowed('wyzie-ai')).toBe(true);expect(sourceAllowed('wyzie')).toBe(false);expect(sourceAllowed('yify')).toBe(false);
 });
 it('ONLY_SOURCES=wyzie keeps built-in Wyzie rows but not the install key or Wyzie AI',()=>{
  process.env.ONLY_SOURCES='wyzie';
  expect(restrictSources({wyzieApiKey:'mine'} as any).wyzieApiKey).toBeUndefined();
  expect(sourceAllowed('wyzie')).toBe(true);expect(sourceAllowed('wyzie-byok')).toBe(false);expect(sourceAllowed('wyzie-ai')).toBe(false);
 });
});

describe('DISABLED_SOURCES=wyzie',()=>{
 it('turns off built-in Wyzie rows only; Wyzie AI, the install key and other sources stay on',()=>{
  delete process.env.ONLY_SOURCES;process.env.DISABLED_SOURCES='wyzie';
  expect(restrictSources({wyzieApiKey:'mine',subdlApiKey:'s',ai:{provider:'gemini'}} as any)).toMatchObject({wyzieApiKey:'mine',subdlApiKey:'s',ai:{provider:'gemini'}});
  expect(sourceAllowed('wyzie')).toBe(false);expect(sourceAllowed('wyzie-ai')).toBe(true);expect(sourceAllowed('subdl')).toBe(true);
  delete process.env.DISABLED_SOURCES;
 });
 it('offers Wyzie AI only when no human subtitle was found',()=>{
  expect(shouldOfferWyzieAI(0)).toBe(true);expect(shouldOfferWyzieAI(1)).toBe(false);
 });
});
