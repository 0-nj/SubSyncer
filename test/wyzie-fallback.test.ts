import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {mkdtempSync,readFileSync,readdirSync,rmSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {WyzieFallback} from '../src/wyzie-fallback.js';
import {MediaIdResolver,parseMediaId,baseMediaId} from '../src/media-id.js';
import {AISubtitleHTTP} from '../src/ai-http.js';
import {LibraryMetadata} from '../src/library-metadata.js';
import {ProviderHub} from '../src/providers.js';
import {loadConfig} from '../src/config.js';
import {buildManifest} from '../src/manifest.js';
// the new keyless sources would ask these tests' fetch mocks for every title
beforeEach(()=>vi.stubEnv('DISABLED_SOURCES','tsukihime,aninzb,thesubtitledb,moviesubtitles,subtitulamos,altyazidb'));afterEach(()=>vi.unstubAllEnvs());

const dirs:string[]=[];
const key='wyzie-private-test-key-12345';
const owner='a'.repeat(32),other='b'.repeat(32);
const subtitle='1\n00:00:01,000 --> 00:00:03,000\nمرحبا\n\n2\n00:00:05,000 --> 00:00:07,000\nكيف حالك؟\n';
const regular={id:'1',language:'ar',source:'november',release:'Movie.WEB-DL',url:'https://sub.wyzie.io/c/1?tok=private'};
const ai={id:'ai-ar',language:'ar',source:'ai',ai:true,url:'https://sub.wyzie.io/translate?id=tt1&target=Arabic&tk=private'};
const token=(row:{url:string})=>new URL(row.url).pathname.split('/')[2]!.replace('.srt','');
afterEach(()=>{vi.useRealTimers();for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});
function setup(rows:any[]=[regular,ai],persist=false){
 const dir=persist?mkdtempSync(join(tmpdir(),'wyzie-fallback-')):undefined;if(dir)dirs.push(dir);
 const network=vi.fn<typeof fetch>(async url=>String(url).includes('/search?')?new Response(JSON.stringify(rows)):new Response(subtitle));
 const service=new WyzieFallback({dir,fetch:network});service.setKey(key);
 return {service,network,dir,search:(who=owner,id='tt1',type='movie')=>service.search(who,type,id,'https://subs.example',Date.now()+10000)};
}
it('searches every available provider once and separates lazy AI from normal rows',async()=>{
 const f=setup();const found=await f.search();
 expect(found.regular).toHaveLength(1);expect(found.ai).not.toBeNull();expect(f.network).toHaveBeenCalledTimes(1);
 const q=new URL(String(f.network.mock.calls[0]![0])).searchParams;
 expect(q.get('source')).toBe('all');expect(q.get('language')).toBe('ar');expect(q.get('key')).toBe(key);
 expect(f.service.remaining(owner)).toBe(29);expect(JSON.stringify(found)).not.toContain('private');expect(JSON.stringify(found)).not.toContain(key);
});
it('charges 25 only on AI download and coalesces simultaneous requests',async()=>{
 const f=setup([ai]);const row=(await f.search()).ai!;
 await Promise.all([f.service.download(token(row)),f.service.download(token(row))]);
 expect(f.service.remaining(owner)).toBe(4);expect(f.network).toHaveBeenCalledTimes(2);
 expect(await f.service.download(token(row))).toContain('مرحبا');expect(f.network).toHaveBeenCalledTimes(2);
});
it('never generates from a preview and applies AI admission to indirect download callers',async()=>{
 const network=vi.fn<typeof fetch>(async url=>String(url).includes('/search?')?Response.json([ai]):new Response(subtitle));
 const admission=vi.fn(()=>{throw Error('AI admission rejected');});
 const service=new WyzieFallback({fetch:network,beforeGenerate:admission});service.setKey(key);
 const row=(await service.search(owner,'movie','tt1','https://subs.example',Date.now()+10000)).ai!,id=token(row);
 expect(await service.cachedOwned(owner,id)).toBeNull();expect(admission).not.toHaveBeenCalled();expect(network).toHaveBeenCalledTimes(1);
 await expect(service.downloadOwned(owner,id)).rejects.toThrow('AI admission rejected');expect(admission).toHaveBeenCalledWith(owner);
 expect(service.remaining(owner)).toBe(29);expect(network).toHaveBeenCalledTimes(1);
});
it('enforces one 30-credit search and AI allowance per UUID, with regular downloads on a separate verification allowance',async()=>{
 const f=setup([regular,ai]);let found=await f.search();await f.service.download(token(found.ai!));
 for(let i=2;i<=5;i++)await f.search(owner,'tt'+i);
 expect(f.service.remaining(owner)).toBe(0);
 // Verifying an ordinary row never spends the credits an AI translation needs, and vice versa.
 expect(f.service.verificationRemaining(owner)).toBe(30);
 await expect(f.service.download(token(found.regular[0]!))).resolves.toContain('-->');
 expect(f.service.verificationRemaining(owner)).toBe(29);expect(f.service.remaining(owner)).toBe(0);
 await expect(f.search(owner,'tt6')).rejects.toMatchObject({code:'wyzie_daily_limit'});
 expect(f.service.remaining(other)).toBe(30);await f.search(other,'tt6');expect(f.service.remaining(other)).toBe(29);
});
it('shares cached files and searches across users without extra paid calls',async()=>{
 const f=setup([ai],true);const one=(await f.search()).ai!;await f.service.download(token(one));
 const two=(await f.search(other)).ai!;expect(two.url).not.toBe(one.url);await f.service.download(token(two));
 expect(f.network).toHaveBeenCalledTimes(2);expect(f.service.remaining(other)).toBe(30);
 const reopened=new WyzieFallback({dir:f.dir,fetch:f.network});expect(await reopened.download(token(one))).toContain('مرحبا');expect(reopened.remaining(owner)).toBe(4);expect(f.network).toHaveBeenCalledTimes(2);
});
it('persists the key and private upstream URLs encrypted with restrictive permissions',async()=>{
 const f=setup([ai],true);await f.search();
 for(const folder of ['secrets','tickets','searches','usage'])for(const file of readdirSync(join(f.dir!,folder))){
  const path=join(f.dir!,folder,file),bytes=readFileSync(path);
  expect(bytes.includes(Buffer.from(key))).toBe(false);expect(bytes.includes(Buffer.from('tk=private'))).toBe(false);expect(statSync(path).mode&0o777).toBe(0o600);
 }
});
it('resets credits at UTC midnight and retains usage through restarts',async()=>{
 vi.useFakeTimers();vi.setSystemTime(new Date('2026-10-17T23:59:59Z'));
 const f=setup([ai],true);await f.search();expect(f.service.remaining(owner)).toBe(29);
 expect(new WyzieFallback({dir:f.dir}).remaining(owner)).toBe(29);
 vi.setSystemTime(new Date('2026-10-18T00:00:00Z'));expect(f.service.remaining(owner)).toBe(30);
});
it('does not offer an uncached translation if fewer than 25 credits remain',async()=>{
 const f=setup([ai]);for(let i=1;i<=6;i++)await f.search(owner,'tt'+i);
 expect(f.service.remaining(owner)).toBe(24);expect((await f.search()).ai).toBeNull();expect(f.network).toHaveBeenCalledTimes(6);
});
it('offers automatic translation when Wyzie returns no Arabic files or a no-subtitles response',async()=>{
 const network=vi.fn<typeof fetch>(async()=>Response.json({message:'No subtitles found'},{status:400}));
 const service=new WyzieFallback({fetch:network});service.setKey(key);
 const result=await service.search(owner,'movie','tt1','https://subs.example',Date.now()+10000);
 expect(result.regular).toEqual([]);expect(result.ai).not.toBeNull();expect(network).toHaveBeenCalledTimes(1);expect(service.remaining(owner)).toBe(29);
 expect(JSON.stringify(result)).not.toContain(key);
});
it('does not turn an authentication failure into a translation offer',async()=>{
 const service=new WyzieFallback({fetch:async()=>Response.json({message:'Invalid API key'},{status:403})});service.setKey(key);
 await expect(service.search(owner,'movie','tt1','https://subs.example',Date.now()+10000)).rejects.toMatchObject({status:403});
});
it('does not charge or download when an install has been revoked',async()=>{
 const f=setup([ai],true);const row=(await f.search()).ai!;
 const revoked=new WyzieFallback({dir:f.dir,fetch:f.network,active:()=>false});
 expect(await revoked.download(token(row))).toBeNull();expect(revoked.remaining(owner)).toBe(29);expect(f.network).toHaveBeenCalledTimes(1);
});
it('rejects unexpected upstream URLs instead of creating arbitrary proxy tickets',async()=>{
 const f=setup([{...regular,url:'https://evil.example/c/1'},{...ai,url:'https://sub.wyzie.io/c/1'}]);
 const result=await f.search();expect(result.regular).toEqual([]);expect(result.ai?.url).toMatch(/^https:\/\/subs.example\/file\//);
});
it('passes TMDB and episode IDs directly to Wyzie without guessing the namespace',async()=>{
 const f=setup();await f.search(owner,'tmdb:123:2:4','series');
 const q=new URL(String(f.network.mock.calls[0]![0])).searchParams;
 expect(q.get('id')).toBe('123');expect(q.get('season')).toBe('2');expect(q.get('episode')).toBe('4');
 expect(parseMediaId('123')).toBeNull();expect(parseMediaId('tmdb:1:2')).toBeNull();
});
it('maps TMDB to IMDb while retaining episode numbers and caches the lookup',async()=>{
 const network=vi.fn<typeof fetch>(async()=>new Response(JSON.stringify({id:123,name:'Show',external_ids:{imdb_id:'tt123456'}})));
 const resolver=new MediaIdResolver(new LibraryMetadata({apiKey:'test',fetch:network}));
 expect(await resolver.imdb('series','tmdb:123:2:4')).toBe('tt123456:2:4');
 expect(await resolver.imdb('series','tmdb:123:2:5')).toBe('tt123456:2:5');expect(network).toHaveBeenCalledTimes(1);
 expect(await resolver.imdb('movie','tt123456')).toBe('tt123456');
});
it('retains the TMDB namespace for metadata and AI source language lookup without an IMDb mapping',async()=>{
 const network=vi.fn<typeof fetch>(async()=>Response.json({id:123,name:'Original Show',original_language:'ja'}));
 const metadata=new LibraryMetadata({apiKey:'test',fetch:network});
 const base=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'});
 const ai=new AISubtitleHTTP(base,new ProviderHub(),{metadata,resolve:()=>base});
 expect(baseMediaId('tmdb:123:2:4')).toBe('tmdb:123');
 expect(await ai.mediaMetadata({id:'tmdb:123:2:4',type:'series'})).toMatchObject({tmdbId:123,title:'Original Show',originalLanguage:'ja'});
 expect(String(network.mock.calls[0]![0])).toContain('/tv/123?');
});
it('allows direct user Wyzie searches with TMDB but excludes paid translation rows from automatic verification',async()=>{
 const network=vi.fn<typeof fetch>(async()=>new Response(JSON.stringify([regular,ai])));
 const hub=new ProviderHub(network);const result=await hub.search({...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),wyzieApiKey:key},'series','tmdb:123:2:4');
 expect(result.subtitles).toHaveLength(1);expect(result.subtitles[0]!.upstream).toBe('wyzie-november');
 const q=new URL(String(network.mock.calls[0]![0])).searchParams;expect(q.get('id')).toBe('123');expect(q.get('episode')).toBe('4');
 expect(buildManifest({name:'SubSyncer'}).idPrefixes).toContain('tmdb:');
});

it('reads a user Wyzie "No subtitles found" (HTTP 400) as no rows, not as a key or quota problem',async()=>{
 const none=vi.fn<typeof fetch>(async()=>Response.json({message:'No subtitles found'},{status:400}));
 const result=await new ProviderHub(none).search({...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),wyzieApiKey:key},'movie','tmdb:123');
 expect(result.subtitles).toHaveLength(0);expect(result.errors.join(' ')).not.toMatch(/Wyzie/);
 const bad=vi.fn<typeof fetch>(async()=>Response.json({code:401,message:'API key required'},{status:401}));
 const failed=await new ProviderHub(bad).search({...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),wyzieApiKey:key},'movie','tmdb:123');
 expect(failed.errors.join(' ')).toMatch(/Wyzie rejected the key/);
});

