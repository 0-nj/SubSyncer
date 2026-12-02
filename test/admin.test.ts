import {afterEach,expect,it,vi} from 'vitest';
import {scryptSync,randomBytes}from'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync}from'node:fs';
import{join}from'node:path';import{tmpdir}from'node:os';import{Readable}from'node:stream';
import type{IncomingMessage,ServerResponse}from'node:http';
import{AdminAuth}from'../src/admin-auth.js';import{AdminHTTP}from'../src/admin.js';import{AdminTelemetry}from'../src/admin-telemetry.js';
import{loadConfig}from'../src/config.js';import{runtimeSettings,saveRuntimeSettings}from'../src/runtime-settings.js';
import{DailyBudget}from'../src/daily-budget.js';import{SyncDailyBudget}from'../src/sync-budget.js';
import{UserConfigStore,validateUserConfig}from'../src/user-config.js';import{AISubtitleHTTP}from'../src/ai-http.js';import{ProviderHub}from'../src/providers.js';import{PrivateRecords}from'../src/private-records.js';
const dirs:string[]=[];afterEach(()=>{vi.unstubAllEnvs();dirs.splice(0).forEach(d=>rmSync(d,{recursive:true,force:true}));});
function fixture(){const dir=mkdtempSync(join(tmpdir(),'subsyncer-admin-'));dirs.push(dir);vi.stubEnv('CONFIG_DIR',join(dir,'configs'));vi.stubEnv('AI_CACHE_DIR',join(dir,'ai-subtitles'));vi.stubEnv('ADMIN_STATE_DIR',join(dir,'admin'));const salt=randomBytes(16).toString('hex'),secret=randomBytes(32).toString('hex'),passwordHash=salt+':'+scryptSync('test-password',Buffer.from(salt,'hex'),64).toString('hex');const auth=new AdminAuth(false,{username:'operator',passwordHash,sessionSecret:secret});const users=new UserConfigStore(join(dir,'configs')),base=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),ai=new AISubtitleHTTP(base,new ProviderHub(),{resolve:t=>users.get(t)?base:null}),telemetry=new AdminTelemetry(),handler=new AdminHTTP(base,{users,ai,telemetry,auth});return{dir,handler,users,auth};}
async function call(handler:AdminHTTP,path:string,method='GET',body?:unknown,headers:Record<string,string>={}){const req=Readable.from(body===undefined?[]:[JSON.stringify(body)])as unknown as IncomingMessage;req.method=method;req.headers={host:'subs.example',...headers};let status=0,text='';const output:Record<string,string>={};const res={setHeader:(k:string,v:string)=>output[k]=v,writeHead:(s:number,h:Record<string,string>)=>{status=s;Object.assign(output,h);},end:(v:string)=>text=v||''}as unknown as ServerResponse;await handler.handle(req,res,new URL(path,'https://subs.example'));return{status,text,headers:output,data:()=>JSON.parse(text)};}
async function login(handler:AdminHTTP){const r=await call(handler,'/admin/api/login','POST',{username:'operator',password:'test-password'});expect(r.status).toBe(200);const cookie=r.headers['Set-Cookie']!.split(';')[0]!,session=await call(handler,'/admin/api/session','GET',undefined,{cookie});return{cookie,'x-admin-csrf':session.data().csrf};}
it('protects every admin API and rejects bad credentials and cross-origin login',async()=>{const{handler}=fixture();expect((await call(handler,'/admin')).status).toBe(303);expect((await call(handler,'/admin/api/snapshot')).status).toBe(401);expect((await call(handler,'/admin/api/settings','POST',{aiDailyLimit:100})).status).toBe(401);expect((await call(handler,'/admin/api/login','POST',{username:'operator',password:'bad'})).status).toBe(401);expect((await call(handler,'/admin/api/login','POST',{username:'operator',password:'test-password'},{origin:'https://evil.example'})).status).toBe(403);});
it('rejects wrong CSRF values of equal and unequal length',async()=>{const{handler}=fixture(),headers=await login(handler);for(const csrf of ['short','z'.repeat(32)])expect((await call(handler,'/admin/api/settings','POST',{aiDailyLimit:40},{...headers,'x-admin-csrf':csrf})).status).toBe(403);});
it('requires CSRF for changes, persists settings and revokes logged-out sessions',async()=>{const{handler}=fixture(),headers=await login(handler);expect((await call(handler,'/admin/api/settings','POST',{aiDailyLimit:40},{cookie:headers.cookie})).status).toBe(403);expect((await call(handler,'/admin/api/settings','POST',{aiDailyLimit:40},headers)).status).toBe(200);expect(runtimeSettings().aiDailyLimit).toBe(40);expect((await call(handler,'/admin/api/settings','POST',{apiKey:'forbidden'},headers)).status).toBe(400);expect((await call(handler,'/admin/api/logout','POST',{},headers)).status).toBe(200);expect((await call(handler,'/admin/api/snapshot','GET',undefined,{cookie:headers.cookie})).status).toBe(401);});
it('raises actual AI and sync enforcement limits without resetting usage',()=>{const{dir}=fixture();vi.stubEnv('SYNC_DAILY_LIMIT','3');const ai=new DailyBudget(1),sync=new SyncDailyBudget(join(dir,'sync-usage')),owner='a'.repeat(32);ai.reserve('test');expect(()=>ai.reserve('test')).toThrow();for(let i=0;i<3;i++)sync.reserve(owner);expect(()=>sync.reserve(owner)).toThrow();saveRuntimeSettings({aiDailyLimit:3,syncDailyLimit:5});expect(ai.reserve('test')).toMatchObject({limit:3,used:2,remaining:1});expect(sync.reserve(owner)).toBe(1);expect(sync.status(owner)).toMatchObject({limit:5,used:4});expect(saveRuntimeSettings({aiDailyLimit:0}).aiDailyLimit).toBe(0);expect(ai.reserve('test')).toMatchObject({enforced:false});});
it('returns installation UUIDs and safe report metadata while masking actual provider keys',async()=>{const{handler,users,dir}=fixture(),key='sensitive-subdl-key-12345',token=users.save(validateUserConfig({subdlApiKey:key}));new PrivateRecords<any>(join(dir,'feedback')).put('a'.repeat(64),{owner:token,subtitleId:'b'.repeat(32),kind:'timing',message:'Wrong offset '+key+' https://secret.example/?key='+key,createdAt:Date.now()});const headers=await login(handler),r=await call(handler,'/admin/api/snapshot','GET',undefined,{cookie:headers.cookie});expect(r.status).toBe(200);expect(r.data().summary.registered).toBe(1);expect(r.data().users[0].id).toMatch(/^[a-f0-9-]{36}$/);expect(r.text).not.toContain(key);expect(r.text).not.toContain(token);expect(r.text).not.toContain('secret.example');expect(r.data().reports[0].message).toContain('[redacted]');expect((await call(handler,'/admin/api/report','POST',{id:'a'.repeat(64),status:'resolved'},headers)).status).toBe(200);expect((await call(handler,'/admin/api/snapshot','GET',undefined,{cookie:headers.cookie})).data().reports[0].status).toBe('resolved');});
it('disables an installation without deleting its configuration or revealing its token',async()=>{const{handler,users}=fixture(),token=users.save(validateUserConfig({verify:false})),headers=await login(handler),id=users.adminUsers()[0]!.id;expect((await call(handler,'/admin/api/user','POST',{id,disabled:true},headers)).status).toBe(200);expect(users.get(token)).toBeNull();expect(users.adminUsers()).toHaveLength(1);expect((await call(handler,'/admin/api/user','POST',{id,disabled:false},headers)).status).toBe(200);expect(users.get(token)).not.toBeNull();});

