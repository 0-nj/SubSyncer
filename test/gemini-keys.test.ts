import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { translateBatch, AIProviderError } from '../src/ai/provider.js';
import { validateAIConfig, validateAIProvider } from '../src/ai-config.js';
import { UserConfigStore, validateUserConfig, applyUserConfig } from '../src/user-config.js';
import { loadConfig } from '../src/config.js';
import { GEMINI_FREE_MODELS, geminiKeys, isFreeGeminiModel } from '../src/ai-models.js';
import { AITranslationService } from '../src/ai/service.js';
const keys=['first-private-key','second-private-key','third-private-key'];
const config={provider:'gemini' as const,apiKey:keys[0]!,apiKeys:keys,model:'gemini-2.5-flash',sourceLanguage:'en',targetLanguage:'ar'};
const cues=[{id:1,text:'Hello',start:1000,end:2000}];
const success=()=>Response.json({candidates:[{content:{parts:[{text:JSON.stringify({translations:[{id:1,text:'مرحبا'}]})}]},finishReason:'STOP'}]});
const dirs:string[]=[];
afterEach(()=>{dirs.splice(0).forEach(dir=>rmSync(dir,{recursive:true,force:true}));});
describe('Gemini key failover',()=>{
 it('ignores retired glossary and cross-provider backup settings while retaining five Gemini keys',()=>{
  const five=[...keys,'fourth-key','fifth-key'],retired={aiGlossary:'Walter = والتر',aiFallbackEnabled:true,aiFallbackModel:'paid/backup',aiFallbackSpendLimitUsd:.25};
  const raw={aiEnabled:true,aiProvider:'gemini',aiApiKey:five[0],aiGeminiKeys:five,aiOpenRouterKey:'old-backup-key',aiModel:'gemini-2.5-flash',aiSourceLanguage:'en',...retired};
  const saved=validateUserConfig(raw),base=loadConfig({PUBLIC_MODE:'true'});
  expect(saved.aiGeminiKeys).toEqual(five);expect(saved).not.toHaveProperty('aiGlossary');expect(saved).not.toHaveProperty('aiFallbackEnabled');
  const restored=applyUserConfig(base,Object.assign(saved,retired)).ai!;
  expect(restored.apiKeys).toEqual(five);expect(restored).not.toHaveProperty('glossary');expect(restored).not.toHaveProperty('fallback');
 });
 it.each([401,403,429,503])('tries the next Gemini key after HTTP %i without changing models',async status=>{
  const fetcher=vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('',{status})).mockResolvedValueOnce(success());
  expect(await translateBatch(cues,config,{fetch:fetcher,retries:0,sleep:async()=>{}})).toEqual(['مرحبا']);
  expect(fetcher.mock.calls.map(call=>new Headers(call[1]?.headers).get('x-goog-api-key'))).toEqual(keys.slice(0,2));
  expect(new Set(fetcher.mock.calls.map(call=>String(call[0]))).size).toBe(1);
  expect(fetcher.mock.calls.every(call=>!String(call[0]).includes('private-key'))).toBe(true);
 });
 it('fails over network failures, bounds attempts, and returns sanitized errors',async()=>{
  const fetcher=vi.fn<typeof fetch>(async()=>{throw Error(keys[0]);});
  await expect(translateBatch(cues,config,{fetch:fetcher,retries:0})).rejects.toThrow('AI provider connection failed');
  expect(fetcher).toHaveBeenCalledTimes(3);
 });
 it('does not rotate on a bad request or malformed completion and keeps OpenRouter on one key',async()=>{
  for(const provider of ['gemini','openrouter'] as const){
   const fetcher=vi.fn<typeof fetch>(async()=>new Response('',{status:provider==='gemini'?400:401}));
   await expect(translateBatch(cues,{...config,provider},{fetch:fetcher,retries:0})).rejects.toBeInstanceOf(AIProviderError);
   expect(fetcher).toHaveBeenCalledTimes(1);
   if(provider==='openrouter')expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe('Bearer '+keys[0]);
  }
  const malformed=vi.fn<typeof fetch>(async()=>Response.json({candidates:[]}));
  await expect(translateBatch(cues,config,{fetch:malformed,retries:0})).rejects.toThrow();expect(malformed).toHaveBeenCalledTimes(1);
 });
 it('accepts a usable backup during unbilled model verification, rejects paid-only models',async()=>{
  const fetcher=vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('',{status:403})).mockResolvedValueOnce(Response.json({supportedGenerationMethods:['generateContent']}));
  expect((await validateAIProvider({...config,sharePublic:true},fetcher)).valid).toBe(true);
  expect(fetcher.mock.calls.every(call=>!call[1]?.body && !call[1]?.method)).toBe(true);
  expect((await validateAIProvider({...config,model:'gemini-3.1-pro-preview',sharePublic:true},fetcher)).valid).toBe(false);
  expect(fetcher).toHaveBeenCalledTimes(2);
 });
});
describe('Gemini Auto model',()=>{
 const auto={...config,model:'auto'},daily=()=>new Response(JSON.stringify({error:{status:'RESOURCE_EXHAUSTED',details:[{violations:[{quotaId:'GenerateRequestsPerDayPerProjectPerModel-FreeTier'}]}]}}),{status:429});
 const modelOf=(call:Parameters<typeof fetch>)=>String(call[0]).split('/models/')[1]!.split(':')[0];
 it('uses 3.8 Flash on every key before 3.5 Flash-Lite once the daily quota is gone',async()=>{
  const fetcher=vi.fn<typeof fetch>().mockResolvedValueOnce(daily()).mockResolvedValueOnce(daily()).mockResolvedValueOnce(daily()).mockResolvedValueOnce(success());
  expect(await translateBatch(cues,auto,{fetch:fetcher,retries:0,sleep:async()=>{}})).toEqual(['مرحبا']);
  expect(fetcher.mock.calls.map(modelOf)).toEqual(['gemini-3.8-flash','gemini-3.8-flash','gemini-3.8-flash','gemini-3.5-flash-lite']);
  expect(new Headers(fetcher.mock.calls[3]?.[1]?.headers).get('x-goog-api-key')).toBe(keys[0]);
 });
 it('retries 3.8 Flash on a per-minute limit instead of dropping to Flash-Lite',async()=>{
  const fetcher=vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('{}',{status:429})).mockResolvedValueOnce(success());
  expect(await translateBatch(cues,{...auto,apiKeys:undefined},{fetch:fetcher,retries:2,sleep:async()=>{}})).toEqual(['مرحبا']);
  expect(fetcher.mock.calls.map(modelOf)).toEqual(['gemini-3.8-flash','gemini-3.8-flash']);
 });
 it('drops to Flash-Lite after one 3 s retry when 3.8 Flash is overloaded (503), on any key, and starts there next time',async()=>{
  // The busy mark is module-wide: set it ten minutes in the past so it has expired for the tests after this one.
  const clock=vi.spyOn(Date,'now').mockReturnValue(Date.now()-10*60_000);
  try{
  const busy=()=>new Response('{"error":{"code":503,"status":"UNAVAILABLE"}}',{status:503}),waits:number[]=[];
  const fetcher=vi.fn<typeof fetch>().mockResolvedValueOnce(busy()).mockResolvedValueOnce(busy()).mockResolvedValueOnce(success()).mockResolvedValueOnce(success());
  expect(await translateBatch(cues,auto,{fetch:fetcher,retries:2,sleep:async(ms:number)=>{waits.push(ms);}})).toEqual(['مرحبا']);
  expect(fetcher.mock.calls.map(modelOf)).toEqual(['gemini-3.8-flash','gemini-3.8-flash','gemini-3.5-flash-lite']);
  expect(fetcher.mock.calls.map(call=>new Headers(call[1]?.headers).get('x-goog-api-key'))).toEqual([keys[0],keys[0],keys[0]]);
  expect(waits).toEqual([3000]);
  // The next batch does not wait on the busy model again.
  expect(await translateBatch(cues,auto,{fetch:fetcher,retries:2,sleep:async()=>{}})).toEqual(['مرحبا']);
  expect(modelOf(fetcher.mock.calls[3]!)).toBe('gemini-3.5-flash-lite');
  }finally{clock.mockRestore();}
 });
 it('never sends "auto" as a model and keeps fixed models on one model',async()=>{
  const fetcher=vi.fn<typeof fetch>(async()=>daily());
  await expect(translateBatch(cues,{...config,model:'gemini-3.8-flash'},{fetch:fetcher,retries:0})).rejects.toBeInstanceOf(AIProviderError);
  expect(new Set(fetcher.mock.calls.map(modelOf))).toEqual(new Set(['gemini-3.8-flash']));
  const both=vi.fn<typeof fetch>(async()=>daily());
  await expect(translateBatch(cues,auto,{fetch:both,retries:0})).rejects.toBeInstanceOf(AIProviderError);
  expect(both.mock.calls.map(modelOf).every(m=>m!=='auto')).toBe(true);expect(both).toHaveBeenCalledTimes(9);
 });
 it('offers Auto first, hides retired models, and still accepts them for saved installs',async()=>{
  expect(GEMINI_FREE_MODELS.map(m=>m.id)).toEqual(['auto','gemini-3.8-flash','gemini-3.5-flash-lite']);
  for(const id of ['auto','gemini-2.5-flash','gemini-3.6-flash'])expect(isFreeGeminiModel(id)).toBe(true);
  const fetcher=vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('',{status:404})).mockResolvedValueOnce(new Response('',{status:404})).mockResolvedValueOnce(new Response('',{status:404})).mockResolvedValueOnce(Response.json({supportedGenerationMethods:['generateContent']}));
  expect((await validateAIProvider({...auto,sharePublic:true},fetcher)).valid).toBe(true);
  expect(fetcher.mock.calls.map(c=>String(c[0]).split('/models/')[1])).toEqual(['gemini-3.8-flash','gemini-3.8-flash','gemini-3.8-flash','gemini-3.5-flash-lite']);
 });
});
it('bounds, deduplicates and validates key pools and encrypts both providers independently',()=>{
 expect(geminiKeys([keys[0],keys[0],keys[1]])).toEqual(keys.slice(0,2));
 for(const value of [[...keys,...keys],['bad\nkey'],[''],[1]])expect(()=>geminiKeys(value)).toThrow();
 const raw={aiEnabled:true,aiProvider:'gemini',aiApiKey:keys[0],aiGeminiKeys:keys,aiOpenRouterKey:'router-secret',aiModel:config.model,aiSourceLanguage:'en'};
 expect(validateAIConfig(raw,'ar')?.apiKeys).toEqual(keys);
 const dir=mkdtempSync(join(tmpdir(),'subsyncer-pool-'));dirs.push(dir);
 const store=new UserConfigStore(dir),token=store.save(validateUserConfig(raw));
 const disk=readFileSync(join(dir,token+'.json'));
 for(const key of [...keys,'router-secret'])expect(disk.includes(Buffer.from(key))).toBe(false);
 const restored=new UserConfigStore(dir).get(token)!;
 expect(restored.aiGeminiKeys).toEqual(keys);expect(restored.aiOpenRouterKey).toBe('router-secret');
 const switched=validateUserConfig({...restored,aiProvider:'openrouter',aiApiKey:restored.aiOpenRouterKey,aiModel:'vendor/model'});
 expect(applyUserConfig(loadConfig({PUBLIC_MODE:'true'}),switched).ai).not.toHaveProperty('apiKeys');
 expect(switched.aiGeminiKeys).toEqual(keys);
});
it('lists only documented free-tier Gemini text models and omits all keys from artifact metadata',async()=>{
 expect(GEMINI_FREE_MODELS.every(model=>model.free && isFreeGeminiModel(model.id))).toBe(true);
 expect(isFreeGeminiModel('gemini-3.1-pro-preview')).toBe(false);
 const dir=mkdtempSync(join(tmpdir(),'subsyncer-pool-cache-'));dirs.push(dir);
 const service=new AITranslationService({cacheDir:dir,fetch:async()=>success()});
 const artifact=await service.translate({subtitle:'1\n00:00:01,000 --> 00:00:02,000\nHello',config,scope:'pool-user',metadata:{title:keys[1],release:keys[2]}});
 expect(artifact.metadata).toEqual({});
 for(const key of keys)expect(JSON.stringify(artifact)).not.toContain(key);
});
