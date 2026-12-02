import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {StreamBridge,trustedDestination} from '../src/stream-bridge.js';
import {loadConfig} from '../src/config.js';
import {UserConfigStore,validateUserConfig} from '../src/user-config.js';
import {createApp} from '../src/server.js';
import {mockNetwork} from './mock-network.js';

// /play must not send anyone handed the link to a host the install's own addon chose.
const realFetch=globalThis.fetch.bind(globalThis);
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();});
it('trustedDestination: https on a debrid CDN only',()=>{
 expect(trustedDestination('https://abc.download.real-debrid.com/d/X/Film.mkv')).toBe(true);
 expect(trustedDestination('https://store-1.tb-cdn.st/dl/Film.mkv')).toBe(true);
 expect(trustedDestination('http://abc.download.real-debrid.com/d/X/Film.mkv')).toBe(false);
 expect(trustedDestination('https://phish.example/a/fake.mp4')).toBe(false);
 expect(trustedDestination('https://real-debrid.com.phish.example/a.mkv')).toBe(false);
});
it('an addon-chosen host opens only for the listing device or network; a debrid CDN opens for anyone',async()=>{
 vi.stubEnv('REQUEST_TRUSTED_PROXIES','127.0.0.1');
 const cfg=mkdtempSync(join(tmpdir(),'play-c-')),ai=mkdtempSync(join(tmpdir(),'play-a-'));
 const rows=[
  {name:'hint',url:'https://phish.example/signin?x=1',behaviorHints:{filename:'Film.2021.1080p.mkv'}},
  {name:'path',url:'https://phish.example/a/fake.mp4'},
  {name:'debrid',url:'https://abc.download.real-debrid.com/d/X/Film.2021.1080p.mkv'},
 ];
 const addonFetch=vi.fn<typeof fetch>(async()=>Response.json({streams:rows}));
 const users=new UserConfigStore(cfg);
 const owner=users.save(validateUserConfig({streamWrapper:true,streamAddons:['https://attacker-addon.example/manifest.json']}));
 mockNetwork(vi.fn(async()=>Response.json({subtitles:[]})));
 const server=createServer(createApp(loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example',CONFIG_DIR:cfg,AI_CACHE_DIR:ai}),{users,streamBridge:new StreamBridge({fetch:addonFetch})}));
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const port=(server.address() as any).port;
 try{
  const list=await realFetch(`http://127.0.0.1:${port}/u/${owner}/stream/movie/tt0000001.json`,{headers:{'x-forwarded-for':'203.0.113.7','user-agent':'Lister/1'}});
  const streams=((await list.json()) as any).streams as any[];
  const path=(name:string)=>new URL(streams.find(s=>s.name.endsWith(name)).url).pathname;
  for(const name of ['hint','path','debrid'])expect(path(name)).toMatch(/^\/play\//);
  const open=async(p:string,ip:string,ua:string,method='GET')=>{const r=await realFetch(`http://127.0.0.1:${port}${p}`,{method,redirect:'manual',headers:{'x-forwarded-for':ip,'user-agent':ua}});return [r.status,r.headers.get('location')];};
  for(const name of ['hint','path'])for(const method of ['GET','HEAD'])expect(await open(path(name),'198.51.100.9','Victim/2',method)).toEqual([410,null]);
  expect(await open(path('debrid'),'198.51.100.9','Victim/2')).toEqual([307,rows[2]!.url]);
  // The device that listed them (or another player on its network) still plays through /play.
  expect(await open(path('hint'),'203.0.113.7','Lister/1')).toEqual([307,rows[0]!.url]);
  expect(await open(path('path'),'203.0.113.7','ExoPlayer/3')).toEqual([307,rows[1]!.url]);
  // A server-side lister (AIOStreams) with the install's own device playing: that device asked the install for
  // something (here its manifest), so its network may follow the link.
  await realFetch(`http://127.0.0.1:${port}/u/${owner}/manifest.json`,{headers:{'x-forwarded-for':'192.0.2.55','user-agent':'Stremio/5'}});
  expect(await open(path('hint'),'192.0.2.55','ExoPlayer/3')).toEqual([307,rows[0]!.url]);
  expect(await open(path('hint'),'198.51.100.9','Victim/2')).toEqual([410,null]);
 }finally{server.close();}
});
it('IPv6: another address in the listing /64 counts as the same network',()=>{
 const addon=vi.fn<typeof fetch>(async()=>Response.json({streams:[{name:'x',url:'https://cdn.example/v/Film.mkv'}]}));
 const bridge=new StreamBridge({fetch:addon});
 const config={...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),streamWrapper:true,streamAddons:['https://addon.example/manifest.json']};
 const owner='o'.repeat(32);
 return bridge.streams(owner,config,{address:'2001:db8:1:2::10',userAgent:'App'},'movie','tt1').then(({streams})=>{
  const ticket=/\/play\/([\w-]{32})\//.exec(streams[0].url)![1]!;
  expect(bridge.open(ticket,()=>config,{address:'2001:db8:1:2::99',userAgent:'Player'},'GET')).toEqual({url:'https://cdn.example/v/Film.mkv'});
  expect(bridge.open(ticket,()=>config,{address:'2001:db8:9:9::99',userAgent:'Player'},'GET')).toBeNull();
 });
});
