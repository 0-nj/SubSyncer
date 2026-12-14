import {expect,it} from 'vitest';
import {loadConfig} from '../src/config.js';
import {applyUserConfig,validateUserConfig} from '../src/user-config.js';
import {runPipeline} from '../src/pipeline.js';
import {orderSubtitleResults} from '../src/result-order.js';

it('still reads saved synced-only choices but no longer applies them (the setup option was removed)',()=>{
 const base=loadConfig({PUBLIC_MODE:'true'});
 for(const value of [true,false]){
  const saved=validateUserConfig({preferSynced:value});
  expect(saved.preferSynced).toBe(value);
  expect(applyUserConfig(base,saved).preferSynced).toBe(false);
 }
 expect(applyUserConfig(base,{...validateUserConfig({}),preferSynced:undefined}).preferSynced).toBe(false);
 for(const bad of ['true',1,null,{}])expect(()=>validateUserConfig({preferSynced:bad})).toThrow('Invalid synced subtitles setting');
});
it('filters final combined results using measured readiness and renumbers after hiding rows',()=>{
 const rows=[{id:'01. unchecked',label:'01. unchecked',url:'a',lang:'ar'},{id:'02. partial match',label:'02. partial match',url:'b',lang:'ara'},{id:'03. in sync',label:'03. in sync',url:'c',lang:'ara'},{id:'04. sync fixed',label:'04. sync fixed',url:'d',lang:'ar'},{id:'05. AI offer',url:'e',lang:'ara'}];
 expect(orderSubtitleResults(rows,new Set(['c','d']),'en',true).map(r=>r.url)).toEqual(['c','d']);
 expect(orderSubtitleResults(rows,new Set(['c','d']),'en',true)[0]?.label).toBe('1. in sync');
 expect(orderSubtitleResults(rows,new Set(['c','d']),'en',false)).toHaveLength(5);
 expect(orderSubtitleResults(rows,new Set(),'en',true)).toEqual(rows);
 expect(orderSubtitleResults([],new Set(),'en',true)).toEqual([]);
});
it('keeps fallback matches for a language that has no ready result',()=>{
 const rows=[{id:'١. متزامنة',url:'a',lang:'ara'},{id:'٢. جزئية',url:'b',lang:'ar'},{id:'٣. unconfirmed',url:'c',lang:'en'}];
 const result=orderSubtitleResults(rows,new Set(['a']),'ar',true);
 expect(result.map(r=>r.url)).toEqual(['a','c']);expect(result[1]?.id).toBe('٢. unconfirmed');
});

let seed=314159,t=10;
const timeline=Array.from({length:90},()=>{seed=seed*16807%2147483647;t+=2+seed%500/100;return t;});
const clock=(s:number)=>{const ms=Math.round(s*1000);return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');};
const body=(delta:number,text:string)=>timeline.map((s,i)=>`${i+1}\n${clock(s+delta)} --> ${clock(s+delta+1)}\n${text} ${i}`).join('\n\n');
// SubDL rows are download-limited (providers.ts): with the timing ready only the first is checked, the other waits for a pick.
const rows=[{id:'good',lang:'ar',url:'https://subs.example/good.srt',source:'subdl',downloadLimited:true},{id:'unknown',lang:'ar',url:'https://subs.example/unknown.srt',source:'subdl',downloadLimited:true}];
const config={...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),resultLocale:'en' as const,resultFormat:'{sync}'};
const reference={timeline,source:'embedded' as const,method:'mkv-index' as const,bytesRead:100};
for(const offset of [0,3])it(`shows only measured ${offset?'correctable':'in-sync'} subtitles before applying the result cap`,async()=>{
 const identity={timingReference:reference,localSubtitles:new Map(rows.map(row=>[row.url,body(offset,row.id==='good'?'حوار عربي':'نص آخر')])),deferTiming:true,onSelection:()=>undefined};
 const all=await runPipeline(rows,{}, {...config,preferSynced:false},identity);
 expect(all.subtitles).toHaveLength(2);
 const filtered=await runPipeline(rows,{}, {...config,preferSynced:true},identity);
 expect(filtered.subtitles).toHaveLength(1);expect(filtered.readyUrls).toHaveLength(1);
 expect(filtered.subtitles[0]?.label).toBe(offset?'🟢 sync fixed':'🟢 in sync');
 const capped=await runPipeline(rows,{}, {...config,preferSynced:true,maxResults:1},identity);
 expect(capped.subtitles).toHaveLength(1);expect(capped.readyUrls).toHaveLength(1);
});
it('retains unconfirmed results when no trusted timing reference exists',async()=>{
 const result=await runPipeline(rows,{}, {...config,preferSynced:true},{localSubtitles:new Map(rows.map(row=>[row.url,body(0,row.id==='good'?'حوار عربي':'نص آخر')])),deferTiming:true,onSelection:()=>undefined});
 expect(result.subtitles).toHaveLength(2);expect(result.readyUrls).toHaveLength(0);
 expect(result.subtitles.every(row=>row.label?.startsWith('🟡 unconfirmed'))).toBe(true);
});

it('offers 4, 6 and 8 total results with a default of 6 and normalizes retired choices',()=>{
 const base=loadConfig({PUBLIC_MODE:'true'});
 expect(base.maxResults).toBe(6);expect(validateUserConfig({}).maxResults).toBe(6);
 for(const maxResults of [2,4,6,8,10])expect(applyUserConfig(base,validateUserConfig({maxResults})).maxResults).toBe(maxResults);
 for(const maxResults of [1,12]){
  expect(()=>validateUserConfig({maxResults})).toThrow('Maximum results must be 2, 4, 6, 8 or 10');
  expect(applyUserConfig(base,{...validateUserConfig({}),maxResults}).maxResults).toBe(6);
 }
});
