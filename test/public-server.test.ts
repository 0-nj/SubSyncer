import * as outbound from '../src/public-fetch.js';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { UserConfigStore, validateUserConfig } from '../src/user-config.js';
import { ProviderHub } from '../src/providers.js';
import { fetchForRequest } from '../src/upstream/fetch.js';
import {SharedSyncLibrary} from '../src/shared-sync.js';

vi.mock('../src/upstream/fetch.js', () => ({ fetchForRequest: vi.fn() }));
afterEach(() => vi.restoreAllMocks());
const pool = Array.from({ length: 16 }, (_, i) => ({ id: String(i), lang: 'ar', url: `https://cdn.example/${i}.srt`, releaseName: 'Movie.1080p.WEB-DL' }));

async function serve(run: (origin: string, users: UserConfigStore, providers: ProviderHub, library:SharedSyncLibrary) => Promise<void>, trustAuthProxy = false) {
  const dir = mkdtempSync(join(tmpdir(), 'subsyncer-public-'));
  const users = new UserConfigStore(dir), providers = new ProviderHub();
  vi.spyOn(providers, 'search').mockResolvedValue({ subtitles: [], errors: [] });
  vi.mocked(fetchForRequest).mockReset().mockResolvedValue({ subtitles: pool, ok: ['https://addon.example'], failed: [], resolvedPath: null });
  const base = loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example', MAX_CONCURRENT_REQUESTS: '1', TRUST_AUTH_PROXY: String(trustAuthProxy) });
  const library=new SharedSyncLibrary();
  const server = createServer(createApp(base, { users, providers,syncLibrary:library }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try { await run('http://127.0.0.1:' + (server.address() as AddressInfo).port, users, providers,library); }
  finally { await new Promise<void>(resolve => server.close(() => resolve())); rmSync(dir, { recursive: true, force: true }); }
}

describe('public HTTP concurrency and limits', () => {
  beforeEach(() => {
    // Verification is automatic, so serve distinct valid subtitle files.
    vi.spyOn(outbound,'remoteFetch').mockImplementation(async url => new Response(
      Array.from({length:100},(_,i)=>`${i+1}\n00:${String(Math.floor((i*5+1)/60)).padStart(2,'0')}:${String((i*5+1)%60).padStart(2,'0')},000 --> 00:${String(Math.floor((i*5+3)/60)).padStart(2,'0')}:${String((i*5+3)%60).padStart(2,'0')},000\nمرحبا يا صديقي ${i} ${new URL(String(url)).pathname}\n`).join('\n'),
      {headers:{'Content-Type':'application/x-subrip'}},
    ));
  });
  it('contains malformed encoded paths and still serves subsequent requests',async()=>serve(async origin=>{
    for(const path of ['/subtitles/movie/%E0%A4%A.json','/subtitles/movie/tt123/filename=%zz.json']){
      const response=await fetch(origin+path);expect(response.status).toBe(400);expect(await response.json()).toEqual({err:'Invalid subtitle path'});
    }
    expect((await fetch(origin+'/health')).status).toBe(200);
  }));
  it('allows browser preflight requests without querying subtitle providers', async () => serve(async (origin, users, providers) => {
    const token = users.save(validateUserConfig({ verify: false }));
    for (const path of [`/u/${token}/manifest.json`, `/u/${token}/subtitles/movie/tt1.json`, `/file/${'x'.repeat(32)}.srt`]) {
      const response = await fetch(origin + path, {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://web.stremio.com',
          'Access-Control-Request-Method': 'GET',
          'Access-Control-Request-Headers': 'content-type',
        },
      });
      expect(response.status).toBe(204);
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
      expect(response.headers.get('Access-Control-Allow-Methods')?.split(/,\s*/)).toContain('GET');
      expect(response.headers.get('Access-Control-Allow-Headers')?.toLowerCase().split(/,\s*/)).toContain('content-type');
      expect(await response.text()).toBe('');
    }
    expect(providers.search).not.toHaveBeenCalled();
    expect(fetchForRequest).not.toHaveBeenCalled();
  }));

  it('rejects a request flood while coalescing allowed requests and sharing ranked results', async () => serve(async (origin, users, providers) => {
    const token = users.save(validateUserConfig({ verify: false }));
    let release!: () => void;
    const wait = new Promise<void>(resolve => release = resolve);
    vi.mocked(fetchForRequest).mockImplementation(async () => { await wait; return { subtitles: pool, ok: [], failed: [], resolvedPath: null }; });
    const path = `/u/${token}/subtitles/movie/tt1.json`;
    let now=Date.now();vi.spyOn(Date,'now').mockImplementation(()=>now);
    const requests = Array.from({ length: 100 }, () => fetch(origin + path).then(async r => ({status:r.status,body:await r.json() as {subtitles?:unknown[];code?:string}})));
    await vi.waitFor(() => { expect(fetchForRequest).toHaveBeenCalledTimes(1); expect(providers.search).toHaveBeenCalledTimes(1); });
    release();
    const bodies = await Promise.all(requests);
    expect(bodies.filter(r=>r.status===200)).toHaveLength(4);
    expect(bodies.filter(r=>r.status===429&&r.body.code==='request_rate_limit')).toHaveLength(96);
    expect(bodies.filter(r=>r.status===200).every(r=>r.body.subtitles?.length===6)).toBe(true);
    now+=4000;
    const pinned = await fetch(origin + `/u/${token}/r/2/subtitles/movie/tt1.json`).then(async r => await r.json() as { subtitles: unknown[] });
    expect(pinned.subtitles).toEqual([bodies.find(r=>r.status===200)!.body.subtitles![1]]);
    // The degraded response expires while the rate bucket refills.
    expect(fetchForRequest).toHaveBeenCalledTimes(2); expect(providers.search).toHaveBeenCalledTimes(2);
  }));

  it('returns 429 for extra distinct cold searches while cache hits remain available', async () => serve(async (origin, users) => {
    const token = users.save(validateUserConfig({ verify: false, maxResults: 4 }));
    const root = `${origin}/u/${token}/subtitles/movie/`;
    expect((await fetch(root + 'tt1.json').then(async r => await r.json() as { subtitles: unknown[] })).subtitles).toHaveLength(4);
    let release!: () => void;
    vi.mocked(fetchForRequest).mockImplementation(async () => { await new Promise<void>(r => release = r); return { subtitles: pool, ok: [], failed: [], resolvedPath: null }; });
    const pending = fetch(root + 'tt2.json');
    await vi.waitFor(() => expect(fetchForRequest).toHaveBeenCalledTimes(2));
    const busy = await fetch(root + 'tt3.json'); expect(busy.status).toBe(429); expect(busy.headers.get('Retry-After')).toBe('3');
    expect((await fetch(root + 'tt1.json')).status).toBe(200);
    release(); expect((await pending).status).toBe(200);
  }));

  it('retries a degraded response after 30 seconds and honours an 8-result install', async () => serve(async (origin, users) => {
    const token = users.save(validateUserConfig({ verify: false, maxResults: 8 }));
    vi.mocked(fetchForRequest).mockResolvedValue({ subtitles: pool, ok: [], failed: [{ base: 'https://addon.example', error: 'timeout' }], resolvedPath: null });
    const path = `${origin}/u/${token}/subtitles/movie/tt1.json`;
    expect((await fetch(path).then(async r => await r.json() as { subtitles: unknown[] })).subtitles).toHaveLength(8);
    await fetch(path); expect(fetchForRequest).toHaveBeenCalledTimes(1);
    const now = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(now + 31000);
    await fetch(path); expect(fetchForRequest).toHaveBeenCalledTimes(2);
  }));

  it('keeps setup request limits per IP even when authenticated identities change', async () => serve(async origin => {
    const post = (user: string) => fetch(origin + '/api/config', { method: 'POST', headers: { 'remote-user': user }, body: 'null' });
    for (let i = 0; i < 4; i++) expect((await post('first')).status).toBe(400);
    expect((await post('first')).status).toBe(429);
    expect((await post('second')).status).toBe(429);
  }, true));

  it('ignores spoofed identity headers when proxy trust is disabled', async () => serve(async origin => {
    for (let i = 0; i < 120; i++) await fetch(origin + '/api/config', { method: 'POST', headers: { 'remote-user': `user-${i}` }, body: 'null' });
    expect((await fetch(origin + '/api/config', { method: 'POST', headers: { 'remote-user': 'another' }, body: 'null' })).status).toBe(429);
  }));
});

it('serves the first playback request without waiting for a second fingerprint request',async()=>serve(async(origin,users)=>{
 const realFetch=globalThis.fetch;
 const content=Array.from({length:60},(_,i)=>`${i+1}\n00:${String(Math.floor(i/6)).padStart(2,'0')}:${String((i%6)*10).padStart(2,'0')},000 --> 00:${String(Math.floor(i/6)).padStart(2,'0')}:${String((i%6)*10+2).padStart(2,'0')},000\nمرحبا بالعالم`).join('\n\n');
 vi.spyOn(outbound,'remoteFetch').mockImplementation((url,init)=>String(url).startsWith(origin)?realFetch(url,init):Promise.resolve(new Response(content)));
 const token=users.save(validateUserConfig({verify:true,autoShift:true,maxResults:4,torboxApiKey:'test-key'}));
 const request=fetch(origin+`/u/${token}/subtitles/movie/tt123.json`).then(async response=>({status:response.status,body:await response.json() as {subtitles:Array<{url:string}>}}));
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  const first=await Promise.race([request,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('First playback request stalled waiting for a second request')),7000);})]);
  expect(first.status).toBe(200);expect(first.body.subtitles.length).toBeGreaterThan(0);
  const file=await fetch(origin+new URL(first.body.subtitles[0]!.url).pathname);expect(file.status).toBe(200);expect(await file.text()).toContain('مرحبا بالعالم');
 }finally{clearTimeout(timer);await request;}
}),10000);

