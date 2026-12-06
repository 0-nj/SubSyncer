import {expect,it} from 'vitest';
import {buildAIResultLabel,buildRowLabel,decorateFormatterOrigin} from '../src/label/label.js';
import {resultFormatExamples} from '../src/label/formats.js';
import {buildWyzieAIResultLabel,formatResultLabel} from '../src/label/label.js';
import type {Candidate} from '../src/types.js';

const row:Candidate={raw:{id:'one',lang:'ar',url:'https://subs.example/a.srt',source:'SubDL'},parsed:{parser:'none',confidence:0,sdh:false,dub:false},releaseText:'Movie',score:0,reasons:['timing corrected'],verification:{ok:true,status:200,timingAnchored:true,timingSource:'embedded',offset:2,rate:1,agreement:.8,maxMovement:2}};
const compact='{rank}. {language} · {sync} · {percent}'; // SubSyncer's compact preset
const own='{language} · {sync} · {percent}'; // a template the user wrote

it('marks only AI origin next to the language; human rows keep the template as written',()=>{
 expect(buildRowLabel(row,0,1,'en',compact)).toBe('1. Arabic · 🟢 sync fixed');
 for(const extra of [{machineTranslated:true},{sharedAi:true,aiProvider:'openrouter'},{wyzieAiCached:true}]){
  expect(buildRowLabel({...row,raw:{...row.raw,...extra}},0,1,'en',compact)).toBe('1. Arabic (🤖) · 🟢 sync fixed');
 }
 expect(buildRowLabel({...row,raw:{...row.raw,upstream:'wyzie-subdl'}},0,1,'en',compact)).not.toMatch(/🤖|✍/u);
});

it('supports the literal Arabic compact preset and keeps provider formats free of extra markers',()=>{
 expect(buildRowLabel(row,0,1,'ar','{rank}. العربية · {sync}')).not.toMatch(/🤖|✍/u);
 for(const extra of [{},{machineTranslated:true}]){
  expect(buildRowLabel({...row,raw:{...row.raw,...extra}},0,1,'en','{language} · {source} · {sync}')).not.toMatch(/🤖|✍/u);
 }
 expect(buildRowLabel(row,0,1,'en')).not.toMatch(/🤖|✍/u);
});

it('marks Gemini and OpenRouter offers as AI in compact formats and keeps them unconfirmed',()=>{
 for(const provider of ['gemini','openrouter']){
  const compactLabel=buildAIResultLabel(provider,'Movie','en',0,1,[],compact);
  expect(compactLabel).toBe('1. Arabic (🤖) · 🟡 unconfirmed');
  expect(buildAIResultLabel(provider,'Movie','en',0,1,[],'{source} · {sync}')).not.toContain('🤖');
 }
});

it('renders setup compact previews with the same origin decoration as addon results',()=>{
 for(const locale of ['en','ar'] as const){
  const sample=resultFormatExamples()[locale]![0]!;
  const format=locale==='ar'?'{rank}. العربية · {sync} · {percent}':'{rank}. {language} · {sync} · {percent}';
  const text=format.replace(/\{(rank|language|sync|percent)\}/g,(_,key)=>sample.fields[key]!);
  expect(decorateFormatterOrigin(format,text,sample.fields.language!,false)).toBe(text);
  expect(decorateFormatterOrigin(format,text,sample.fields.language!,true)).toContain('(🤖)');
 }
});

it('never adds a writing marker before the rank of a human row, and adds one robot to AI rows of the compact preset',()=>{
 expect(buildRowLabel(row,0,1,'en',compact)).not.toMatch(/✍|🤖/u);
 const ai=buildRowLabel({...row,raw:{...row.raw,machineTranslated:true}},0,1,'en',compact);
 expect(ai.match(/🤖/gu)).toHaveLength(1);
 expect(buildAIResultLabel('openrouter','Movie','en',0,1,[],compact).match(/🤖/gu)).toHaveLength(1);
});

it('shows a template the user wrote exactly as written: no 🤖, provider name or rank added',()=>{
 for(const extra of [{},{machineTranslated:true},{sharedAi:true,aiProvider:'gemini'},{wyzieAiCached:true}]){
  expect(buildRowLabel({...row,raw:{...row.raw,...extra}},0,1,'en',own)).toBe('Arabic · 🟢 sync fixed');
 }
 for(const provider of ['gemini','openrouter'])expect(buildAIResultLabel(provider,'Movie','en',0,1,[],own)).toBe('Arabic · 🟡 unconfirmed');
 expect(buildAIResultLabel('gemini','Movie','en',0,1,[],'{filename}')).toBe('Movie.srt');
 const aio='{subtitle.language} {subtitle.sync}';
 expect(formatResultLabel({...row,raw:{...row.raw,machineTranslated:true}},0,1,'en',aio)).not.toContain('🤖');
 // The template can still mark AI itself.
 expect(formatResultLabel({...row,raw:{...row.raw,machineTranslated:true}},0,1,'en','{subtitle.ai::istrue["AI "||""]}{subtitle.language}')).toBe('AI Arabic');
});

it('renders the Wyzie AI offer through a template the user wrote, and keeps the built-in text otherwise',()=>{
 expect(buildWyzieAIResultLabel(false,'en','timing unconfirmed',2,3,own)).toBe('Arabic · 🟡 unconfirmed');
 expect(buildWyzieAIResultLabel(false,'en','timing unconfirmed',2,3,'{rank}) {source}')).toBe('3) Wyzie AI');
 expect(buildWyzieAIResultLabel(false,'en','timing unconfirmed',2,3,compact)).toContain('Wyzie AI');
 expect(buildWyzieAIResultLabel(false,'en')).toContain('25 credits');
});
