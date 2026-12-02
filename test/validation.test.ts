import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { mkdtempSync,readdirSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ProviderHub } from '../src/providers.js';
import { createApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { UserConfigStore,validateUserConfig,applyUserConfig } from '../src/user-config.js';
import { encodeUrlConfig } from '../src/config-url.js';
/** A stand-in for the operator's COMMUNITY_SUBTITLES_BASE (its real value carries a token). */
const COMMUNITY_BASE='https://community.example/token-path';
afterEach(()=>vi.unstubAllEnvs());
import { INCLUDED_OPENSUBTITLES } from '../src/included-sources.js';
// the new keyless sources would ask these tests' fetch mocks for every title
beforeEach(()=>vi.stubEnv('DISABLED_SOURCES','tsukihime,aninzb,thesubtitledb,moviesubtitles,subtitulamos,altyazidb'));afterEach(()=>vi.unstubAllEnvs());
const base=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'});
const json=(x:unknown)=>new Response(JSON.stringify(x));
const srt='1\n00:00:15,000 --> 00:00:17,000\nمرحبا\n';
// Isolate configured provider checks from the included-source defaults.
const config=(r:Record<string,unknown>)=>({...base,...r,langPref:['ar','ara','arabic'],upstreamBases:(r.upstreams as string[]??[]).map(u=>u.replace(/\/manifest\.json$/,''))});
describe('authenticated provider validation',()=>{
 it.each([
  ['provider outage',()=>new Response('Unavailable',{status:503})],
  ['rate limit',()=>new Response('Slow down',{status:429})],
  ['temporary access block',()=>new Response('<html>Access blocked</html>',{status:403})],
  ['gateway HTML',()=>new Response('<html>Try later</html>')],
  ['malformed JSON',()=>new Response('{')],
  ['missing payload',()=>json(null)],
  ['unexpected schema',()=>json({status:true})],
  ['logical outage',()=>json({status:false,error:'Temporarily unavailable'})],
  ['quota exhausted',()=>json({status:false,error:'API key quota exceeded'})],
  ['network failure',()=>{throw Error('Connection reset');}],
 ])('keeps uncertain SubDL failures retryable: %s',async(_name,response)=>{
  let healthy=false;
  const hub=new ProviderHub((async()=>healthy?json({status:true,subtitles:[],results:[]}):response()) as typeof fetch);
  expect((await hub.validate(config({subdlApiKey:'unchanged-key'})))[0]).toMatchObject({valid:false,transient:true});
  healthy=true;
  expect((await hub.validate(config({subdlApiKey:'unchanged-key'})))[0]).toMatchObject({valid:true});
 });
 it.each([
  ()=>new Response('Unauthorized',{status:401}),
  ()=>new Response(JSON.stringify({error:'Invalid API key'}),{status:403}),
  ()=>json({status:false,error:'Invalid key'}),
  ()=>json({status:false,error:'API key is not valid'}),
  ()=>json({status:false,code:'invalid_api_key'}),
  // What SubDL actually answers for a wrong key (2026-11-20).
  ()=>new Response(JSON.stringify({status:false,statusCode:403,error:'not_authorized',message:'Not Authorized'}),{status:403}),
 ])('keeps explicit SubDL credential rejections invalid',async(response)=>{
  const hub=new ProviderHub((async()=>response()) as typeof fetch);
  const result=(await hub.validate(config({subdlApiKey:'bad-key'})))[0];
  expect(result?.valid).toBe(false);expect(result?.transient).not.toBe(true);
 });
 it('does not make network requests or consume provider allowance for built-in-only setup',async()=>{
  const fetcher=vi.fn(async()=>{throw Error('Built-in source validation must not request the network');});
  const hub=new ProviderHub(fetcher as typeof fetch);
  const c=applyUserConfig(base,validateUserConfig({}));
  expect(c.communityToken).toBe('shared');expect(c.subtitlecat).toBe(true);expect(c.upstreamBases).toContain(INCLUDED_OPENSUBTITLES);
  expect(await hub.validate(c)).toEqual([]);expect(fetcher).not.toHaveBeenCalled();
 });
 it('checks a custom addon and credentialed provider while skipping all included sources',async()=>{
  const requests:string[]=[];
  const hub=new ProviderHub((async(url)=>{
   const u=String(url);requests.push(u);
   if(u.startsWith('https://sub.wyzie.io/'))return json({key:{valid:true},available:['charlie']});
   if(u==='https://addon.example/manifest.json')return json({resources:['subtitles'],types:['movie']});
   if(u.startsWith('https://addon.example/subtitles/'))return json({subtitles:[{lang:'ara',url:'https://cdn.example/sub.srt'}]});
   if(u==='https://cdn.example/sub.srt')return new Response(srt);
   throw Error('Unexpected built-in request');
  }) as typeof fetch);
  const c=applyUserConfig(base,validateUserConfig({wyzieApiKey:'valid',upstreams:['https://addon.example/manifest.json']}));
  const results=await hub.validate(c);
  expect(results.map(result=>result.name)).toEqual(['Wyzie','Subtitle addon 2']);
  expect(results.every(result=>result.valid)).toBe(true);expect(requests).toHaveLength(4);
  expect(requests.some(url=>url.includes('subtitlecat') || url.startsWith(INCLUDED_OPENSUBTITLES) || url.startsWith(COMMUNITY_BASE))).toBe(false);
 });
 it('bypasses cached OpenSubtitles search results when validating a key',async()=>{
  const hub=new ProviderHub((async(url,init)=>{
   const q=new URL(String(url)).searchParams;
   // Simulate a cached anonymous response, with credential rejection at origin.
   if(!q.has('subsyncar_validation')) return json({data:[]});
   expect(q.get('subsyncar_validation')).toMatch(/^[a-f0-9]{24}$/);
   expect(new Headers(init?.headers).get('Cache-Control')).toBe('no-cache');
   return new Response(JSON.stringify({message:'You cannot consume this service'}),{status:403});
  }) as typeof fetch);
  expect((await hub.validate(config({opensubtitlesApiKey:'invalid'})))[0]?.valid).toBe(false);
 });
 it.each([
  [{subdlApiKey:'bad'},{status:false,error:'Invalid key',subtitles:[],results:[]}],
  [{subsourceApiKey:'bad'},{error:'Invalid key',data:[]}],
  [{opensubtitlesApiKey:'bad'},{message:'Rejected'}],
  [{wyzieApiKey:'bad'},{key:{valid:false},available:['charlie']}],
  [{wyzieApiKey:'unverified'},{key:{valid:null},available:['charlie']}],
  [{wyzieApiKey:'unavailable'},{key:{valid:true},available:[]}],
 ])('rejects logical failures in HTTP 200 responses',async(input,response)=>{
  const hub=new ProviderHub((async()=>json(response)) as typeof fetch);
  expect((await hub.validate(config(input)))[0]?.valid).toBe(false);
 });
 it('authenticates every configured key and validates an OpenSubtitles login too',async()=>{
  const requests:string[]=[];
  const hub=new ProviderHub((async(url,init)=>{
   const u=String(url);requests.push(u);if(u.endsWith('/login')){expect(JSON.parse(String(init?.body))).toEqual({username:'me',password:'secret'});return json({token:'verified-token'});}
   if(u.includes('opensubtitles')){expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer verified-token');return json({data:[]});}
   if(u.includes('subdl'))return json({status:true,subtitles:[],results:[]});
   if(u.includes('subsource')){expect(new Headers(init?.headers).get('X-API-Key')).toBe('ss-key');return json({data:[]});}
   return json({key:{valid:true},available:['charlie']});
  }) as typeof fetch);
  const out=await hub.validate(config({subdlApiKey:'sd-key',subsourceApiKey:'ss-key',wyzieApiKey:'wyzie-key',opensubtitlesApiKey:'os-key',opensubtitlesUsername:'me',opensubtitlesPassword:'secret'}));
  expect(out).toHaveLength(4);expect(out.every(x=>x.valid)).toBe(true);expect(requests.some(u=>u.endsWith('/login'))).toBe(true);
 });
 it('does not treat a manifest as evidence of a working embedded token',async()=>{
  const hub=new ProviderHub((async(url)=>String(url).endsWith('/manifest.json')?json({resources:['subtitles'],types:['movie','series']}):json({subtitles:[]})) as typeof fetch);
  expect((await hub.validate(config({upstreams:['https://addon.example/invalid/manifest.json']})))[0]?.valid).toBe(false);
 });
 it('requires a playable subtitle in the selected language for custom addons',async()=>{
  const hub=new ProviderHub((async(url)=>String(url).endsWith('/manifest.json')?json({resources:['subtitles'],types:['movie']}):String(url).endsWith('.srt')?new Response(srt):json({subtitles:[{lang:'ara',url:'https://cdn.example/sub.srt'}]})) as typeof fetch);
  expect((await hub.validate(config({upstreams:['https://addon.example/manifest.json'],language:'arabic'})))[0]?.valid).toBe(true);
 });
 it('treats whitespace-only keys as off',()=>{
  const c=validateUserConfig({communityToken:'shared',subdlApiKey:'   ',wyzieApiKey:''});expect(c.subdlApiKey).toBeUndefined();expect(c.wyzieApiKey).toBeUndefined();expect(validateUserConfig({subdlApiKey:'  '}).communityToken).toBe('shared');
 });
});
describe('public Arabic sources',()=>{
 it('uses the shared community token with ISO-639-3 Arabic and does not infer hash matches',async()=>{
  vi.stubEnv('COMMUNITY_SUBTITLES_BASE',COMMUNITY_BASE);
  const calls:string[]=[];const hub=new ProviderHub((async(url)=>{calls.push(String(url));return String(url).endsWith('.vtt')?new Response(srt):json({subtitles:[{id:'a',lang:'ara',url:'https://cdn.example/a.vtt'},{id:'e',lang:'eng',url:'https://cdn.example/e.vtt'}]});}) as typeof fetch);
  const c=config({communityToken:'shared',language:'ar'});expect(await hub.validate(c)).toEqual([]);expect(calls).toEqual([]);
  const out=await hub.search(c,'series','kitsu:123:1',{videoHash:'a123'});expect(out.subtitles).toHaveLength(1);expect(out.subtitles[0]?.moviehash).toBeUndefined();expect(JSON.stringify(out)).not.toContain(COMMUNITY_BASE);expect(calls.at(-1)).toContain(COMMUNITY_BASE);expect(calls.at(-1)).toContain('langs=ara');expect(calls.at(-1)).toContain('videoHash=a123');
 });

});
describe('mandatory server-side validation',()=>{
 async function serve(run:(origin:string,dir:string)=>Promise<void>){
  const dir=mkdtempSync(join(tmpdir(),'subsyncar-validated-'));
  const providers=new ProviderHub((async(url)=>json(String(url).includes('key=valid')?{key:{valid:true},available:['charlie']}:{key:{valid:false},available:[]})) as typeof fetch);
  const server=createServer(createApp(base,{users:new UserConfigStore(dir),providers}));await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  try{await run('http://127.0.0.1:'+(server.address() as AddressInfo).port,dir);}finally{vi.restoreAllMocks();await new Promise<void>(r=>server.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
 }
 const post=(origin:string,path:string,c:unknown)=>fetch(origin+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({language:'ar',resultLocale:'en',...(c as object)})});
 it('validates an install with no key (built-in sources), and one source alone',async()=>serve(async(origin,dir)=>{
  const none=await post(origin,'/api/validate',{language:'ara'});expect(none.status).toBe(200);
  expect((await none.json() as {valid:boolean}).valid).toBe(true);expect(readdirSync(dir)).toEqual(['encryption.key']);
  expect((await post(origin,'/api/validate',{wyzieApiKey:'valid',language:'ara'})).status).toBe(200);
 }));
 it('blocks missing, forged, changed, replayed and expired proofs without saving',async()=>serve(async(origin,dir)=>{
  let now=Date.now();vi.spyOn(Date,'now').mockImplementation(()=>now);
  const submit=(origin:string,path:string,c:unknown)=>{now+=4000;return fetch(origin+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({language:'ar',resultLocale:'en',...(c as object)})});};
  const c={wyzieApiKey:'valid',language:'ara'};
  expect((await submit(origin,'/api/config',c)).status).toBe(428);expect((await submit(origin,'/api/config',{...c,validationToken:'forged',valid:true})).status).toBe(428);
  expect((await submit(origin,'/api/validate',{wyzieApiKey:'bad'})).status).toBe(422);expect(readdirSync(dir)).toEqual(['encryption.key']);
  const validated=await submit(origin,'/api/validate',c);expect(validated.status).toBe(200);const proof=await validated.json() as {validationToken:string,expiresAt:number};
  expect((await submit(origin,'/api/config',{...c,maxResults:4,validationToken:proof.validationToken})).status).toBe(428);expect((await submit(origin,'/api/config',{...c,wyzieApiKey:'different',validationToken:proof.validationToken})).status).toBe(428);expect(readdirSync(dir)).toHaveLength(1);
  const saved=await submit(origin,'/api/config',{...c,validationToken:proof.validationToken});expect(saved.status).toBe(201);expect(readdirSync(dir)).toHaveLength(2);expect((await submit(origin,'/api/config',{...c,validationToken:proof.validationToken})).status).toBe(428);
  const second=await submit(origin,'/api/validate',c).then(r=>r.json()) as {validationToken:string,expiresAt:number};vi.spyOn(Date,'now').mockReturnValue(second.expiresAt+1);
  expect((await submit(origin,'/api/config',{...c,validationToken:second.validationToken})).status).toBe(428);expect(readdirSync(dir)).toHaveLength(2);
 }));
 it('blocks old encoded-config installs in public mode',async()=>serve(async(origin)=>{
  const encoded=encodeUrlConfig({upstreams:['https://addon.example/manifest.json']});expect((await fetch(origin+'/c/'+encoded+'/manifest.json')).status).toBe(428);
 }));
 it('checks origin and requires every source to pass',async()=>serve(async(origin,dir)=>{
  expect((await fetch(origin+'/api/validate',{method:'POST',headers:{Origin:'https://evil.example'},body:JSON.stringify({wyzieApiKey:'valid',language:'ar',resultLocale:'en'})})).status).toBe(403);
  const r=await post(origin,'/api/validate',{wyzieApiKey:'valid',subdlApiKey:'bad'});expect(r.status).toBe(422);const out=await r.json() as {sources:{valid:boolean,required?:boolean}[],validationToken?:string};expect(out.sources.filter(s=>s.required!==false).map(s=>s.valid)).toEqual([false,true]);expect(out.validationToken).toBeUndefined();expect(readdirSync(dir)).toHaveLength(1);
 }));
});


it('skips the community source when its endpoint is not configured',async()=>{
 vi.stubEnv('COMMUNITY_SUBTITLES_BASE','');
 const calls:string[]=[];const hub=new ProviderHub((async(url)=>{calls.push(String(url));return json({subtitles:[]});}) as typeof fetch);
 const out=await hub.search(config({communityToken:'shared',language:'ar'}),'movie','tt0111161');
 expect(calls).toEqual([]);expect(out.providers?.map(p=>p.name)).not.toContain('Stremio Community Subtitles');
});
