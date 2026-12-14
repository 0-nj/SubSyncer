import {afterEach,beforeEach,describe,expect,it} from 'vitest';
import {existsSync,mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {aioServer,aioServerDraft,lockedSelfHostSettings,runtimeSettings,saveRuntimeSettings} from '../src/runtime-settings.js';
import {checkWebdav,webdavConfig} from '../src/video-sync/webdav.js';
import {aioLogsConfig,checkAioLogs} from '../src/video-sync/aio-logs.js';

// 2026-12-14: the owner's AIOStreams address and logins can be set in the admin Self-host tab instead of .env.
const KEYS=['SELF_HOST_FEATURES','ADMIN_STATE_DIR','AIOSTREAMS_WEBDAV_URL','AIOSTREAMS_WEBDAV_USER','AIOSTREAMS_WEBDAV_PASS','AIOSTREAMS_LOGS_URL','AIOSTREAMS_LOGS_USER','AIOSTREAMS_LOGS_PASS'];
let dir='';const before:Record<string,string|undefined>={};
beforeEach(()=>{for(const k of KEYS){before[k]=process.env[k];delete process.env[k];}dir=mkdtempSync(join(tmpdir(),'aio-'));process.env.ADMIN_STATE_DIR=dir;});
afterEach(()=>{for(const k of KEYS){if(before[k]===undefined)delete process.env[k];else process.env[k]=before[k];}rmSync(dir,{recursive:true,force:true});});
const full={url:'http://aiostreams:3000/',webdavUser:'subsyncer',webdavPass:'dav-secret',logsUser:'subsyncerlogs',logsPass:'log-secret'};

describe('AIOStreams logins in the Self-host tab',()=>{
 it('saves one address and two logins; WebDAV and the log read them; the dashboard never gets a password back',()=>{
  const settings=saveRuntimeSettings({aiostreams:full});
  expect(settings.aiostreams).toEqual({url:'http://aiostreams:3000',webdavUser:'subsyncer',webdavPassSet:true,logsUser:'subsyncerlogs',logsPassSet:true,fromEnv:false});
  expect(JSON.stringify(runtimeSettings())).not.toMatch(/secret/);
  expect(webdavConfig()).toMatchObject({origin:'http://aiostreams:3000',basePath:'/webdav',auth:'Basic '+Buffer.from('subsyncer:dav-secret').toString('base64')});
  expect(aioLogsConfig()).toEqual({origin:'http://aiostreams:3000',user:'subsyncerlogs',pass:'log-secret'});
  expect(statSync(join(dir,'settings.json')).mode&0o777).toBe(0o600);
 });
 it('wins over the environment, keeps a password left empty, and forgetting brings the environment back',()=>{
  Object.assign(process.env,{AIOSTREAMS_WEBDAV_URL:'http://env:3000/webdav',AIOSTREAMS_WEBDAV_USER:'envdav',AIOSTREAMS_WEBDAV_PASS:'env-dav',AIOSTREAMS_LOGS_URL:'http://env:3000',AIOSTREAMS_LOGS_USER:'envlog',AIOSTREAMS_LOGS_PASS:'env-log'});
  expect(runtimeSettings().aiostreams).toEqual({url:'http://env:3000',webdavUser:'envdav',webdavPassSet:true,logsUser:'envlog',logsPassSet:true,fromEnv:true});
  // moving to the dashboard without retyping: the passwords in use are carried over
  saveRuntimeSettings({aiostreams:{url:'http://aiostreams:3000',webdavUser:'envdav',logsUser:'envlog'}});
  expect(aioServer()).toMatchObject({webdavUrl:'http://aiostreams:3000/webdav',webdavPass:'env-dav',logsPass:'env-log',fromEnv:false});
  saveRuntimeSettings({aiostreams:{url:'http://aiostreams:3000',webdavUser:'envdav',logsUser:'envlog',logsPass:'new-log'}});
  expect(aioServer()).toMatchObject({webdavPass:'env-dav',logsPass:'new-log'});
  // an emptied user turns that part off
  saveRuntimeSettings({aiostreams:{url:'http://aiostreams:3000',webdavUser:'envdav',logsUser:''}});
  expect(aioLogsConfig()).toBeUndefined();expect(webdavConfig()).toBeDefined();
  saveRuntimeSettings({aiostreams:null});
  expect(aioServer()).toMatchObject({webdavUrl:'http://env:3000/webdav',logsUser:'envlog',fromEnv:true});
  expect(JSON.parse(readFileSync(join(dir,'settings.json'),'utf8'))).not.toHaveProperty('aiostreams');
 });
 it('refuses a bad address or name, a missing password, and any change on a locked server',()=>{
  expect(()=>saveRuntimeSettings({aiostreams:{...full,url:'ftp://aio'}})).toThrow(/address/);
  expect(()=>saveRuntimeSettings({aiostreams:{...full,url:'http://u:p@aio:3000'}})).toThrow(/without a login/);
  expect(()=>saveRuntimeSettings({aiostreams:{...full,webdavUser:'a:b'}})).toThrow(/colons/);
  expect(()=>saveRuntimeSettings({aiostreams:{url:full.url,webdavUser:'x'}})).toThrow(/WebDAV password/);
  expect(()=>saveRuntimeSettings({aiostreams:'x'})).toThrow();
  saveRuntimeSettings({aiostreams:full});
  process.env.SELF_HOST_FEATURES='false';
  expect(()=>saveRuntimeSettings({aiostreams:null})).toThrow(/locked/);
  expect([webdavConfig(),aioLogsConfig()]).toEqual([undefined,undefined]);
  expect(lockedSelfHostSettings()).toContain('aiostreams');
 });
 it('an empty address never switches the environment off',()=>{
  Object.assign(process.env,{AIOSTREAMS_WEBDAV_URL:'http://env:3000/webdav',AIOSTREAMS_WEBDAV_USER:'envdav',AIOSTREAMS_WEBDAV_PASS:'env-dav'});
  expect(()=>saveRuntimeSettings({aiostreams:{url:'',webdavUser:'subsyncer',webdavPass:'x'}})).toThrow(/address/);
  saveRuntimeSettings({aiostreams:{url:'',webdavUser:'',logsUser:''}});
  expect(JSON.parse(readFileSync(join(dir,'settings.json'),'utf8'))).not.toHaveProperty('aiostreams');
  expect(webdavConfig()).toMatchObject({origin:'http://env:3000',basePath:'/webdav'});
 });
 it('Test connection can check typed boxes before they are saved',()=>{
  Object.assign(process.env,{AIOSTREAMS_WEBDAV_URL:'http://env:3000/webdav',AIOSTREAMS_WEBDAV_USER:'envdav',AIOSTREAMS_WEBDAV_PASS:'env-dav'});
  const draft=aioServerDraft({url:'http://aiostreams:3000',webdavUser:'envdav',logsUser:'hov',logsPass:'typed'});
  expect(aioLogsConfig(draft)).toEqual({origin:'http://aiostreams:3000',user:'hov',pass:'typed'});
  expect(webdavConfig(draft)).toMatchObject({origin:'http://aiostreams:3000',auth:'Basic '+Buffer.from('envdav:env-dav').toString('base64')});
  expect(aioLogsConfig()).toBeUndefined();
  expect(existsSync(join(dir,'settings.json'))).toBe(false);
 });
 it('tests the connection with plain answers',async()=>{
  expect(await checkWebdav(undefined)).toBe('not set');
  expect(await checkAioLogs(undefined)).toBe('not set');
  saveRuntimeSettings({aiostreams:full});
  const ok=(async(url:string|URL|Request)=>{const p=new URL(String(url)).pathname;
   if(p==='/api/v1/auth/login')return new Response('{}',{status:200,headers:{'set-cookie':'aiostreams.session=s; Path=/'}});
   if(p==='/api/v1/dashboard/logs')return Response.json({data:{logs:[]}});
   return new Response('<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"></D:multistatus>',{status:207});}) as typeof fetch;
  expect([await checkWebdav(webdavConfig(),ok),await checkAioLogs(aioLogsConfig(),ok)]).toEqual(['ok','ok']);
  const refused=(async()=>new Response('',{status:401})) as typeof fetch;
  expect(await checkWebdav(webdavConfig(),refused)).toMatch(/^login refused.*webdav permission/);
  expect(await checkAioLogs(aioLogsConfig(),refused)).toMatch(/^login refused/);
  const notAdmin=(async(url:string|URL|Request)=>new URL(String(url)).pathname==='/api/v1/auth/login'?new Response('{}',{status:200,headers:{'set-cookie':'aiostreams.session=s'}}):new Response('',{status:403})) as typeof fetch;
  expect(await checkAioLogs(aioLogsConfig(),notAdmin)).toMatch(/not an AIOStreams admin/);
  const down=(async()=>{throw Error('connect ECONNREFUSED');}) as typeof fetch;
  expect(await checkAioLogs(aioLogsConfig(),down)).toMatch(/^cannot reach http:\/\/aiostreams:3000/);
 });
});
