import {describe,expect,it} from 'vitest';
import {hiddenAsAi} from '../src/provider-ai.js';
const row=(extra:Record<string,unknown>={})=>({id:'subdl:1',url:'https://s.example/file/a.srt',lang:'ar',releaseName:'The.Batman.2022.1080p',upstream:'subdl',origin:'first-party' as const,...extra});
const on={hideProviderAi:true};
describe('hide AI subtitles',()=>{
 it('hides every kind of AI row',()=>{
  for(const extra of [{providerAi:true},{machineTranslated:true},{sharedAi:true,id:'shared-ai:x',origin:'builtin'},{wyzieAiCached:true},{upstream:'subtitlecat'},{upstream:'wyzie-subtitlecat'},{source:'Subtitle Cat'},{url:'https://www.subtitlecat.com/subs/1/x-ar.srt'},{releaseName:'The.Batman.2022 (AI)'}])
   expect(hiddenAsAi(row(extra),on),JSON.stringify(extra)).toBe(true);
 });
 it('keeps human rows, and everything when off',()=>{
  expect(hiddenAsAi(row(),on)).toBe(false);
  expect(hiddenAsAi(row({releaseName:'The.AI.Movie.2024.1080p.WEB-DL'}),on)).toBe(false);
  expect(hiddenAsAi(row({providerAi:true,upstream:'subtitlecat'}),{})).toBe(false);
 });
 it('own translations stay only with an own AI key',()=>{
  const own=row({id:'own-ai:1',origin:'builtin',machineTranslated:true,sharedAi:true});
  expect(hiddenAsAi(own,{...on,ai:{}})).toBe(false);
  expect(hiddenAsAi(own,{...on,ai:{builtin:true}})).toBe(true);
  expect(hiddenAsAi(own,on)).toBe(true);
 });
});
