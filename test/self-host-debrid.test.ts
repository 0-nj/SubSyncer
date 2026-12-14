import {afterEach,beforeEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {findVideoFiles,isAioSelfHostRow} from '../src/video-sync/sources.js';
import {VideoReader} from '../src/video-sync/range.js';
import {runtimeSettings,saveRuntimeSettings,selfHostServiceAllowed,audioMaxMb,audioDailyGb} from '../src/runtime-settings.js';
import {faqPage} from '../src/faq.js';
import {loadConfig} from '../src/config.js';

// AIOStreams labels debrid rows streamData {type:'debrid', service:{id:'realdebrid'|'alldebrid', cached}}. Without its proxy their
// links are /api/v1/debrid/playback/… (resolve, then redirect to the debrid host); with it, /api/v1/proxy/<token>/<file>.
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

const proxy=(n:number)=>`https://aio.example/api/v1/proxy/e.tok${n}abcdefgh/Film.mkv`;
const p=(n:number,service='realdebrid',cached=true)=>({...row(n,service,cached),url:proxy(n)});

it('has no switch to open a debrid file from this server (one IP address per account)',async()=>{
 expect('selfHostDebrid' in runtimeSettings()).toBe(false);
 expect(()=>saveRuntimeSettings({selfHostDebrid:true})).toThrow(/Unknown setting/);
 // The old variable and an old saved choice change nothing: a plain playback link is never opened.
 process.env.SELF_HOST_DEBRID='true';
 const {writeFileSync}=await import('node:fs');writeFileSync(join(state,'settings.json'),JSON.stringify({selfHostDebrid:true}));await wait();
 expect(await findVideoFiles(config,hint,'movie','tt1',{...opts,fetch:addon([row(1),row(2,'alldebrid')])})).toEqual([]);
 // Saving any setting drops the old choice from the file.
 saveRuntimeSettings({audioSync:false});
 const {readFileSync}=await import('node:fs');expect(JSON.parse(readFileSync(join(state,'settings.json'),'utf8'))).not.toHaveProperty('selfHostDebrid');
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

it('opens a proxied Usenet row and marks its size as the NZB size',async()=>{
 await wait();
 const nzb={...p(9),streamData:{type:'usenet',service:{id:'nzbdav',cached:true},size}};
 expect(await findVideoFiles(config,hint,'movie','tt7',{...opts,fetch:addon([nzb])})).toEqual([expect.objectContaining({url:proxy(9),source:'aiostreams-debrid',nzb:true})]);
});

it('opens one matching cached row on the install\'s AIOStreams proxy (the service sees one IP address)',async()=>{
 await wait();
 // Same name and size from several torrents is one file: only the first proxied row is opened; plain links never.
 expect(await findVideoFiles(config,hint,'movie','tp1',{...opts,fetch:addon([row(1),{...p(1),behaviorHints:{filename:'Other.2024.mkv',videoSize:size}},p(2),p(3,'alldebrid')])}))
  .toEqual([expect.objectContaining({url:proxy(2),source:'aiostreams-debrid',size})]);
 // Another size, an uncached row, or no file name from the app: nothing is opened.
 expect(await findVideoFiles(config,hint,'movie','tp2',{...opts,fetch:addon([{...p(5),behaviorHints:{filename:name,videoSize:size+1}}])})).toEqual([]);
 expect(await findVideoFiles(config,hint,'movie','tp3',{...opts,fetch:addon([p(6,'realdebrid',false)])})).toEqual([]);
 expect(await findVideoFiles(config,{videoSize:size},'movie','tp4',{...opts,fetch:addon([p(7)])})).toEqual([]);
 // Another AIOStreams' proxy, or a query string: never.
 expect(await findVideoFiles(config,hint,'movie','tp5',{...opts,fetch:addon([{...p(4),url:'https://other.example/api/v1/proxy/e.tok4abcdefgh/Film.mkv'},{...p(8),url:proxy(8)+'?x=1'}])})).toEqual([]);
 // TorBox with the install's own key keeps its account path; without a key its proxy row is read.
 expect(await findVideoFiles({...config,torboxApiKey:'k'},hint,'movie','tp6',{...opts,fetch:addon([p(10,'torbox')])}).catch(()=>[])).not.toEqual([expect.objectContaining({url:proxy(10)})]);
 expect(await findVideoFiles(config,hint,'movie','tp7',{...opts,fetch:addon([p(11,'torbox')])})).toEqual([expect.objectContaining({url:proxy(11)})]);
});

it('reads the install\'s AIOStreams proxy path only, never the debrid host itself',()=>{
 const allowed=(reader:VideoReader,url:string)=>(reader as unknown as {allowed(u:URL):boolean}).allowed(new URL(url));
 const reader=new VideoReader(proxy(1),['https://aio.example'],1024,1000,[],undefined,['https://aio.example']);
 try{
  expect(allowed(reader,proxy(1))).toBe(true);
  // A redirect off the proxy (to the debrid host) would add this server's address: refused.
  for(const url of ['https://abc.download.real-debrid.com/d/X/film.mkv','https://x1.debrid.it/dl/abc/film.mkv','https://dl.debrid-link.com/f/film.mkv','https://webdav.nzbdav.example/film.mkv','https://other.example/api/v1/proxy/e.tok1abcdefgh/Film.mkv'])expect(allowed(reader,url)).toBe(false);
 }finally{reader.close();}
});

it('tells users that debrid files are read only through the AIOStreams proxy',()=>{
 expect(faqPage()).toContain('SubSyncer never opens their files from its own server');
 expect(faqPage()).toContain('through your AIOStreams when its proxy is on');
});

it('signs in self-hosters from ADMIN_USERNAME and ADMIN_PASSWORD',async()=>{
 const {envAdminAuth,AdminAuth}=await import('../src/admin-auth.js');
 expect(envAdminAuth({ADMIN_USERNAME:'admin',ADMIN_PASSWORD:'short'})).toBeUndefined();
 expect(envAdminAuth({ADMIN_USERNAME:'admin',ADMIN_PASSWORD:'sixsix'})).toBeDefined();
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
 saveRuntimeSettings({selfHostOff:['realdebrid','other']});
 expect(selfHostServiceAllowed('realdebrid')).toBe(false);expect(selfHostServiceAllowed('alldebrid')).toBe(true);
 expect(selfHostServiceAllowed('brand-new-service')).toBe(false);
 expect(()=>saveRuntimeSettings({selfHostOff:['not-a-service']})).toThrow(/service/);
 // An unticked Real-Debrid row is passed over; AllDebrid's row of the same file is read.
 expect(await findVideoFiles(config,hint,'movie','tt8',{...opts,fetch:addon([p(10),p(11,'alldebrid')])})).toEqual([expect.objectContaining({url:proxy(11)})]);
});

it('takes audio sync limits from the Self-host tab, else the environment',()=>{
 expect([audioMaxMb(),audioDailyGb()]).toEqual([768,20]);
 process.env.AUDIO_SYNC_MAX_BYTES=String(300*1024**2);expect(audioMaxMb()).toBe(300);
 saveRuntimeSettings({audioMaxMb:1024,audioDailyGb:50});expect([audioMaxMb(),audioDailyGb()]).toEqual([1024,50]);
 expect(()=>saveRuntimeSettings({audioMaxMb:10})).toThrow(/audioMaxMb/);
 delete process.env.AUDIO_SYNC_MAX_BYTES;
});
