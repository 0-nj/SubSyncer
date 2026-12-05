import {afterEach,describe,expect,it,vi} from 'vitest';
import {cueText,scriptShare,wrongScript,rememberWrongLanguage,knownWrongLanguage,clearWrongLanguageMemory} from '../src/verify/script-check.js';
import {inspectContent,DEFAULT_FETCH_OPTIONS} from '../src/verify/fetch.js';

const srt=(lines:string[])=>lines.map((text,i)=>`${i+1}\n00:00:${String(10+i*2).padStart(2,'0')},000 --> 00:00:${String(11+i*2).padStart(2,'0')},000\n${text}\n`).join('\n');
const amharic=srt(Array.from({length:20},()=>'ወደ እምነት እማዬ ነቃ እረዳለሁ አዝናለሁ'));
const arabic=srt(Array.from({length:20},()=>'أنا آسف جداً، لم أستطع الوصول إليك'));
const english=srt(Array.from({length:20},()=>'I am so sorry, I could not reach you'));

describe('wrong alphabet',()=>{
 afterEach(()=>{clearWrongLanguageMemory();vi.useRealTimers();});
 it('flags an Amharic or English file labelled Arabic, keeps real Arabic',()=>{
  expect(wrongScript(amharic,'ara')).toBe(true);
  expect(wrongScript(english,'ar')).toBe(true);
  expect(wrongScript(arabic,'ara')).toBe(false);
  expect(wrongScript(arabic,'en')).toBe(true);
  expect(wrongScript(english,'eng')).toBe(false);
 });
 it('keeps Arabic files with English songs and credits',()=>{
  const mixed=srt([...Array.from({length:12},()=>'أنا آسف جداً، لم أستطع الوصول إليك'),...Array.from({length:8},()=>'♪ Hold me closer tiny dancer, count the headlights ♪')]);
  expect(wrongScript(mixed,'ar')).toBe(false);
 });
 it('does not judge short files, unknown languages or Indic romanised subtitles',()=>{
  expect(wrongScript(srt(['ወደ እምነት']),'ar')).toBe(false);
  expect(scriptShare(amharic,'xx')).toBeUndefined();
  expect(wrongScript(english,'hi')).toBe(false);
  expect(wrongScript(english,undefined)).toBe(false);
 });
 it('reads ASS dialogue text only, not headers and styles',()=>{
  const ass='[Script Info]\nTitle: Some English Title Here\nScriptType: v4.00+\n\n[V4+ Styles]\nStyle: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,2,2,10,10,10,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n'
   +Array.from({length:20},(_,i)=>`Dialogue: 0,0:00:${String(10+i).padStart(2,'0')}.00,0:00:${String(11+i).padStart(2,'0')}.00,Default,,0,0,0,,{\\an8}أنا آسف جداً، لم أستطع\\Nالوصول إليك`).join('\n');
  expect(cueText(ass)).not.toContain('Arial');
  expect(wrongScript(ass,'ar')).toBe(false);
 });
 it('makes inspection fail so the row is dropped or the backup served',()=>{
  const bad=inspectContent(Buffer.from(amharic),{...DEFAULT_FETCH_OPTIONS,languageHint:'ar'});
  expect(bad.verification.ok).toBe(false);expect(bad.verification.failureCode).toBe('wrong_language');
  expect(inspectContent(Buffer.from(arabic),{...DEFAULT_FETCH_OPTIONS,languageHint:'ar'}).verification.ok).toBe(true);
  expect(inspectContent(Buffer.from(amharic),DEFAULT_FETCH_OPTIONS).verification.ok).toBe(true);
 });
 it('remembers a wrong file per link and language for 24 hours',()=>{
  vi.useFakeTimers();
  rememberWrongLanguage('https://x.example/1.srt','ara');
  expect(knownWrongLanguage('https://x.example/1.srt','ar')).toBe(true);
  expect(knownWrongLanguage('https://x.example/1.srt','en')).toBe(false);
  vi.advanceTimersByTime(24*3600_000+1);
  expect(knownWrongLanguage('https://x.example/1.srt','ar')).toBe(false);
 });
});
