import {describe,expect,it} from 'vitest';
import {adminUserId} from '../src/admin-id.js';
import {playerClient,setLogClient,setLogInstall,tagLine,withLogContext,withLogInstall} from '../src/log-context.js';

const token='t'.repeat(32),other='A'.repeat(32);
describe('log install tags',()=>{
 it('adds the admin id, never the token, once the request owner is known',async()=>{
  await withLogContext(async()=>{
   expect(tagLine('{"event":"x"}')).toBe('{"event":"x"}');
   setLogInstall(token);await Promise.resolve();
   const line=tagLine('{"event":"x"}') as string;
   expect(JSON.parse(line)).toEqual({install:adminUserId(token),event:'x'});
   expect(line).not.toContain(token);
   expect(tagLine('plain text')).toBe('plain text');
  });
  expect(tagLine('{"event":"x"}')).toBe('{"event":"x"}');
 });
 it('queued work keeps its own owner',()=>withLogContext(()=>{
  setLogInstall(other);
  withLogInstall(token,()=>expect(JSON.parse(tagLine('{}') as string).install).toBe(adminUserId(token)));
  expect(JSON.parse(tagLine('{}') as string).install).toBe(adminUserId(other));
 }));

 it('names the player and tags lines with it',()=>{
  expect(playerClient('Nuvio/1.4.2 (Android 14)')).toBe('nuvio');
  expect(playerClient('Fusion/3.1 CFNetwork/1494 Darwin/23.4.0')).toBe('fusion');
  expect(playerClient('Mozilla/5.0 (Windows NT 10.0) Stremio/5.0')).toBe('stremio-desktop');
  expect(playerClient('Mozilla/5.0 (Linux; Android 13) Stremio')).toBe('stremio-android');
  expect(playerClient('Mozilla/5.0 Chrome/130','https://web.stremio.com')).toBe('stremio-web');
  expect(playerClient('okhttp/4.12.0')).toBe('android-app');
  expect(playerClient('')).toBe('none');
  withLogContext(()=>{setLogClient('Nuvio/1.4');setLogInstall(token);expect(JSON.parse(tagLine('{"event":"x"}') as string)).toEqual({install:adminUserId(token),client:'nuvio',event:'x'});});
 });
});

it('collects the problems one request logs, without links or long ids',async()=>{
 const {withLogContext,logTrail,tagLine}=await import('../src/log-context.js');
 const outside=withLogContext(()=>{tagLine(JSON.stringify({event:'search_sources'}));tagLine(JSON.stringify({event:'source_search_failed',source:'Subs.ro',status:400,detail:'Error: HTTP 400 https://subs.ro/api?key=abcdefghijklmnopqrstuvwxyz123'}));tagLine(JSON.stringify({event:'stream_bridge_list',addonsFailed:0}));return logTrail();});
 expect(outside).toEqual([{event:'source_search_failed',source:'Subs.ro',status:400,detail:'Error: HTTP 400 [link]'}]);
 expect(withLogContext(()=>logTrail())).toEqual([]);
});
