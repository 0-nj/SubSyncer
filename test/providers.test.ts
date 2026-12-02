import { afterEach,beforeEach,describe,it,expect,vi } from 'vitest';
import { ProviderHub } from '../src/providers.js';
import { loadConfig } from '../src/config.js';
import { applyUserConfig,validateUserConfig } from '../src/user-config.js';
import { zipSync,strToU8 } from 'fflate';
// These tests watch one provider's requests through a mock fetch; the keyless sources would add their own.
beforeEach(()=>vi.stubEnv('DISABLED_SOURCES','gestdown,tvsubtitles,animetosho,tsukihime,aninzb,thesubtitledb,moviesubtitles,subtitulamos,altyazidb'));
afterEach(()=>vi.unstubAllEnvs());
const srt='1\n00:00:01,000 --> 00:00:03,000\nمرحبا\n';
// Adapter unit tests isolate a single provider; personal-install defaults are tested separately.
const config=(r:Record<string,unknown>)=>({...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example',LANG_PREF:'ar'}),...r});
function json(x:unknown){return new Response(JSON.stringify(x),{headers:{'content-type':'application/json'}});}
afterEach(()=>vi.useRealTimers());
describe('direct subtitle providers',()=>{
 it('waits for late providers on the first request and shares concurrent searches',async()=>{
  vi.useFakeTimers();let requests=0;
  const hub=new ProviderHub((async(url)=>{requests++;if(String(url).includes('subdl')){await new Promise(r=>setTimeout(r,7000));return json({subtitles:[{language:'AR',release_name:'Late.Movie',url:'/subtitle/late.zip'}]});}return json([{id:1,language:'ar',url:'https://sub.wyzie.io/c/1'}]);}) as typeof fetch);
  const c=config({subdlApiKey:'key',wyzieApiKey:'key'});
  let finished=false;const first=hub.search(c,'movie','tt0111161').then(r=>{finished=true;return r;});
  const concurrent=hub.search(c,'movie','tt0111161');
  await vi.advanceTimersByTimeAsync(6500);expect(finished).toBe(false);
  await vi.advanceTimersByTimeAsync(500);
  const result=await first;expect(result.subtitles).toHaveLength(2);expect(result.providers!.every(p=>p.status==='ready')).toBe(true);expect(result.errors).toEqual([]);
  expect((await concurrent).subtitles).toEqual(result.subtitles);expect(requests).toBe(2);
 });
 it('settles a stalled provider as a timeout without needing a refresh',async()=>{
  vi.useFakeTimers();
  const hub=new ProviderHub((async(url)=>String(url).includes('subdl')?await new Promise<Response>(()=>{}):json([{id:1,language:'ar',url:'https://sub.wyzie.io/c/1'}])) as typeof fetch);
  const pending=hub.search(config({subdlApiKey:'key',wyzieApiKey:'key',searchDeadlineMs:100}),'movie','tt1');
  await vi.advanceTimersByTimeAsync(100);const result=await pending;
  expect(result.subtitles).toHaveLength(1);expect(result.errors).toEqual(['SubDL search timed out']);expect(result.providers!.some(p=>p.status==='loading')).toBe(false);
 });
 it('queries all Wyzie sources with canonical Arabic and keeps its key off result URLs',async()=>{
  let search='';const hub=new ProviderHub((async(url)=>{search=String(url);return json([{id:'1',url:'https://sub.wyzie.io/c/1?tok=opaque',language:'ar',source:'charlie',release:'Movie.1080p'}]);}) as typeof fetch);
  const out=await hub.search(config({wyzieApiKey:'user-key'}),'movie','tt0111161');const q=new URL(search).searchParams;
  expect(q.get('language')).toBe('ar');expect(q.get('source')).toBe('all');expect(q.get('key')).toBe('user-key');expect(out.errors).toEqual([]);expect(out.subtitles[0]?.url).toMatch(/\/file\/[\w-]+\.srt$/);expect(JSON.stringify(out)).not.toContain('user-key');expect(out.subtitles[0]?.upstream).toBe('wyzie-charlie');
 });
 it('supports SubDL movies and episode-pack downloads, with concurrent download deduplication',async()=>{
  const requests:string[]=[];let downloads=0;const zip=zipSync({'Show.S01E01.srt':strToU8(srt),'Show.S01E02.srt':strToU8(srt.replace('مرحبا','الحلقة الثانية'))});
  const hub=new ProviderHub((async(url)=>{const u=String(url);requests.push(u);if(u.includes('api.subdl.com'))return json({subtitles:[{url:'/subtitle/12-13.zip',language:'arabic',release_name:'Show.S01E02'}]});downloads++;return new Response(zip);}) as typeof fetch);
  const c=config({subdlApiKey:'sd-secret'});await hub.search(c,'movie','tt0111161');expect(new URL(requests[0]!).searchParams.get('type')).toBe('movie');expect(new URL(requests[0]!).searchParams.has('season_number')).toBe(false);
  const out=await hub.search(c,'series','tt0111161:1:2');expect(new URL(requests[1]!).searchParams.get('languages')).toBe('AR');const token=new URL(out.subtitles[0]!.url).pathname.split('/')[2]!.replace('.srt','');
  const bodies=await Promise.all([hub.download(token),hub.download(token)]);expect(downloads).toBe(1);expect(bodies[0]).toContain('الحلقة الثانية');expect(await hub.download('unknown')).toBeNull();
 });
 it('supports OpenSubtitles API-only and login modes, exact hash, and official VIP host',async()=>{
  const calls:Array<{url:string,init:RequestInit|undefined}>=[];
  const hub=new ProviderHub((async(url,init)=>{const u=String(url);calls.push({url:u,init});if(u.endsWith('/login'))return json({token:'account-token',base_url:'vip-api.opensubtitles.com'});if(u.includes('/subtitles?'))return json({data:[{attributes:{language:'ar',moviehash_match:true,release:'Movie',files:[{file_id:123}]}}]});if(u.endsWith('/download'))return json({link:'https://download.example/file.srt'});return new Response(srt);}) as typeof fetch);
  const api=await hub.search(config({opensubtitlesApiKey:'os-key'}),'movie','tt0111161',{videoHash:'abcd'});expect(calls.some(x=>x.url.endsWith('/login'))).toBe(false);expect(new URL(calls[0]!.url).searchParams.get('languages')).toBe('ar');expect(api.subtitles[0]?.moviehash).toBe(true);
  const logged=await hub.search(config({opensubtitlesApiKey:'os-key',opensubtitlesUsername:'me',opensubtitlesPassword:'secret'}),'series','tt0111161:2:3');
  const search=calls.find(x=>x.url.includes('vip-api')&&x.url.includes('/subtitles?'))!;expect(new Headers(search.init?.headers).get('Authorization')).toBe('Bearer account-token');expect(new URL(search.url).searchParams.get('episode_number')).toBe('3');
  const token=new URL(logged.subtitles[0]!.url).pathname.split('/')[2]!.replace('.srt','');expect(await hub.download(token)).toContain('مرحبا');expect(JSON.stringify(logged)).not.toContain('secret');
 });
 it('looks up SubSource movie IDs, filters episodes, and sends the API key as a header',async()=>{
  const calls:Array<{url:string,init:RequestInit|undefined}>=[];const hub=new ProviderHub((async(url,init)=>{const u=String(url);calls.push({url:u,init});if(u.includes('/movies/search'))return json({data:[{id:42}]});if(u.includes('/subtitles?'))return json({data:[{subtitleId:10,language:'arabic',episode:1,releaseInfo:['Show.S01E01']},{subtitleId:11,language:'arabic',episode:2,releaseInfo:['Show.S01E02']}]});return new Response(srt);}) as typeof fetch);
  const out=await hub.search(config({subsourceApiKey:'ss-secret'}),'series','tt0111161:1:2');expect(out.subtitles).toHaveLength(1);expect(out.subtitles[0]?.id).toBe('subsource:11');expect(new URL(calls[1]!.url).searchParams.get('language')).toBe('arabic');expect(new Headers(calls[0]!.init?.headers).get('X-API-Key')).toBe('ss-secret');expect(JSON.stringify(out)).not.toContain('ss-secret');
 });
 it('isolates a provider failure from the other providers',async()=>{
  const hub=new ProviderHub((async(url)=>String(url).includes('subdl')?new Response('bad',{status:401}):json([{id:1,language:'ar',url:'https://sub.wyzie.io/c/1'}])) as typeof fetch);
  const out=await hub.search(config({subdlApiKey:'bad',wyzieApiKey:'good'}),'movie','tt0111161');expect(out.subtitles).toHaveLength(1);expect(out.errors).toEqual(['SubDL rejected the key; check it in setup']);
 });
});

describe('provider server errors',()=>{
 it('retries a download once after a 502 from the provider',async()=>{
  let downloads=0;
  const hub=new ProviderHub((async(url:string|URL|Request)=>{const u=String(url);
   if(u.includes('api.subdl.com'))return json({subtitles:[{language:'AR',release_name:'Movie.2020',url:'/subtitle/77-78.zip'}]});
   downloads++;return downloads===1?new Response('Bad gateway',{status:502}):new Response(zipSync({'Movie.srt':strToU8(srt)}));}) as typeof fetch);
  const out=await hub.search(config({subdlApiKey:'key'}),'movie','tt0111161');
  const token=new URL(out.subtitles[0]!.url).pathname.split('/')[2]!.replace('.srt','');
  expect(await hub.download(token)).toContain('مرحبا');expect(downloads).toBe(2);
 });
});

describe('shared SubDL / SubSource answers (2026-11-30)',()=>{
 it('two installs with different keys share one SubDL search; each downloads with its own key',async()=>{
  const searches:string[]=[],downloads:string[]=[];const zip=zipSync({'Show.S01E02.srt':strToU8(srt)});
  const hub=new ProviderHub((async(url)=>{const u=String(url);if(u.includes('api.subdl.com')){searches.push(u);return json({subtitles:[{url:'/subtitle/12-13.zip',language:'arabic',release_name:'Show.S01E02'}]});}downloads.push(u);return new Response(zip);}) as typeof fetch);
  const a=await hub.search(config({subdlApiKey:'key-a',installOwner:'a'}),'series','tt0111161:1:2');
  const b=await hub.search(config({subdlApiKey:'key-b',installOwner:'b'}),'series','tt0111161:1:2');
  expect(searches).toHaveLength(1);
  expect(a.subtitles).toHaveLength(1);expect(b.subtitles).toHaveLength(1);
  const tok=(r:typeof a)=>new URL(r.subtitles[0]!.url).pathname.split('/')[2]!.replace('.srt','');
  await hub.download(tok(b));
  expect(downloads.at(-1)).toContain('api_key=key-b');expect(JSON.stringify(b)).not.toContain('key-a');
 });
 it('a shared answer spends no daily search of the second install',async()=>{
  const spent:string[]=[];const budget={reserve:(p:string,k:string)=>{spent.push(p+':'+k);}} as any;
  const hub=new ProviderHub((async(url)=>String(url).includes('api.subdl.com')?json({subtitles:[{url:'/subtitle/1-1.zip',language:'arabic',release_name:'Movie.2020'}]}):new Response('x')) as typeof fetch,undefined,budget);
  await hub.search(config({subdlApiKey:'key-a',installOwner:'a'}),'movie','tt0111161');
  await hub.search(config({subdlApiKey:'key-b',installOwner:'b'}),'movie','tt0111161');
  expect(spent).toEqual(['subdl:key-a']);
 });
 it('SubSource: one shared lookup for two installs',async()=>{
  const calls:string[]=[];
  const hub=new ProviderHub((async(url)=>{const u=String(url);calls.push(u);if(u.includes('/movies/search'))return json({data:[{id:42}]});if(u.includes('/subtitles?'))return json({data:[{subtitleId:11,language:'arabic',releaseInfo:['Show.S01E02.1080p']}]});return new Response('x');}) as typeof fetch);
  await hub.search(config({subsourceApiKey:'ss-a',installOwner:'a'}),'series','tt0111161:1:2');
  await hub.search(config({subsourceApiKey:'ss-b',installOwner:'b'}),'series','tt0111161:1:2');
  expect(calls.filter(u=>u.includes('/movies/search'))).toHaveLength(1);expect(calls.filter(u=>u.includes('/subtitles?'))).toHaveLength(1);
 });
 it('a failed search is not shared: the next install asks again',async()=>{
  let n=0;const hub=new ProviderHub((async(url)=>{if(String(url).includes('api.subdl.com')){n++;return n===1?new Response('busy',{status:503}):json({subtitles:[]});}return new Response('x');}) as typeof fetch);
  await hub.search(config({subdlApiKey:'key-a',installOwner:'a'}),'movie','tt0111162');
  await hub.search(config({subdlApiKey:'key-b',installOwner:'b'}),'movie','tt0111162');
  expect(n).toBe(2);
 });
});
