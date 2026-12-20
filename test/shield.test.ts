import {afterEach,describe,expect,it} from 'vitest';
import {createServer} from 'node:http';
import {mkdtempSync,readFileSync,rmSync,utimesSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {AddressInfo} from 'node:net';
import {createApp} from '../src/server.js';
import {loadConfig} from '../src/config.js';
import {adminUserId} from '../src/admin-id.js';
import {UserConfigStore,validateUserConfig} from '../src/user-config.js';
import {Nets,Shield,SUSPECT,SLOWED,VPN_FILE,isAddonRoute} from '../src/shield.js';

const dirs:string[]=[];afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
const T=Date.UTC(2026,11,20,12),INSTALL='a'.repeat(32);
function make(rules?:unknown,nets?:unknown){const dir=mkdtempSync(join(tmpdir(),'shield-'));dirs.push(dir);
 if(rules)writeFileSync(join(dir,'rules.json'),JSON.stringify(rules));if(nets)writeFileSync(join(dir,'nets.json'),JSON.stringify(nets));return {dir,shield:new Shield(dir)};}

describe('shield',()=>{
 it('matches single addresses, CIDR, ranges and IPv6, and skips nonsense',()=>{
  const n=new Nets(['203.0.113.5','198.51.100.0/24','192.0.2.10-192.0.2.20','2001:db8::/32','nonsense','1.2.3.4/99','9.9.9.9-1.1.1.1','255.255.255.255']);
  for(const ip of ['203.0.113.5','198.51.100.0','198.51.100.255','192.0.2.10','192.0.2.20','2001:db8:ffff::1','::ffff:203.0.113.5','255.255.255.255'])expect(n.has(ip),ip).toBe(true);
  for(const ip of ['203.0.113.4','198.51.101.0','198.51.99.255','192.0.2.9','192.0.2.21','2001:db9::','1.2.3.4','','x'])expect(n.has(ip),ip).toBe(false);
 });
 it('refuses the owner\'s blocks, AI crawlers, scripts, VPN and hosting; viewer services and manifests pass',()=>{
  const {shield}=make({ips:['203.0.113.7'],installs:[adminUserId(INSTALL)],agents:['bad-scraper'],allow:['45.0.0.9'],relays:['friendly']},{vpn:['44.0.0.0/24'],hosting:['45.0.0.0/24']});
  const v=(ip:string,userAgent:string,addon=true,install?:string)=>shield.verdict({ip,userAgent,install},addon);
  expect(v('203.0.113.7','Nuvio/1',false)).toBe('owner');expect(v('5.5.5.5','Nuvio/1',false,INSTALL)).toBe('owner');expect(v('5.5.5.5','Bad-Scraper-App/2')).toBe('owner');
  expect(v('44.0.0.1','okhttp/5')).toBe('vpn');expect(v('45.0.0.1','')).toBe('hosting');expect(v('45.0.0.1','node',false)).toBeUndefined();
  expect(v('45.0.0.9','okhttp/5')).toBeUndefined();
  for(const ua of ['AIOStreams/2.39.2','Jelly/1.0 (+https://jlly.cc)','Mozilla/5.0 StreamUp','AIOManager/2.0.2 (Internal Proxy; Hardened)','Friendly/1'])expect(v('45.0.0.1',ua),ua).toBeUndefined();
  expect(v('5.5.5.5','python-requests/2.33.0')).toBe('script');expect(v('5.5.5.5','GPTBot/1.2',false)).toBe('ai');
  for(const ua of ['Nuvio/1.2.0-arc.6','okhttp/4.12.0','ktor-client','','node','StremioOrigin/1.2.1 (webOS; native)','Rex/9 CFNetwork/3896.200.61 Darwin/27.2.0'])expect(v('5.5.5.5',ua),ua).toBeUndefined();
  for(const ip of ['127.0.0.1','::ffff:172.18.0.4','unknown'])expect(v(ip,'Wget'),ip).toBeUndefined();
 });
 it('only writes down what is set to "log", and reads changed rules again',()=>{
  const {dir,shield}=make({hosting:'log'},{hosting:['45.0.0.0/24']}),who={ip:'45.0.0.1',userAgent:'okhttp/5'};
  expect(shield.refuse(who,true,'stream')).toBeUndefined();
  const f=join(dir,'rules.json');writeFileSync(f,'{broken');utimesSync(f,1,1);expect(shield.refuse(who,true,'stream',Date.now()+20000)).toBeUndefined();
  writeFileSync(f,'{}');utimesSync(f,2,2);expect(shield.refuse(who,true,'stream',Date.now()+60000)).toBe('hosting');
  shield.save();expect(Object.values(JSON.parse(readFileSync(join(dir,'suspects.json'),'utf8')))).toMatchObject([{would:2,blocked:1,why:'hosting',inst:'plain'}]);
 });
 it('slows an install opening many titles for six hours; a viewer is never slowed',()=>{
  const {dir,shield}=make(),who={ip:'5.5.5.5',install:INSTALL,userAgent:'x'};let wait=0;
  for(let i=0;i<=SUSPECT.titles;i++)wait=shield.watch(who,'tt'+i,T+i*1000);
  expect(wait).toBe(0);
  for(let i=0;i<SLOWED.minute;i++)wait=shield.watch(who,'tt1',T+5*3600000);
  expect(wait).toBe(0);expect(shield.watch(who,'tt1',T+5*3600000)).toBe(60);
  expect(shield.watch(who,'tt1',T+8*3600000)).toBe(0);
  const viewer={ip:'6.6.6.6',install:'b'.repeat(32)};
  for(let i=0;i<600;i++)expect(shield.watch(viewer,'tt1:1:'+i%40,T+i*1000)).toBe(0);
  shield.save(T+9*3600000);const saved=readFileSync(join(dir,'suspects.json'),'utf8');
  expect(Object.keys(JSON.parse(saved))).toHaveLength(1);expect(saved).not.toContain(INSTALL);
 });
 it('knows the addon routes',()=>{
  const u='/u/'+INSTALL;
  for(const p of [u+'/stream/movie/tt1.json',u+'/r/2/subtitles/movie/tt1.json','/select/'+INSTALL+'.srt','/ai/job/'+INSTALL+'.srt','/shift/a/b/c/d.srt','/play/x/y.mkv'])expect(isAddonRoute(p),p).toBe(true);
  for(const p of ['/','/configure',u+'/manifest.json','/manifest.json','/api/subtitles/sources','/ui/mono.css','/health'])expect(isAddonRoute(p),p).toBe(false);
 });
 it('answers over HTTP: the reason in the list, a subtitle that says it, crawler notes; off without a folder',async()=>{
  const {dir,shield}=make({},{vpn:['44.0.0.0/24']}),configs=mkdtempSync(join(tmpdir(),'shield-cfg-'));dirs.push(dir,configs);
  process.env.REQUEST_TRUSTED_PROXIES='127.0.0.1';
  const users=new UserConfigStore(configs),token=users.save(validateUserConfig({})),config=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'});
  const run=async(deps:object,use:(get:(path:string,ip?:string,ua?:string)=>Promise<Response>)=>Promise<void>)=>{
   const server=createServer(createApp(config,{users,...deps}));await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
   const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
   try{await use((path,ip='44.0.0.1',ua='Nuvio/1')=>fetch(origin+path,{headers:{'x-forwarded-for':ip,'user-agent':ua}}));}finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}};
  try{
   await run({shield},async get=>{
    expect((await (await get('/u/'+token+'/stream/movie/tt1.json')).json() as {streams:Array<{title:string}>}).streams[0]!.title).toContain('Turn off your VPN');
    const subs=(await (await get('/u/'+token+'/subtitles/movie/tt1.json')).json() as {subtitles:Array<{url:string}>}).subtitles;expect(subs).toHaveLength(1);expect(subs[0]!.url).toBe('https://subs.example'+VPN_FILE);
    expect(VPN_FILE).toMatch(/^\/file\/[\w-]{32}\.srt$/);
    for(const [path,ip] of [[VPN_FILE,'5.5.5.5'],['/select/'+'x'.repeat(32)+'.srt','44.0.0.1']] as const)expect(await (await get(path,ip)).text()).toContain('Turn off your VPN');
    expect((await get('/u/'+token+'/manifest.json')).status).toBe(200);
    expect((await get('/','5.5.5.5','GPTBot/1')).status).toBe(403);
    expect(await (await get('/robots.txt','5.5.5.5','GPTBot/1')).text()).toContain('GPTBot');
    expect((await get('/health','44.0.0.1','python-requests/2')).status).toBe(200);
   });
   await run({},async get=>{expect((await get('/select/'+'x'.repeat(32)+'.srt')).status).not.toBe(200);expect((await get('/','5.5.5.5','GPTBot/1')).status).toBe(200);});
  }finally{delete process.env.REQUEST_TRUSTED_PROXIES;}
 });
});