it('uses a cold filename/size request to deliver repaired subtitles without reopening playback',async()=>serve(async(origin,users,providers)=>{
 const {VideoTimingService}=await import('../src/video-sync/service.js');
 let seed=7,time=10;const times=Array.from({length:120},()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;time+=3+seed/2**32*6;return time;});
 const reference={timeline:times,source:'embedded' as const,method:'mkv-index' as const,bytesRead:131072};
 const prepare=vi.spyOn(VideoTimingService.prototype,'prepare').mockImplementation(async(_config,extras)=>({extras:{...extras,videoHash:'0123456789abcdef'},reference,status:'ready'}));
 const stamp=(n:number)=>{const ms=Math.round(n*1000);return `${String(Math.floor(ms/3600000)).padStart(2,'0')}:${String(Math.floor(ms/60000)%60).padStart(2,'0')}:${String(Math.floor(ms/1000)%60).padStart(2,'0')},${String(ms%1000).padStart(3,'0')}`;};
 const srt=times.map((t,i)=>`${i+1}\n${stamp(t+5)} --> ${stamp(t+6)}\nحوار ${i}\n`).join('\n');
 const old=globalThis.fetch;
 vi.spyOn(outbound,'remoteFetch').mockImplementation(async(input,init)=>String(input).startsWith('https://cdn.example/')?new Response(srt):old(input,init));
 const token=users.save(validateUserConfig({verify:true,autoShift:true,maxResults:4,torboxApiKey:'test-key'}));
 const response=await fetch(origin+`/u/${token}/subtitles/series/tt1:1:2/filename=Example.S01E02.mkv&videoSize=1000000.json`);
 const data=await response.json() as {subtitles:Array<{url:string}>};expect(data.subtitles).toHaveLength(4);expect(data.subtitles[0]!.url).toContain('/shift/n5_000/');
 expect(data.subtitles.slice(1).every(row=>new URL(row.url).pathname.startsWith('/select/'))).toBe(true);
 expect(prepare).toHaveBeenCalledWith(expect.anything(),{filename:'Example.S01E02.mkv',videoSize:1000000},'series','tt1:1:2');
}));

