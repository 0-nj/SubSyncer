import {it,expect} from 'vitest';
import {translateBatch} from '../src/ai/provider.js';

it('asks the model for normal Arabic reading order and Arabic punctuation, only when translating to Arabic',async()=>{
 const prompts:string[]=[];
 const fetcher=(async(_url:string,init:RequestInit)=>{
  prompts.push(JSON.parse(String(init.body)).messages[0].content);
  return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({translations:[{id:'1',text:'مرحبا.'}]})}}]}),{status:200,headers:{'Content-Type':'application/json'}});
 }) as unknown as typeof fetch;
 for(const targetLanguage of ['ar','fr'])await translateBatch([{id:'1',text:'Hello.'}] as never,{provider:'openrouter',apiKey:'k',model:'test/model',sourceLanguage:'en',targetLanguage} as never,{fetch:fetcher,sleep:async()=>{}}).catch(()=>undefined);
 expect(prompts[0]).toContain('normal reading order');expect(prompts[0]).toContain('؟');
 expect(prompts.at(-1)).not.toContain('normal reading order');
});