it('preserves active login limits under address churn and ignores untrusted proxy identity',async()=>{
 const {auth}=fixture(),res={} as ServerResponse;
 const req=(ip:string,identity='fake')=>({socket:{remoteAddress:ip},headers:{'remote-user':identity}} as unknown as IncomingMessage);
 for(let i=0;i<12;i++)expect(await auth.login(req('203.0.113.1',String(i)),res,{username:'wrong'})).toBe('invalid');
 expect(await auth.login(req('203.0.113.1','fresh'),res,{username:'wrong'})).toBe('limited');
 // Distinct /64 networks fill the table; a new client still gets a slot by evicting a client that is not locked out.
 for(let i=0;i<499;i++)expect(await auth.login(req('2001:4860:'+(i+1).toString(16)+'::1'),res,{username:'wrong'})).toBe('invalid');
 expect(await auth.login(req('203.0.113.2'),res,{username:'wrong'})).toBe('invalid');
 expect(await auth.login(req('203.0.113.1'),res,{username:'wrong'})).toBe('limited');
});
it('keys IPv6 login failures by /64 so rotating addresses within one network share a limit',async()=>{
 const {auth}=fixture(),res={} as ServerResponse;
 const req=(ip:string)=>({socket:{remoteAddress:ip},headers:{}} as unknown as IncomingMessage);
 for(let i=0;i<12;i++)expect(await auth.login(req('2001:db8:1:2::'+(i+1).toString(16)),res,{username:'wrong'})).toBe('invalid');
 expect(await auth.login(req('2001:db8:1:2:ffff::9'),res,{username:'wrong'})).toBe('limited');
 expect(await auth.login(req('2001:db8:1:3::1'),res,{username:'wrong'})).toBe('invalid');
});
it('a trusted proxy identity is one more failure bucket, never a fresh one for the same client address',async()=>{
 const {auth}=fixture(),res={} as ServerResponse;
 // The authenticating proxy must be the socket peer (loopback here).
 const req=(identity:string)=>({socket:{remoteAddress:'127.0.0.1'},headers:{'remote-user':identity}} as unknown as IncomingMessage);
 for(let i=0;i<12;i++)await auth.login(req('blocked'),res,{username:'wrong'},true);
 expect(await auth.login(req('blocked'),res,{username:'wrong'},true)).toBe('limited');
 // Changed 2026-11-27 (audit): a new Remote-User from the same address used to get its own bucket.
 expect(await auth.login(req('other'),res,{username:'wrong'},true)).toBe('limited');
});
