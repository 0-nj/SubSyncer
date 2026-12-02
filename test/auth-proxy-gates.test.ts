import {describe,expect,it} from 'vitest';
import {createServer} from 'node:http';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {scryptSync,randomBytes} from 'node:crypto';
import type {AddressInfo} from 'node:net';
import {createApp} from '../src/server.js';
import {loadConfig} from '../src/config.js';
import {UserConfigStore,validateUserConfig} from '../src/user-config.js';
import {ProviderHub} from '../src/providers.js';
import {AdminAuth} from '../src/admin-auth.js';
import {RequestIdentity} from '../src/request-rate.js';

describe('TRUST_AUTH_PROXY: every setup API needs the proxy sign-in',()=>{
 it('POST /api/config/<t>, /api/config, /api/validate and /api/validate/source refuse a request without Remote-User',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'gate-cfg-'));
  const users=new UserConfigStore(dir);
  const base=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example',TRUST_AUTH_PROXY:'true',CONFIG_DIR:dir,AI_CACHE_DIR:mkdtempSync(join(tmpdir(),'gate-ai-'))});
  const server=createServer(createApp(base,{users,providers:new ProviderHub()}));
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const o='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  try{
   const t=users.save(validateUserConfig({subdlApiKey:'dummy-subdl',torboxApiKey:'dummy-torbox'}));
   const post=(path:string,body:string,headers:Record<string,string>={})=>fetch(o+path,{method:'POST',headers:{'content-type':'application/json',...headers},body});
   expect((await post('/api/config/'+t,'{}')).status).toBe(401);
   expect(users.get(t)?.subdlApiKey).toBe('dummy-subdl');expect(users.get(t)?.torboxApiKey).toBe('dummy-torbox');
   expect((await post('/api/config','{}')).status).toBe(401);
   expect((await post('/api/validate','{}')).status).toBe(401);
   expect((await post('/api/validate/source','{"kind":"subdl","values":{}}')).status).toBe(401);
   // Signed in (loopback is the trusted auth peer here), the same update goes through.
   expect((await post('/api/config/'+t,'{}',{'remote-user':'alice'})).status).not.toBe(401);
  }finally{await new Promise<void>(r=>server.close(()=>r()));}
 });
});

const salt=randomBytes(16),hash=scryptSync('right-pass',salt,64);
const cfg={username:'admin',passwordHash:salt.toString('hex')+':'+hash.toString('hex'),sessionSecret:'a'.repeat(64)};
const req=(peer:string,h:Record<string,string>)=>({headers:h,socket:{remoteAddress:peer}}) as any;
const res=()=>({setHeader(){}}) as any;
async function run(auth:AdminAuth,n:number,peer:(i:number)=>string,hdr:(i:number)=>Record<string,string>){const c:Record<string,number>={};for(let i=0;i<n;i++){const r=await auth.login(req(peer(i),hdr(i)),res(),{username:'admin',password:'wrong'+i},true);c[r]=(c[r]??0)+1;}return c;}
describe('admin login with a Remote-User identity',()=>{
 it('a rotating Remote-User from one client address still hits that address\'s limit',async()=>{
  const auth=new AdminAuth(false,cfg,new RequestIdentity(['172.18.0.5']));
  const c=await run(auth,30,()=>'172.18.0.5',i=>({'x-forwarded-for':'203.0.113.9','remote-user':'x'+i}));
  expect(c.invalid).toBe(12);expect(c.limited).toBe(18);
 });
 it('the global slow-down applies to identified sign-ins too',async()=>{
  const auth=new AdminAuth(false,cfg,new RequestIdentity(['172.18.0.5']));
  // 4 failures each from 10 addresses: 40 in all, under every per-address limit.
  await run(auth,40,()=>'172.18.0.5',i=>({'x-forwarded-for':'203.0.113.'+(10+Math.floor(i/4)),'remote-user':'u'+i}));
  const c=await run(auth,5,()=>'172.18.0.5',i=>({'x-forwarded-for':'198.51.100.'+(10+i),'remote-user':'v'+i}));
  expect(c.invalid).toBe(1);expect(c.limited).toBe(4);
 });
 it('a fixed identity behind a rotating address is still limited by its identity bucket',async()=>{
  const auth=new AdminAuth(false,cfg,new RequestIdentity(['172.18.0.5']));
  const c=await run(auth,14,()=>'172.18.0.5',i=>({'x-forwarded-for':'198.51.100.'+(10+i),'remote-user':'same'}));
  expect(c.invalid).toBe(12);expect(c.limited).toBe(2);
 });
});
describe('AUTH_PROXY_HOSTS',()=>{
 it('unset: loopback or any REQUEST_TRUSTED_PROXIES host may send Remote-User (unchanged)',async()=>{
  const id=new RequestIdentity(['172.18.0.5'],[]);
  expect(await id.trustedPeer(req('127.0.0.1',{}))).toBe(true);
  expect(await id.trustedPeer(req('172.18.0.5',{}))).toBe(true);
  expect(await id.trustedPeer(req('198.51.100.7',{}))).toBe(false);
 });
 it('set: only the listed hosts may, not the X-Forwarded-For proxies or loopback',async()=>{
  const id=new RequestIdentity(['172.18.0.5'],['172.18.0.9']);
  expect(await id.trustedPeer(req('172.18.0.9',{}))).toBe(true);
  expect(await id.trustedPeer(req('172.18.0.5',{}))).toBe(false);
  expect(await id.trustedPeer(req('127.0.0.1',{}))).toBe(false);
  // X-Forwarded-For trust itself is unchanged.
  expect(await id.address(req('172.18.0.5',{'x-forwarded-for':'203.0.113.9'}))).toBe('203.0.113.9');
 });
});
