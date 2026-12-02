// Regression tests from the 2026-11-06 security audit (were proofs of the bug; now assert the fix).
import {afterEach,expect,it,vi} from 'vitest';
import {createServer} from 'node:http';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {AddressInfo} from 'node:net';
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
it('HAUTH-4 any install without its own AI key reads the operator built-in OpenRouter account balance',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'hauth-'));
 vi.stubEnv('CONFIG_DIR',join(dir,'configs'));vi.stubEnv('BUILTIN_OPENROUTER_KEY','dummy-operator-builtin-key');
 const {createApp}=await import('../src/server.js');const {loadConfig}=await import('../src/config.js');const {UserConfigStore,validateUserConfig}=await import('../src/user-config.js');
 const users=new UserConfigStore(join(dir,'configs'));
 const token=users.save(validateUserConfig({verify:false})); // anonymous visitor install: no keys at all
 const realFetch=globalThis.fetch;const seen:string[]=[];
 vi.stubGlobal('fetch',async(url:any,init?:any)=>{const u=String(url);if(u.startsWith('https://openrouter.ai/api/v1/key')){seen.push(String(new Headers(init?.headers).get('authorization')));return new Response(JSON.stringify({data:{limit:50,limit_remaining:12.34,usage:37.66}}),{status:200});}return realFetch(url,init);});
 const base=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'});
 const server=createServer(createApp(base,{users}));await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 try{
  const res=await realFetch(origin+'/u/'+token+'/api/subtitles/provider-usage');const body=await res.text();
  expect(res.status).toBe(200);expect(body).not.toContain('12.34');expect(seen).toEqual([]);
 }finally{server.close();}
});
