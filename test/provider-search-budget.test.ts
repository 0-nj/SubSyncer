import {it,expect,vi} from 'vitest';
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {ProviderSearchBudget} from '../src/provider-search-budget.js';
import {ProviderHub} from '../src/providers.js';
import {loadConfig} from '../src/config.js';

it('shares a persistent allowance by provider key, counts reservations before IO, and resets next day',()=>{
 const dir=mkdtempSync(join(tmpdir(),'subsyncer-search-budget-'));
 try{
  const now=Date.UTC(2026,9,15,10),budget=new ProviderSearchBudget(2,dir);
  budget.reserve('subdl','private-key',now);budget.reserve('subdl','private-key',now);
  expect(()=>new ProviderSearchBudget(2,dir).reserve('subdl','private-key',now)).toThrow('Daily search limit');
  expect(()=>budget.reserve('subdl','other-key',now)).not.toThrow();
  expect(()=>budget.reserve('opensubtitles','private-key',now)).not.toThrow();
  expect(()=>budget.reserve('subdl','private-key',now+86400000)).not.toThrow();
  for(const file of readdirSync(dir)){expect(file).toMatch(/^[a-f0-9]{64}\.json$/);expect(readFileSync(join(dir,file),'utf8')).not.toContain('private-key');}
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('limits failed searches too while leaving a separate provider available',async()=>{
 const fetcher=vi.fn<typeof fetch>(async url=>String(url).includes('api.subdl.com')?new Response('',{status:500}):Response.json([{id:1,language:'ar',url:'https://cdn.example/sub.srt',source:'subscene'}]));
 const hub=new ProviderHub(fetcher,undefined,new ProviderSearchBudget(1));
 const config={...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),subdlApiKey:'paid-key'};
 await hub.search(config,'movie','tt123');
 const result=await hub.search({...config,wyzieApiKey:'separate-key'},'movie','tt456');
 expect(fetcher.mock.calls.filter(([u])=>String(u).includes('api.subdl.com'))).toHaveLength(1);
 expect(result.errors.some(e=>e.includes('daily search limit reached'))).toBe(true);
 expect(result.subtitles).toHaveLength(1);
});

it('rests a refused own key instead of asking again on every play',async()=>{
 const fetcher=vi.fn<typeof fetch>(async url=>String(url).includes('api.subdl.com')?new Response('',{status:401}):Response.json([{id:1,language:'ar',url:'https://cdn.example/sub.srt',source:'subscene'}]));
 const hub=new ProviderHub(fetcher,undefined,new ProviderSearchBudget(100));
 const config={...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),subdlApiKey:'refused-key'};
 await hub.search(config,'movie','tt123');
 const result=await hub.search(config,'movie','tt456');
 expect(fetcher.mock.calls.filter(([u])=>String(u).includes('api.subdl.com'))).toHaveLength(1);
 expect(result.errors.some(e=>e.includes('rejected the key'))).toBe(true);
 await hub.search({...config,subdlApiKey:'new-key'},'movie','tt789');
 expect(fetcher.mock.calls.filter(([u])=>String(u).includes('api.subdl.com'))).toHaveLength(2);
});

