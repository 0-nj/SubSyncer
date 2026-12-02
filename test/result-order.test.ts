import {expect,it} from 'vitest';
import {orderSubtitleResults} from '../src/result-order.js';
it('ranks by verified URLs and keeps ties stable while renumbering labels',()=>{
 const rows=[{id:'01. unchecked',label:'01. unchecked',url:'a',lang:'ara'},{id:'02. sync fixed',label:'02. sync fixed',url:'b',lang:'ara'},{id:'03. partial',url:'c',lang:'ara'},{id:'04. confirmed',url:'d',lang:'ara'}];
 const result=orderSubtitleResults(rows,new Set(['b','d']),'en');expect(result.map(r=>r.url)).toEqual(['b','d','a','c']);expect(result[0]?.id).toBe('1. sync fixed');expect(result[0]?.label).toBe('1. sync fixed');expect(rows[0]?.id).toBe('01. unchecked');
});
it('does not trust status words in labels and preserves custom IDs and Arabic numbering',()=>{
 const rows=[{id:'١. sync fixed',url:'a',lang:'ara'},{id:'٢. confirmed',url:'b',lang:'ara'},{id:'custom ID',url:'c',lang:'ara'}];
 const result=orderSubtitleResults(rows,new Set(['b']),'ar');expect(result[0]?.id).toBe('١. confirmed');expect(result[1]?.id).toBe('٢. sync fixed');expect(result[2]?.id).toBe('custom ID');
});
it('counts supplemental AI inside the total and always lists it after human subtitles',()=>{
 const regular=Array.from({length:12},(_,i)=>({id:`✍🏻 ${String(i+1).padStart(2,'0')}. AI title`,url:`r${i}`,lang:'ara'}));
 const ai=Array.from({length:3},(_,i)=>({id:`${i+13}. translation`,url:`ai${i}`,lang:'ara'}));
 const result=orderSubtitleResults([...regular,...ai],new Set(['r10','ai2']),'en',false,{maxResults:8,aiUrls:new Set(ai.map(r=>r.url))});
 expect(result).toHaveLength(8);expect(result.filter(r=>r.url.startsWith('r'))).toHaveLength(6);
 expect(result.map(r=>r.url)).toEqual(['r10','r0','r1','r2','r3','r4','ai2','ai0']);
 expect(result[0]?.id).toBe('✍🏻 1. AI title');
});
it('caps the complete list and removes duplicate merged URLs',()=>{
 const rows=[{id:'1. a',url:'a',lang:'ar'},{id:'2. duplicate',url:'a',lang:'ara'},{id:'3. b',url:'b',lang:'ara'},{id:'4. c',url:'c',lang:'en'},{id:'5. d',url:'d',lang:'eng'}];
 expect(orderSubtitleResults(rows,new Set(),'en',false,{maxResults:1,aiUrls:new Set()}).map(r=>r.url)).toEqual(['a']);
});
it('orders merged fallbacks by measured confidence before applying the result cap',()=>{
 const rows=['unchecked','mismatch','partial','confirmed','partial-two'].map((url,i)=>({id:`${i+1}. ${url}`,url,lang:'ara'}));
 const tiers=new Map([['unchecked',1],['mismatch',0],['partial',2],['confirmed',3],['partial-two',2]]);
 const result=orderSubtitleResults(rows,new Set(['confirmed']),'en',false,{maxResults:4,aiUrls:new Set(),timingTiers:tiers});
 expect(result.map(r=>r.url)).toEqual(['confirmed','partial','partial-two','unchecked']);
 expect(result.map(r=>r.id)).toEqual(['1. confirmed','2. partial','3. partial-two','4. unchecked']);
});

it.each([2,4,6,8,10])('keeps %i as a total including AI options',maxResults=>{
 const regular=Array.from({length:12},(_,i)=>({id:String(i),url:'r'+i,lang:'ar'}));
 const ai=Array.from({length:2},(_,i)=>({id:'AI '+i,url:'ai'+i,lang:'ar'}));
 const result=orderSubtitleResults([...regular,...ai],new Set(),'en',false,{maxResults,aiUrls:new Set(ai.map(r=>r.url))});
 expect(result).toHaveLength(maxResults);expect(result.filter(r=>r.url.startsWith('ai'))).toHaveLength(2);
});

it('keeps a verified AI row below unchecked human subtitles',()=>{
 const rows=[{id:'1. human',url:'h1',lang:'ara'},{id:'2. human',url:'h2',lang:'ara'},{id:'3. AI',url:'ai',lang:'ara'}];
 const result=orderSubtitleResults(rows,new Set(['ai']),'en',false,{maxResults:8,aiUrls:new Set(['ai'])});
 expect(result.map(r=>r.url)).toEqual(['h1','h2','ai']);
});
it('lists finished AI translations after human subtitles without counting them as AI offers',()=>{
 const rows=[{id:'1. shared AI',url:'shared',lang:'ara'},{id:'2. human',url:'h1',lang:'ara'},{id:'3. human',url:'h2',lang:'ara'},{id:'4. offer',url:'offer',lang:'ara'}];
 const result=orderSubtitleResults(rows,new Set(['shared']),'en',false,{maxResults:4,aiUrls:new Set(['offer']),machineUrls:new Set(['shared'])});
 expect(result.map(r=>r.url)).toEqual(['h1','h2','shared','offer']);
});
