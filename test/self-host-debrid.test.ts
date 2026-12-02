import {afterEach,beforeEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {findVideoFiles,isAioSelfHostDebrid} from '../src/video-sync/sources.js';
import {isAioProxyStream,isSelfHostDebridVideo} from '../src/video-sync/range.js';
import {runtimeSettings,saveRuntimeSettings,selfHostDebrid} from '../src/runtime-settings.js';
import {faqPage} from '../src/faq.js';
import {loadConfig} from '../src/config.js';

// AIOStreams labels debrid rows streamData {type:'debrid', service:{id:'realdebrid'|'alldebrid', cached}}; their links are
// /api/v1/debrid/playback/… on AIOStreams, which resolve the file and redirect to the debrid host (or AIOStreams' proxy).
const name='Film.2024.1080p.BluRay.x264-GRP.mkv',size=8_000_000_000;
const link=(n:number)=>`https://aio.example/api/v1/debrid/playback/cfg${n}/part/part/part/${n}.mkv`;
const row=(n:number,service='realdebrid',cached=true,filename=name,videoSize=size)=>({name:'[RD+] AIOStreams',url:link(n),behaviorHints:{filename,videoSize},streamData:{type:'debrid',service:{id:service,cached},size:videoSize}});
const addon=(streams:unknown[])=>(async(url:string|URL|Request)=>String(url).endsWith('/manifest.json')
 ?new Response(JSON.stringify({id:'com.aiostreams.viren070.x'})):new Response(JSON.stringify({streams}))) as typeof fetch;
const config={...loadConfig({PUBLIC_MODE:'true'}),streamAddons:['https://aio.example/stremio/a/b/manifest.json']};
const hint={filename:name,videoSize:size};
const opts={skipImmediateRefresh:true,aioRetryMs:0};
let state:string;
beforeEach(()=>{state=mkdtempSync(join(tmpdir(),'selfhost-'));process.env.ADMIN_STATE_DIR=state;delete process.env.SELF_HOST_DEBRID;});
afterEach(()=>{delete process.env.ADMIN_STATE_DIR;delete process.env.SELF_HOST_DEBRID;rmSync(state,{recursive:true,force:true});});
const wait=()=>new Promise(r=>setTimeout(r,1100)); // runtime settings are re-read at most once a second

it('is off unless the environment or the admin turns it on',async()=>{
 expect(selfHostDebrid()).toBe(false);
 expect(runtimeSettings().selfHostDebrid).toBe(false);
 process.env.SELF_HOST_DEBRID='true';expect(selfHostDebrid()).toBe(true);
 // The admin's choice wins over the environment.
 saveRuntimeSettings({selfHostDebrid:false});expect(selfHostDebrid()).toBe(false);
 expect(()=>saveRuntimeSettings({selfHostDebrid:'yes'})).toThrow(/debrid/);
});

it('recognises cached Real-Debrid and AllDebrid rows only',()=>{
 expect(isAioSelfHostDebrid(row(1))).toBe(true);
 expect(isAioSelfHostDebrid(row(1,'alldebrid'))).toBe(true);
 expect(isAioSelfHostDebrid(row(1,'realdebrid',false))).toBe(false);
 expect(isAioSelfHostDebrid(row(1,'debridlink'))).toBe(false);
 expect(isAioSelfHostDebrid({...row(1),streamData:{type:'usenet',service:{id:'realdebrid'}}})).toBe(false);
});

it('never opens a debrid row on a server that is not self-hosted',async()=>{
 await wait();
 expect(await findVideoFiles(config,hint,'movie','tt1',{...opts,fetch:addon([row(1)])})).toEqual([]);
});

it('opens one matching cached debrid row when self-hosted',async()=>{
 process.env.SELF_HOST_DEBRID='true';await wait();
 // Same name and size from three torrents is one file: only the first row is opened (each link adds its torrent).
 expect(await findVideoFiles(config,hint,'movie','tt2',{...opts,fetch:addon([row(1,'realdebrid',true,'Other.2024.mkv'),row(2),row(3,'alldebrid'),row(4)])}))
  .toEqual([expect.objectContaining({url:link(2),source:'aiostreams-debrid',size})]);
 // Another size, an uncached row, or no file name from the app: nothing is opened.
 expect(await findVideoFiles(config,hint,'movie','tt3',{...opts,fetch:addon([row(5,'realdebrid',true,name,size+1)])})).toEqual([]);
 expect(await findVideoFiles(config,hint,'movie','tt4',{...opts,fetch:addon([row(6,'realdebrid',false)])})).toEqual([]);
 expect(await findVideoFiles(config,{videoSize:size},'movie','tt5',{...opts,fetch:addon([row(7)])})).toEqual([]);
 // A link off the install's AIOStreams is never followed.
 expect(await findVideoFiles(config,hint,'movie','tt6',{...opts,fetch:addon([{...row(8),url:'https://elsewhere.example/api/v1/debrid/playback/a/b/c/d.mkv'}])})).toEqual([]);
});

it('reads only debrid download hosts and AIOStreams proxy paths',()=>{
 expect(isSelfHostDebridVideo(new URL('https://abc.download.real-debrid.com/d/X/film.mkv'))).toBe(true);
 expect(isSelfHostDebridVideo(new URL('https://x1.debrid.it/dl/abc/film.mkv'))).toBe(true);
 expect(isSelfHostDebridVideo(new URL('http://abc.download.real-debrid.com/d/X/film.mkv'))).toBe(false);
 expect(isSelfHostDebridVideo(new URL('https://real-debrid.com.evil.example/film.mkv'))).toBe(false);
 expect(isAioProxyStream(new URL('https://aio.example/api/v1/proxy/abcdefgh/film.mkv'))).toBe(true);
 expect(isAioProxyStream(new URL('https://aio.example/api/v1/user/abcdefgh'))).toBe(false);
});

it('tells self-hosted users that Real-Debrid and AllDebrid work',()=>{
 expect(faqPage(false)).toContain('SubSyncer does not connect to them');
 expect(faqPage(true)).toContain('It is self-hosted, so it reads Real-Debrid and AllDebrid files');
});

it('signs in self-hosters from ADMIN_USERNAME and ADMIN_PASSWORD',async()=>{
 const {envAdminAuth,AdminAuth}=await import('../src/admin-auth.js');
 expect(envAdminAuth({ADMIN_USERNAME:'admin',ADMIN_PASSWORD:'short'})).toBeUndefined();
 expect(envAdminAuth({ADMIN_PASSWORD:'long enough password'})).toBeUndefined();
 const a=envAdminAuth({ADMIN_USERNAME:'admin',ADMIN_PASSWORD:'long enough password'})!,b=envAdminAuth({ADMIN_USERNAME:'admin',ADMIN_PASSWORD:'long enough password'})!;
 expect(new AdminAuth(false,a).enabled).toBe(true);
 // Same password, same session key: sign-ins survive a restart.
 expect(a.sessionSecret).toBe(b.sessionSecret);
 expect(a.passwordHash).not.toContain('long enough password');
});
