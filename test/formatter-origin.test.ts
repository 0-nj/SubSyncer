import {expect,it} from 'vitest';
import {buildAIResultLabel,buildRowLabel,decorateFormatterOrigin} from '../src/label/label.js';
import {resultFormatExamples} from '../src/label/formats.js';
import type {Candidate} from '../src/types.js';

const row:Candidate={raw:{id:'one',lang:'ar',url:'https://subs.example/a.srt',source:'SubDL'},parsed:{parser:'none',confidence:0,sdh:false,dub:false},releaseText:'Movie',score:0,reasons:['timing corrected'],verification:{ok:true,status:200,timingAnchored:true,timingSource:'embedded',offset:2,rate:1,agreement:.8,maxMovement:2}};
const compact='{language} · {sync} · {percent}';

it('shows human and known AI origin next to the language without changing measured timing',()=>{
 expect(buildRowLabel(row,0,1,'en',compact)).toBe('Arabic (✍🏻) · 🟢 sync fixed · 80%');
 for(const extra of [{machineTranslated:true},{sharedAi:true,aiProvider:'openrouter'},{wyzieAiCached:true}]){
  expect(buildRowLabel({...row,raw:{...row.raw,...extra}},0,1,'en',compact)).toBe('Arabic (🤖) · 🟢 sync fixed · 80%');
 }
 expect(buildRowLabel({...row,raw:{...row.raw,upstream:'wyzie-subdl'}},0,1,'en',compact)).toContain('Arabic (✍🏻)');
});

it('supports the literal Arabic compact preset and keeps provider formats free of extra markers',()=>{
 expect(buildRowLabel(row,0,1,'ar','{rank}. العربية · {sync}')).toContain('العربية (✍🏻)');
 for(const extra of [{},{machineTranslated:true}]){
  expect(buildRowLabel({...row,raw:{...row.raw,...extra}},0,1,'en','{language} · {source} · {sync}')).not.toMatch(/🤖|✍/u);
 }
 expect(buildRowLabel(row,0,1,'en')).not.toMatch(/🤖|✍/u);
});

it('marks Gemini and OpenRouter offers as AI in compact formats and keeps them unconfirmed',()=>{
 for(const provider of ['gemini','openrouter']){
  const compactLabel=buildAIResultLabel(provider,'Movie','en',0,1,[],compact);
  expect(compactLabel).toBe('Arabic (🤖) · 🟡 timing unconfirmed');
  expect(buildAIResultLabel(provider,'Movie','en',0,1,[],'{source} · {sync}')).not.toContain('🤖');
 }
});

it('renders setup compact previews with the same origin decoration as addon results',()=>{
 for(const locale of ['en','ar'] as const){
  const sample=resultFormatExamples()[locale]![0]!;
  const format=locale==='ar'?'{rank}. العربية · {sync} · {percent}':'{rank}. {language} · {sync} · {percent}';
  const text=format.replace(/\{(rank|language|sync|percent)\}/g,(_,key)=>sample.fields[key]!);
  expect(decorateFormatterOrigin(format,text,sample.fields.language!,false)).toContain('(✍🏻)');
 }
});
