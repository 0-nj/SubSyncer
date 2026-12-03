import {afterEach,beforeEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {findVideoFiles,validateTimingConnections} from '../src/video-sync/sources.js';
import {VideoReader} from '../src/video-sync/range.js';
import {homeServer,runtimeSettings,saveRuntimeSettings} from '../src/runtime-settings.js';
import {validateUserConfig,applyUserConfig} from '../src/user-config.js';
import {loadConfig} from '../src/config.js';

// Real-Debrid / AllDebrid with the viewer's own key: only on a home server (same IP address as the viewer).
const name='Film.2024.1080p.WEB-DL.x264-GRP.mkv',size=4_000_000_000,hint={filename:name,videoSize:size};
const opts={skipImmediateRefresh:true,aioRetryMs:0};
const base=loadConfig({PUBLIC_MODE:'true'});
const user=(extra:Record<string,unknown>)=>({language:'ar',resultLocale:'ar',maxResults:6,...extra});
const json=(body:unknown)=>new Response(JSON.stringify(body),{headers:{'Content-Type':'application/json'}});
let state:string;const calls:string[]=[];
beforeEach(()=>{state=mkdtempSync(join(tmpdir(),'home-debrid-'));process.env.ADMIN_STATE_DIR=state;delete process.env.HOME_SERVER;calls.length=0;});
afterEach(()=>{delete process.env.ADMIN_STATE_DIR;delete process.env.HOME_SERVER;rmSync(state,{recursive:true,force:true});});
const wait=()=>new Promise(r=>setTimeout(r,1100)); // runtime settings are re-read at most once a second
const api=(async(url:string|URL|Request)=>{
 const u=new URL(String(url));calls.push(u.host+u.pathname);
 if(u.host==='api.real-debrid.com'&&u.pathname==='/rest/1.0/downloads')return json([{filename:'Other.mkv',filesize:size,download:'https://x1.download.real-debrid.com/d/OTHER/Other.mkv'},{filename:name,filesize:size,download:'https://x2.download.real-debrid.com/d/ABC/'+name}]);
 if(u.host==='api.real-debrid.com'&&u.pathname==='/rest/1.0/user')return json({username:'viewer'});
 if(u.host==='api.alldebrid.com'&&u.pathname==='/v4.1/magnet/status')return json({status:'success',data:{magnets:[{id:7,filename:'Film',status:'Ready',files:[{n:'Film',e:[{n:name,s:size,l:'https://alldebrid.com/f/abc'},{n:'sample.mkv',s:2000,l:'https://alldebrid.com/f/s'}]}]}]}});
 if(u.host==='api.alldebrid.com'&&u.pathname==='/v4/link/unlock')return json({status:'success',data:{link:'https://abc.debrid.it/dl/xyz/'+name,filename:name,filesize:size}});
 if(u.host==='api.alldebrid.com'&&u.pathname==='/v4/user')return json({status:'success',data:{user:{username:'viewer'}}});
 return new Response('{}',{status:404});
}) as typeof fetch;

it('is off unless HOME_SERVER or the admin turns it on',async()=>{
 expect(homeServer()).toBe(false);expect(runtimeSettings().homeServer).toBe(false);
 process.env.HOME_SERVER='true';expect(homeServer()).toBe(true);
 saveRuntimeSettings({homeServer:false});expect(homeServer()).toBe(false);
 expect(()=>saveRuntimeSettings({homeServer:'yes'})).toThrow(/home server/);
});

it('drops Real-Debrid and AllDebrid keys off a home server and never asks their APIs',async()=>{
 await wait();
 const saved=validateUserConfig(user({realdebridApiKey:'r'.repeat(40),alldebridApiKey:'a'.repeat(30)}));
 expect(saved.realdebridApiKey).toBeUndefined();expect(saved.alldebridApiKey).toBeUndefined();
 // Even a key stored while the server was a home server is not used once it no longer is.
 const config={...applyUserConfig(base,saved),realdebridApiKey:'r'.repeat(40),alldebridApiKey:'a'.repeat(30)};
 expect(await findVideoFiles(config,hint,'movie','tt1',{...opts,fetch:api})).toEqual([]);
 expect(calls.some(c=>/real-debrid|alldebrid/.test(c))).toBe(false);
 expect(await validateTimingConnections(config,api)).toEqual([]);
});

it('reads the playing file from Real-Debrid downloads on a home server',async()=>{
 process.env.HOME_SERVER='true';await wait();
 const saved=validateUserConfig(user({realdebridApiKey:'r'.repeat(40)}));
 expect(saved.realdebridApiKey).toBe('r'.repeat(40));
 const config=applyUserConfig(base,saved);
 expect(await findVideoFiles(config,hint,'movie','tt2',{...opts,fetch:api})).toEqual([{url:'https://x2.download.real-debrid.com/d/ABC/'+name,name,size,source:'realdebrid'}]);
 expect(await validateTimingConnections(config,api)).toEqual([expect.objectContaining({id:'realdebrid',valid:true})]);
});

it('reads the playing file from an AllDebrid ready magnet on a home server',async()=>{
 process.env.HOME_SERVER='true';await wait();
 const config=applyUserConfig(base,validateUserConfig(user({alldebridApiKey:'a'.repeat(30)})));
 expect(await findVideoFiles(config,hint,'movie','tt3',{...opts,fetch:api})).toEqual([{url:'https://abc.debrid.it/dl/xyz/'+name,name,size,source:'alldebrid'}]);
 expect(calls).toContain('api.alldebrid.com/v4/link/unlock');
 expect(await validateTimingConnections(config,api)).toEqual([expect.objectContaining({id:'alldebrid',valid:true})]);
 // A different file in the account is never opened.
 expect(await findVideoFiles(config,{filename:'Another.2024.mkv',videoSize:size+5},'movie','tt4',{...opts,fetch:api})).toEqual([]);
});

it('lets the reader open a Real-Debrid / AllDebrid link only for a keyed home-server read',()=>{
 const allowed=(reader:VideoReader,url:string)=>(reader as unknown as {allowed(u:URL):boolean}).allowed(new URL(url));
 const rd='https://x2.download.real-debrid.com/d/ABC/'+name,ad='https://abc.debrid.it/dl/xyz/'+name;
 const home=new VideoReader(rd,[],1024,1000,[new URL(rd).origin],undefined,[],true);
 const vps=new VideoReader(rd,[],1024,1000,[new URL(rd).origin],undefined,[],false);
 const adHome=new VideoReader(ad,[],1024,1000,[new URL(ad).origin],undefined,[],true);
 try{
  expect(allowed(home,rd)).toBe(true);expect(allowed(adHome,ad)).toBe(true);
  expect(allowed(vps,rd)).toBe(false);
  // Only the origin its API returned: another debrid host is still refused.
  expect(allowed(home,'https://x9.download.real-debrid.com/d/OTHER/x.mkv')).toBe(false);
 }finally{home.close();vps.close();adHome.close();}
});
