import {afterEach,beforeEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {findVideoFiles,isAioSelfHostRow} from '../src/video-sync/sources.js';
import {VideoReader} from '../src/video-sync/range.js';
import {runtimeSettings,saveRuntimeSettings,selfHostDebrid,selfHostServiceAllowed,audioMaxMb,audioDailyGb} from '../src/runtime-settings.js';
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

it('recognises cached rows of any debrid or Usenet service',()=>{
 for(const service of ['realdebrid','alldebrid','debridlink','premiumize','torbox','offcloud','easydebrid'])expect(isAioSelfHostRow(row(1,service))).toBe(true);
 expect(isAioSelfHostRow({...row(1),streamData:{type:'usenet',service:{id:'nzbdav',cached:true}}})).toBe(true);
 expect(isAioSelfHostRow({...row(1),streamData:{type:'usenet',service:{id:'easynews'}}})).toBe(true);
 // Uncached rows would start a download; AIOStreams' built-in Usenet has its own path; plain HTTP rows are not debrid.
 expect(isAioSelfHostRow(row(1,'realdebrid',false))).toBe(false);
 expect(isAioSelfHostRow({...row(1),streamData:{type:'usenet',service:{id:'aiostreams'}}})).toBe(false);
 expect(isAioSelfHostRow({...row(1),streamData:{type:'http'}})).toBe(false);
 expect(isAioSelfHostRow({...row(1),streamData:{type:'debrid',service:{}}})).toBe(false);
});

it('opens a self-hosted Usenet row and marks its size as the NZB size',async()=>{
 process.env.SELF_HOST_DEBRID='true';await wait();
 const nzb={...row(9),streamData:{type:'usenet',service:{id:'nzbdav',cached:true},size}};
 expect(await findVideoFiles(config,hint,'movie','tt7',{...opts,fetch:addon([nzb])})).toEqual([expect.objectContaining({url:link(9),source:'aiostreams-debrid',nzb:true})]);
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

const proxy=(n:number)=>`https://aio.example/api/v1/proxy/e.tok${n}abcdefgh/Film.mkv`;
it('opens a row on the install\'s AIOStreams proxy on any server (the service sees one IP address)',async()=>{
 await wait();
 const p=(n:number,service='realdebrid')=>({...row(n,service),url:proxy(n)});
 expect(await findVideoFiles(config,hint,'movie','tp1',{...opts,fetch:addon([row(1),p(2),p(3,'alldebrid')])}))
  .toEqual([expect.objectContaining({url:proxy(2),source:'aiostreams-debrid',size})]);
 // Another AIOStreams' proxy, a query string, or an uncached row: never.
 expect(await findVideoFiles(config,hint,'movie','tp2',{...opts,fetch:addon([{...p(4),url:'https://other.example/api/v1/proxy/e.tok4abcdefgh/Film.mkv'},{...p(5),url:proxy(5)+'?x=1'},{...p(6),streamData:{type:'debrid',service:{id:'realdebrid',cached:false}}}])})).toEqual([]);
 // TorBox with the install's own key keeps its account path; without a key its proxy row is read.
 expect(await findVideoFiles({...config,torboxApiKey:'k'},hint,'movie','tp3',{...opts,fetch:addon([p(7,'torbox')])}).catch(()=>[])).not.toEqual([expect.objectContaining({url:proxy(7)})]);
 expect(await findVideoFiles(config,hint,'movie','tp4',{...opts,fetch:addon([p(8,'torbox')])})).toEqual([expect.objectContaining({url:proxy(8)})]);
 // The Self-host tab's service ticks still apply.
 saveRuntimeSettings({selfHostOff:['realdebrid']});
 expect(await findVideoFiles(config,hint,'movie','tp5',{...opts,fetch:addon([p(9)])})).toEqual([]);
});

it('reads the install\'s AIOStreams proxy path only, without the self-host switch',()=>{
 const allowed=(reader:VideoReader,url:string)=>(reader as unknown as {allowed(u:URL):boolean}).allowed(new URL(url));
 const pub=new VideoReader(proxy(1),['https://aio.example'],1024,1000,[],undefined,['https://aio.example'],undefined);
 try{
  expect(allowed(pub,proxy(1))).toBe(true);
  // A redirect off the proxy (to the debrid host itself) would add this server's address: refused.
  expect(allowed(pub,'https://abc.download.real-debrid.com/d/X/film.mkv')).toBe(false);
  expect(allowed(pub,'https://other.example/api/v1/proxy/e.tok1abcdefgh/Film.mkv')).toBe(false);
 }finally{pub.close();}
});

it('follows a self-hosted playback link to any https host, and nowhere without the switch',()=>{
 const allowed=(reader:VideoReader,url:string)=>(reader as unknown as {allowed(u:URL):boolean}).allowed(new URL(url));
 const self=new VideoReader(link(1),['https://aio.example'],1024,1000,[],undefined,[],['https://aio.example']);
 const pub=new VideoReader(link(1),['https://aio.example'],1024,1000,[],undefined,[],undefined);
 try{
  for(const url of ['https://abc.download.real-debrid.com/d/X/film.mkv','https://x1.debrid.it/dl/abc/film.mkv','https://dl.debrid-link.com/f/film.mkv','https://webdav.nzbdav.example/film.mkv','https://aio.example/api/v1/proxy/abcdefgh/film.mkv'])expect(allowed(self,url)).toBe(true);
  // Plain http and credentials in the link are never read; DNS still has to resolve to a public address (range.ts).
  expect(allowed(self,'http://abc.download.real-debrid.com/d/X/film.mkv')).toBe(false);
  expect(allowed(self,'https://user:pass@cdn.example/film.mkv')).toBe(false);
  expect(allowed(pub,'https://abc.download.real-debrid.com/d/X/film.mkv')).toBe(false);
  expect(allowed(pub,'https://dl.debrid-link.com/f/film.mkv')).toBe(false);
 }finally{self.close();pub.close();}
});

it('tells self-hosted users that debrid and Usenet services work',()=>{
 expect(faqPage(false)).toContain('SubSyncer never opens their files from its own server');
 expect(faqPage(false)).toContain('through your AIOStreams when its proxy is on');
 expect(faqPage(true)).toContain('It is self-hosted, so it reads their files');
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

it('reads only the services the admin left ticked in the Self-host tab',async()=>{
 expect(runtimeSettings().selfHostOff).toEqual([]);
 expect(selfHostServiceAllowed('realdebrid')).toBe(true);expect(selfHostServiceAllowed('brand-new-service')).toBe(true);
 saveRuntimeSettings({selfHostDebrid:true,selfHostOff:['realdebrid','other']});
 expect(selfHostServiceAllowed('realdebrid')).toBe(false);expect(selfHostServiceAllowed('alldebrid')).toBe(true);
 expect(selfHostServiceAllowed('brand-new-service')).toBe(false);
 expect(()=>saveRuntimeSettings({selfHostOff:['not-a-service']})).toThrow(/service/);
 // An unticked Real-Debrid row is passed over; AllDebrid's row of the same file is read.
 expect(await findVideoFiles(config,hint,'movie','tt8',{...opts,fetch:addon([row(10),row(11,'alldebrid')])})).toEqual([expect.objectContaining({url:link(11)})]);
});

it('takes audio sync limits from the Self-host tab, else the environment',()=>{
 expect([audioMaxMb(),audioDailyGb()]).toEqual([768,20]);
 process.env.AUDIO_SYNC_MAX_BYTES=String(300*1024**2);expect(audioMaxMb()).toBe(300);
 saveRuntimeSettings({audioMaxMb:1024,audioDailyGb:50});expect([audioMaxMb(),audioDailyGb()]).toEqual([1024,50]);
 expect(()=>saveRuntimeSettings({audioMaxMb:10})).toThrow(/audioMaxMb/);
 delete process.env.AUDIO_SYNC_MAX_BYTES;
});
