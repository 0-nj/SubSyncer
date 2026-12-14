import {afterEach,beforeEach,describe,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {audioOnly,audioSync,homeServer,lockedSelfHostSettings,runtimeSettings,saveRuntimeSettings,selfHostLocked,voiceGender} from '../src/runtime-settings.js';
import {webdavConfig} from '../src/video-sync/webdav.js';

// SELF_HOST_FEATURES=false on the public addon (2026-12-14): self-host features stay off whatever else is set.
const KEYS=['SELF_HOST_FEATURES','ADMIN_STATE_DIR','HOME_SERVER','AUDIO_SYNC','AUDIO_ONLY','VOICE_GENDER','AIOSTREAMS_WEBDAV_URL','AIOSTREAMS_WEBDAV_USER','AIOSTREAMS_WEBDAV_PASS','AIOSTREAMS_LOGS_URL'];
let dir='';
const before:Record<string,string|undefined>={};
beforeEach(()=>{for(const k of KEYS){before[k]=process.env[k];delete process.env[k];}dir=mkdtempSync(join(tmpdir(),'lock-'));process.env.ADMIN_STATE_DIR=dir;});
afterEach(()=>{for(const k of KEYS){if(before[k]===undefined)delete process.env[k];else process.env[k]=before[k];}rmSync(dir,{recursive:true,force:true});});
const everythingOn=()=>{
 saveRuntimeSettings({homeServer:true,audioSync:true,audioOnly:true});
 Object.assign(process.env,{HOME_SERVER:'true',AUDIO_SYNC:'true',AUDIO_ONLY:'true',VOICE_GENDER:'true',AIOSTREAMS_WEBDAV_URL:'http://aio.local:3000/webdav',AIOSTREAMS_WEBDAV_USER:'u',AIOSTREAMS_WEBDAV_PASS:'p',AIOSTREAMS_LOGS_URL:'http://aio.local:3000'});
};

describe('SELF_HOST_FEATURES=false',()=>{
 it('changes nothing while unset',()=>{
  everythingOn();
  expect(selfHostLocked()).toBe(false);
  expect([homeServer(),audioSync(),audioOnly(),voiceGender(),!!webdavConfig()]).toEqual([true,true,true,true,true]);
  expect(lockedSelfHostSettings()).toEqual([]);
 });
 it('turns every self-host feature off, saved ticks and environment alike, and names what it ignores',()=>{
  everythingOn();process.env.SELF_HOST_FEATURES='false';
  expect([homeServer(),audioSync(),audioOnly(),voiceGender(),webdavConfig()]).toEqual([false,false,false,false,undefined]);
  expect(runtimeSettings()).toMatchObject({selfHostLocked:true,homeServer:false,audioSync:false,audioOnly:false});
  expect(lockedSelfHostSettings()).toEqual(['homeServer','audioSync','audioOnly','HOME_SERVER','AUDIO_SYNC','AUDIO_ONLY','VOICE_GENDER','AIOSTREAMS_WEBDAV_URL','AIOSTREAMS_LOGS_URL']);
 });
 it('voice gender: VOICE_GENDER is the default, the Self-host tick wins (2026-12-14)',()=>{
  expect(voiceGender()).toBe(false);
  process.env.VOICE_GENDER='true';expect(voiceGender()).toBe(true);
  expect(saveRuntimeSettings({voiceGender:false})).toMatchObject({voiceGender:false});expect(voiceGender()).toBe(false);
  delete process.env.VOICE_GENDER;saveRuntimeSettings({voiceGender:true});expect(voiceGender()).toBe(true);
  expect(()=>saveRuntimeSettings({voiceGender:'yes'})).toThrow(/voice gender/);
 });
 it('refuses to save the locked switches, but keeps the AIOStreams proxy services and other settings',()=>{
  process.env.SELF_HOST_FEATURES='false';
  for(const name of ['homeServer','audioSync','audioOnly','voiceGender'])expect(()=>saveRuntimeSettings({[name]:true})).toThrow(/locked/);
  expect(saveRuntimeSettings({selfHostOff:['realdebrid'],queueLimit:10})).toMatchObject({selfHostOff:['realdebrid'],queueLimit:10,homeServer:false});
 });
});