it.each([0,5])('saves only downloaded timing corrections (source offset %s)',async offset=>serve(async(origin,users,_providers,library)=>{
 const {VideoTimingService}=await import('../src/video-sync/service.js');
 let seed=7,time=10;const timeline=Array.from({length:120},()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;time+=3+seed/2**32*6;return time;});
 const stamp=(n:number)=>{const ms=Math.round(n*1000);return `${String(Math.floor(ms/3600000)).padStart(2,'0')}:${String(Math.floor(ms/60000)%60).padStart(2,'0')}:${String(Math.floor(ms/1000)%60).padStart(2,'0')},${String(ms%1000).padStart(3,'0')}`;};
 const content=timeline.map((t,i)=>`${i+1}\n${stamp(t+offset)} --> ${stamp(t+offset+1)}\nحوار عربي ${i}`).join('\n\n');
 vi.spyOn(VideoTimingService.prototype,'prepare').mockImplementation(async(_config,extras)=>({extras,reference:{timeline,source:'embedded',method:'mkv-index',bytesRead:131072,trusted:true},status:'ready'}));
 vi.mocked(fetchForRequest).mockResolvedValue({subtitles:[{id:'one',lang:'ara',url:'https://cdn.example/once.srt',releaseName:'Example.2026.2160p.WEB-DL.H.265-FLUX',origin:'builtin' as const}],ok:['https://addon.example'],failed:[],resolvedPath:null});
 const realFetch=globalThis.fetch;let sourceRequests=0,secondInstall=false;
 vi.spyOn(outbound,'remoteFetch').mockImplementation(async(url,init)=>{
  if(String(url).startsWith(origin))return realFetch(url,init);
  if(String(url).startsWith('https://cdn.example/')){sourceRequests++;return (offset===0||sourceRequests===1||secondInstall)?new Response(content):new Response('Expired provider link',{status:410});}
  return new Response(JSON.stringify({meta:{name:'Example',type:'movie'}}),{headers:{'Content-Type':'application/json'}});
 });
 const token=users.save(validateUserConfig({verify:true,autoShift:true,maxResults:4,resultLocale:'en',resultFormat:'{filename} · {sync} · {percent}'}));
 const response=await fetch(origin+`/u/${token}/subtitles/movie/tt123/filename=Example.2026.2160p.WEB-DL-FLUX.mkv&videoHash=0123456789abcdef.json`);
 const data=await response.json() as {subtitles:Array<{url:string;label:string}>};expect(data.subtitles).toHaveLength(1);
 expect(data.subtitles[0]!.label).toContain('Example.2026.2160p.WEB-DL-FLUX.srt');
 expect(library.latest('movie')).toEqual([]);
 const file=await fetch(origin+new URL(data.subtitles[0]!.url).pathname);expect(file.status).toBe(200);expect(await file.text()).toContain('حوار عربي');expect(sourceRequests).toBe(offset===0?2:1);
 // Changed on purpose (2026-11-27 audit): one install's correction waits; a second install's matching correction shares it.
 expect(library.latest('movie')).toEqual([]);
 if(offset){
  expect(file.headers.get('Content-Disposition')).toContain('Example.2026.2160p.WEB-DL-FLUX.srt');
  secondInstall=true;const token2=users.save(validateUserConfig({verify:true,autoShift:true,maxResults:4,resultLocale:'en',resultFormat:'{filename} · {sync} · {percent}'}));
  const again=await (await fetch(origin+`/u/${token2}/subtitles/movie/tt123/filename=Example.2026.2160p.WEB-DL-FLUX.mkv&videoHash=0123456789abcdef.json`)).json() as {subtitles:Array<{url:string}>};
  expect((await fetch(origin+new URL(again.subtitles[0]!.url).pathname)).status).toBe(200);
  expect(library.latest('movie')[0]?.mediaId).toBe('tt123');
 }
}));