it('opens a cached translation without searching or spending credits and never regenerates an expired cache-only link',async()=>{
 const f=setup([ai],true);expect(await f.service.cachedAI(owner,'movie','tt1','https://subs.example')).toBeNull();expect(f.network).not.toHaveBeenCalled();
 await f.service.download(token((await f.search()).ai!));
 const cached=await f.service.cachedAI(owner,'movie','tt1','https://subs.example');expect(cached?.body).toBe(subtitle);expect(f.network).toHaveBeenCalledTimes(2);expect(f.service.remaining(owner)).toBe(4);
 const {unlinkSync}=await import('node:fs');for(const file of readdirSync(join(f.dir!,'subtitles')))if(file.endsWith('.srt'))unlinkSync(join(f.dir!,'subtitles',file));
 const reopened=new WyzieFallback({dir:f.dir,fetch:f.network});expect(await reopened.download(token(cached!.raw))).toBeNull();expect(reopened.remaining(owner)).toBe(4);expect(f.network).toHaveBeenCalledTimes(2);
});

it('removes Charlie from the built-in search while retaining regular providers',async()=>{
 const f=setup([{...regular,source:'charlie'},{...regular,id:'2',source:'Charlie'},{...regular,id:'3',source:'november'},ai]);
 const result=await f.search();
 expect(result.regular.map(row=>row.upstream)).toEqual(['wyzie-november']);
 expect(result.ai).not.toBeNull();
});
