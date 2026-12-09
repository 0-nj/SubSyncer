import {it,expect} from 'vitest';
import {translateBatch} from '../src/ai/provider.js';
import {artifactKey} from '../src/ai/service.js';
import {validateAIConfig} from '../src/ai-config.js';
import {validateUserConfig} from '../src/user-config.js';
import {ARABIC_DIALECTS} from '../src/arabic-dialects.js';

async function promptFor(config:Record<string,unknown>):Promise<string>{
 let prompt='';
 const fetcher=(async(_url:string,init:RequestInit)=>{
  prompt=JSON.parse(String(init.body)).messages[0].content;
  return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({translations:[{id:'1',text:'هلا'}]})}}]}),{status:200,headers:{'Content-Type':'application/json'}});
 }) as unknown as typeof fetch;
 await translateBatch([{id:'1',text:'Hello.'}] as never,{provider:'openrouter',apiKey:'k',model:'test/model',sourceLanguage:'en',targetLanguage:'ar',...config} as never,{fetch:fetcher,sleep:async()=>{}}).catch(()=>undefined);
 return prompt;
}

it('lists Fusha plus every Arab League country and Chad',()=>{
 expect(ARABIC_DIALECTS).toHaveLength(18);
 expect(ARABIC_DIALECTS.map(d=>d.code)).toEqual(expect.arrayContaining(['sa','kw','eg','sy','iq','ma','dz','tn','lb','jo','ps','ae','qa','bh','om','ye','sd','ly']));
 expect(ARABIC_DIALECTS.map(d=>d.code)).not.toEqual(expect.arrayContaining(['mr']));
 for(const code of ['mr','td','so','dj','km'])expect(ARABIC_DIALECTS.some(d=>d.code===code)).toBe(false);
});

it('Fusha keeps the Modern Standard Arabic rules',async()=>{
 const prompt=await promptFor({});
 expect(prompt).toContain('Simplified Modern Standard Arabic. No dialect words');
 expect(prompt).toContain('exactly two people or things take the dual');
 expect(prompt).not.toContain('colloquial');
});

it('a dialect replaces the Fusha style with that country’s spoken dialect',async()=>{
 const prompt=await promptFor({dialect:'sa'});
 expect(prompt).toContain('Write in Saudi colloquial Arabic');
 expect(prompt).toContain('the way people from Saudi Arabia really talk');
 expect(prompt).not.toContain('Simplified Modern Standard Arabic');
 expect(prompt).not.toContain('مهلاً');
 // The shared Arabic rules stay.
 expect(prompt).toContain('normal reading order');
 expect(prompt).toContain('word-final ت or ك');
 expect(await promptFor({dialect:'eg'})).toContain('Egyptian colloquial Arabic');
});

it('a dialect has its own cache key and Fusha keys are unchanged',()=>{
 const input={subtitle:'1\n00:00:01,000 --> 00:00:02,000\nHi\n',scopeHash:'x',metadata:{}};
 const base={provider:'openrouter' as const,apiKey:'k',model:'m',sourceLanguage:'auto',targetLanguage:'ar'};
 const fusha=artifactKey({...input,config:base});
 expect(artifactKey({...input,config:{...base,dialect:undefined}})).toBe(fusha);
 expect(artifactKey({...input,config:{...base,dialect:'sa'}})).not.toBe(fusha);
 expect(artifactKey({...input,config:{...base,dialect:'sa'}})).not.toBe(artifactKey({...input,config:{...base,dialect:'kw'}}));
});

it('setup saves a dialect only for Arabic installs',()=>{
 const ai={aiEnabled:true,aiProvider:'openrouter',aiApiKey:'sk-test',aiModel:'test/model'};
 expect(validateAIConfig({...ai,aiArabicDialect:'sa'},'ar')?.dialect).toBe('sa');
 expect(validateAIConfig({...ai,aiArabicDialect:'msa'},'ar')?.dialect).toBeUndefined();
 expect(validateAIConfig({...ai,aiArabicDialect:'sa'},'fr')?.dialect).toBeUndefined();
 expect(()=>validateAIConfig({...ai,aiArabicDialect:'xx'},'ar')).toThrow(/dialect/);
 expect(validateUserConfig({language:'ar',...ai,aiArabicDialect:'KW'}).aiArabicDialect).toBe('kw');
 expect(validateUserConfig({language:'ar',aiArabicDialect:'eg'}).aiArabicDialect).toBe('eg');
 expect(validateUserConfig({language:'fr',...ai,aiArabicDialect:'sa'}).aiArabicDialect).toBeUndefined();
 expect(validateUserConfig({language:'ar',...ai}).aiShowCard).toBeUndefined();
 expect(validateUserConfig({language:'ar',...ai,aiShowCard:true}).aiShowCard).toBe(true);
 expect(validateUserConfig({language:'fr',...ai,aiShowCard:true}).aiShowCard).toBeUndefined();
});
