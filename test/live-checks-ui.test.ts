import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
const script=readFileSync(new URL('../assets/ui/live-checks.js',import.meta.url),'utf8');
class Element {
 value='';type='text';dataset:Record<string,string>={};className='';textContent='';placeholder='';hidden=false;disabled=false;
 children:Element[]=[];listeners:Record<string,()=>void>={};
 addEventListener(name:string,callback:()=>void){this.listeners[name]=callback;}
 setAttribute(){}
 closest(){return this;}
 after(){}
 append(...children:Element[]){this.children.push(...children);}
 querySelector(selector:string){return this.children.find(child=>child.className.split(' ').includes(selector.slice(1)))!;}
}
function setup(responses:Array<()=>Response|Promise<Response>>){
 const input=new Element(),card=new Element(),created:Element[]=[];
 const fetcher=vi.fn(async()=>responses.shift()!());
 const context={
  window:{SubSyncerUI:{locale:'en',setToken(){}}},
  document:{
   getElementById:(id:string)=>id==='subdl-key'?input:null,
   querySelector:(selector:string)=>selector==='[data-source="subdl"]'?card:created.find(el=>selector===`[data-check-for="${el.dataset.checkFor}"]`),
   createElement:()=>{const el=new Element();created.push(el);return el;},addEventListener(){},
  },
  collect:()=>({subdlApiKey:input.value}),fetch:fetcher,AbortSignal,
  addEventListener(){},removeEventListener(){},dispatchEvent(){},
  CustomEvent:class{},queueMicrotask,setTimeout,clearTimeout,
 };
 runInNewContext(script,context);
 const line=created.find(el=>el.dataset.checkFor==='subdl')!;
 const checks=(context.window as unknown as {SubSyncerChecks:{state:(name:string)=>string}}).SubSyncerChecks;
 const type=()=>input.listeners.input!();
 const test=async()=>{line.querySelector('.check-test').listeners.click!();await new Promise<void>(resolve=>setImmediate(resolve));};
 input.value='unchanged-key';type();
 return {input,line,checks,fetcher,type,test};
}
describe('connection check UI recovery',()=>{
 it.each([
  ['website error',()=>Response.json({err:'Unavailable'},{status:503})],
  ['origin rejection',()=>Response.json({err:'Invalid origin'},{status:403})],
  ['rate limit',()=>Response.json({err:'Too many checks'},{status:429})],
  ['unexpected payload',()=>Response.json({valid:false})],
  ['gateway HTML',()=>new Response('<html>Try later</html>')],
  ['network error',()=>Promise.reject(Error('Offline'))],
  ['provider outage',()=>Response.json({kind:'subdl',valid:false,transient:true})],
 ])('can retry the same key after %s without refreshing',async(_name,response)=>{
  const ui=setup([response,()=>Response.json({kind:'subdl',valid:true})]);
  await ui.test();expect(ui.checks.state('subdl')).toBe('unreachable');
  expect(ui.line.querySelector('.check-text').textContent).toContain('Couldn’t verify');
  expect(ui.line.querySelector('.check-test').disabled).toBe(false);
  await ui.test();expect(ui.checks.state('subdl')).toBe('valid');expect(ui.fetcher).toHaveBeenCalledTimes(2);
 });
 it('shows a refused key red again without asking, and Test still asks again (a key activated later can pass)',async()=>{
  const ui=setup([()=>Response.json({kind:'subdl',valid:false}),()=>Response.json({kind:'subdl',valid:true})]);
  await ui.test();expect(ui.checks.state('subdl')).toBe('invalid');
  ui.input.value='';ui.type();ui.input.value='unchanged-key';ui.type();expect(ui.checks.state('subdl')).toBe('invalid');
  await ui.test();expect(ui.checks.state('subdl')).toBe('valid');
 });
});
describe('automatic checks (2026-11-20)',()=>{
 it('checks a complete-looking key once after typing stops, never a short one, never the same value twice, at most four times',async()=>{
  vi.useFakeTimers();
  try{
   const ui=setup(Array.from({length:10},()=>()=>Response.json({kind:'subdl',valid:false})));
   const settle=async()=>{await vi.advanceTimersByTimeAsync(1300);await vi.runAllTimersAsync();};
   await settle();expect(ui.fetcher).toHaveBeenCalledTimes(0); // 'unchanged-key' is too short to look complete
   ui.input.value='k'.repeat(30);ui.type();await vi.advanceTimersByTimeAsync(600);ui.input.value='k'.repeat(31);ui.type();
   await vi.advanceTimersByTimeAsync(600);expect(ui.fetcher).toHaveBeenCalledTimes(0); // still typing
   await settle();expect(ui.fetcher).toHaveBeenCalledTimes(1);expect(ui.checks.state('subdl')).toBe('invalid');
   ui.input.value='';ui.type();ui.input.value='k'.repeat(31);ui.type();await settle();
   expect(ui.fetcher).toHaveBeenCalledTimes(1);expect(ui.checks.state('subdl')).toBe('invalid');
   for(let i=0;i<5;i++){ui.input.value='m'.repeat(20)+i;ui.type();await settle();}
   expect(ui.fetcher).toHaveBeenCalledTimes(4);expect(ui.checks.state('subdl')).toBe('untested');
  }finally{vi.useRealTimers();}
 });
});
