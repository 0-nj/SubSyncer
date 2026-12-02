import {expect,it} from 'vitest';
import {buildAIResultLabel,buildRowLabel,buildWyzieAIResultLabel,formatResultLabel,timingDescription} from '../src/label/label.js';
import {timingReady} from '../src/label/timing.js';
import type {Candidate} from '../src/types.js';
const candidate:Candidate={raw:{id:'a',lang:'ar',url:'https://subs.example/a',title:'sync fixed'},parsed:{parser:'none',confidence:0,sdh:false,dub:false},releaseText:'Example',score:0,reasons:[],verification:{ok:true,status:200,timingAnchored:true,timingSource:'embedded' as const,offset:0,rate:1,agreement:.9,runnerUp:0,differentCut:false,groupConsistent:true,maxMovement:0}};
it.each(['en','ar'] as const)('renders green, yellow and red status indicators in %s without changing timing evidence',locale=>{
 const partial={...candidate,verification:{...candidate.verification!,agreement:.55,groupConsistent:false}};
 const unknown={...candidate,verification:undefined};
 const mismatch={...candidate,verification:{...candidate.verification!,differentCut:true}};
 const cases:Array<[Candidate,string]>=[[candidate,'🟢'],[{...candidate,reasons:['timing corrected']},'🟢'],[partial,'🟡'],[unknown,'🟡'],[mismatch,'🔴']];
 for(const [row,color] of cases){
  expect(formatResultLabel(row,0,1,locale,'{sync}').includes(color+' ')).toBe(true);
  const full=buildRowLabel(row,0,1,locale);expect(full.match(/[🟢🟡🔴]/gu)).toHaveLength(1);expect(full).toContain(color);
 }
 expect(timingDescription(candidate)).toBe('in sync');expect(timingReady(partial.verification,true)).toBe(false);
 expect(timingReady(mismatch.verification,true)).toBe(false);
 expect(formatResultLabel(unknown,0,1,locale,'{title}')).toBe('✍🏻 sync fixed');
});
it('uses origin markers in compact offers and retains providers in source formats',()=>{
 for(const provider of ['gemini','openrouter'])for(const locale of ['en','ar'] as const){
  const name=provider==='gemini'?'Gemini':'OpenRouter';
  for(const format of [undefined,'{rank}. {language} · {sync} · {percent}','{source} · {sync}']){
   const label=buildAIResultLabel(provider,'Example.2025.mkv',locale,0,1,[],format);
   if(format?.includes('{language}')){expect(label).toContain('(🤖)');expect(label).not.toContain(name);}else{expect(label).toContain(name);expect(label.split(name)).toHaveLength(2);}
   expect(label).toContain('🟡');expect(label).not.toContain('🟢');expect(label).not.toContain('· ·');
  }
 }
 expect(buildWyzieAIResultLabel(false,'en')).toContain('🟡 timing unconfirmed');
 expect(buildWyzieAIResultLabel(true,'en','in sync')).toContain('🟢 in sync');
 expect(buildWyzieAIResultLabel(true,'ar','partial match')).toContain('🟡 تطابق جزئي');
 expect(buildWyzieAIResultLabel(true,'en','timing mismatch · different cut')).toContain('🔴 timing mismatch');
});