it('caps successful installation creation at three a day and lets existing UUIDs be updated',async()=>serve(async(origin,users,providers)=>{
 let now=Date.now();vi.spyOn(Date,'now').mockImplementation(()=>now);
 vi.spyOn(providers,'validate').mockResolvedValue([]);
 const config={verify:false,language:'ar',resultLocale:'en',wyzieApiKey:'test-key'};
 const post=async(path:string,body:unknown)=>{now+=5000;return fetch(origin+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});};
 const validated=async()=>{const r=await post('/api/validate',config);expect(r.status).toBe(200);return {...config,validationToken:(await r.json() as any).validationToken};};
 let token='';
 for(let i=0;i<3;i++){const r=await post('/api/config',await validated());expect(r.status).toBe(201);const data=await r.json() as any;token=new URL(data.manifestUrl).pathname.split('/')[2]!;}
 const blocked=await post('/api/config',await validated());expect(blocked.status).toBe(429);expect(Number(blocked.headers.get('Retry-After'))).toBeGreaterThan(0);expect((await blocked.json() as any).code).toBe('installation_daily_limit');
 const updated=await post('/api/config/'+token,await validated());expect(updated.status).toBe(201);expect((await updated.json() as any).manifestUrl).toContain('/u/'+token+'/');expect(users.adminUsers()).toHaveLength(3);
 const missing=await post('/api/config/'+'z'.repeat(32),await validated());expect(missing.status).toBe(404);
}));
it('verifies server-owned provider files without spending player request tokens',async()=>serve(async(origin,users,providers)=>{
 const token=users.save(validateUserConfig({maxResults:8,resultLocale:'en'}));
 vi.mocked(fetchForRequest).mockResolvedValue({subtitles:[],ok:[],failed:[],resolvedPath:null});
 const rows=Array.from({length:12},(_,i)=>({id:String(i),lang:'ar',url:'https://subs.example/file/'+String(i).padStart(32,'0')+'.srt',releaseName:'Movie.1080p.WEB-DL'}));
 vi.mocked(providers.search).mockResolvedValue({subtitles:rows,errors:[]});
 const body=(id:string)=>Array.from({length:100},(_,i)=>`${i+1}\n00:${String(Math.floor(i/6)).padStart(2,'0')}:${String(i%6*10).padStart(2,'0')},000 --> 00:${String(Math.floor(i/6)).padStart(2,'0')}:${String(i%6*10+2).padStart(2,'0')},000\nحوار عربي ${id} ${i}`).join('\n\n');
 const downloads=vi.spyOn(providers,'download').mockImplementation(async id=>body(id));
 let loopbacks=0;vi.spyOn(outbound,'remoteFetch').mockImplementation(async(input,init)=>{loopbacks++;return fetch(origin+new URL(String(input)).pathname,init);});
 const response=await fetch(origin+'/u/'+token+'/subtitles/movie/tt123.json');const payload=await response.json() as {subtitles:unknown[]};
 expect(response.status).toBe(200);expect(payload.subtitles).toHaveLength(8);expect(downloads).toHaveBeenCalledTimes(8);expect(loopbacks).toBe(0);
 const statuses=[];for(let i=0;i<9;i++){const file=await fetch(origin+new URL(rows[0]!.url).pathname);statuses.push(file.status);await file.text();}
 expect(statuses).toEqual([200,200,200,200,200,200,200,200,429]);
}));

it('allows rapid website search and catalog switching without local request throttling',async()=>serve(async(origin,users)=>{
 const {LibraryMetadata}=await import('../src/library-metadata.js');
 vi.spyOn(LibraryMetadata.prototype,'configured','get').mockReturnValue(true);
 const items=[{id:'tt123',type:'movie' as const,title:'Example'}];
 vi.spyOn(LibraryMetadata.prototype,'search').mockResolvedValue(items);
 vi.spyOn(LibraryMetadata.prototype,'discover').mockResolvedValue({items});
 const token=users.save(validateUserConfig({}));
 // Hold time fixed so this would exhaust the former four-call search burst.
 vi.spyOn(Date,'now').mockReturnValue(Date.now());
 const routes=['/api/subtitles/search?query=example','/api/subtitles/discover?type=movie&sort=newest',`/u/${token}/api/subtitles/search?query=example`,`/u/${token}/api/subtitles/discover?type=series&sort=popular`];
 for(let round=0;round<12;round++){
  const responses=await Promise.all(routes.map(async path=>{const r=await fetch(origin+path);return{status:r.status,body:await r.json()};}));
  for(const r of responses){expect(r.status).toBe(200);expect(r.body).toMatchObject({items});}
 }
}));
