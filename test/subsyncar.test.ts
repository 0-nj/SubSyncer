import {mockNetwork} from './mock-network.js';
import { describe,it,expect,vi } from 'vitest';
import { mkdtempSync,readFileSync,readdirSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { UserConfigStore,validateUserConfig,applyUserConfig } from '../src/user-config.js';
import { loadConfig } from '../src/config.js';
import { canonicalLanguage, stremioLanguage } from '../src/languages.js';
import { langMatches } from '../src/score/score.js';
import { buildLabel } from '../src/label/label.js';
import { capPerLanguage } from '../src/pipeline.js';
import { decodeSubtitle } from '../src/shift/encoding.js';
import { createApp } from '../src/server.js';
import { ProviderHub } from '../src/providers.js';
import { isPublicAddress,publicFetch } from '../src/public-fetch.js';
import { fetchShifted } from '../src/shift/route.js';
import { extractSrt } from '../src/upstream/subdl.js';
import { zipSync,strToU8 } from 'fflate';
const srt='1\n00:00:01,000 --> 00:00:03,000\nHello\n';
describe('Arabic language and text',()=>{
 it.each(['ar','ara','arabic',' Arabic ','العربية'])('normalizes %s across providers',code=>{
  expect(canonicalLanguage(code)).toBe('ar');expect(stremioLanguage(code)).toBe('ara');expect(langMatches(code,['ara'])).toBe(true);
 });
 it('caps alias variants as one language',()=>{
  expect(capPerLanguage(['ar','ara','arabic','en'].map(lang=>({raw:{lang}})),1).map(c=>c.raw.lang)).toEqual(['ar','en']);
 });
 it('expands an Arabic environment preference',()=>expect(loadConfig({UPSTREAM_BASE:'https://a.example',LANG_PREF:'ara'}).langPref).toEqual(['ar','ara','arabic']));
 it('translates result notes and retains the source',()=>{
  const label=buildLabel({raw:{id:'ss:1',url:'https://a.example',lang:'ar',upstream:'SubSource'},parsed:{sdh:false,dub:false,parser:'none',confidence:0},releaseText:'',score:1,reasons:['timing confirmed','ads removed'],verification:{ok:true,status:200,agreement:.9,offset:0,timingAnchored:true}},0,1,'ar');
  expect(label).toContain('العربية');expect(label).toContain('توقيت مؤكد');expect(label).toContain('تمت إزالة الإعلانات');expect(label).toContain('توقيت مؤكد');expect(label).toContain('SubSource');
 });
 it('retains Arabic encoding during repaired-file playback',async()=>{
  const original=Buffer.concat([Buffer.from('1\n00:00:01,000 --> 00:00:03,000\n'),Buffer.from([0xe3,0xd1,0xcd,0xc8,0xc7])]);
  mockNetwork(async()=>new Response(original));
  try {expect(await fetchShifted({url:'https://subtitles.example/test.srt',offset:0,rate:1,flags:'a'})).toContain('مرحبا');}finally{vi.unstubAllGlobals();}
 });
 it('decodes Windows-1256 Arabic using a language hint',()=>{
  const b=Buffer.from([0xe3,0xd1,0xcd,0xc8,0xc7]);expect(decodeSubtitle(b,'ara').text).toBe('مرحبا');
 });
 it('repairs Arabic UTF-8 mojibake',()=>{
  const bad=new TextDecoder('windows-1252').decode(Buffer.from('مرحبا','utf8'));
  expect(decodeSubtitle(Buffer.from(bad)).text).toBe('مرحبا');
 });
});
describe('configuration isolation',()=>{
 it('does not inherit operator keys into a user install',()=>{
  const base=loadConfig({UPSTREAM_BASE:'https://operator.example',SUBDL_API_KEY:'operator-secret',OPENSUBTITLES_API_KEY:'operator-os'});
  const c=applyUserConfig(base,validateUserConfig({upstreams:['https://user.example/manifest.json'],language:'ara'}));
  expect(c.subdlApiKey).toBeUndefined();expect(c.opensubtitlesApiKey).toBeUndefined();expect(c.upstreamBases).toEqual(['https://opensubtitles-v3.strem.io','https://user.example']);expect(c.langPref).toContain('ar');
 });
 it('persists encrypted config, survives reopening, and revokes tokens',()=>{
  const dir=mkdtempSync(join(tmpdir(),'subsyncar-'));try {
   const store=new UserConfigStore(dir);const c=validateUserConfig({subdlApiKey:'private-test-key',language:'ar'});const token=store.save(c);
   expect(readFileSync(join(dir,token+'.json')).includes(Buffer.from('private-test-key'))).toBe(false);
   expect(new UserConfigStore(dir).get(token)).toEqual(c);expect(store.get('../encryption.key')).toBeNull();expect(store.delete(token)).toBe(true);expect(store.get(token)).toBeNull();
  }finally{rmSync(dir,{recursive:true,force:true});}
 });
 it('includes default sources and rejects incomplete login, private URLs and excessive lists',()=>{
  expect(validateUserConfig({}).communityToken).toBe('shared');expect(()=>validateUserConfig({opensubtitlesUsername:'me',opensubtitlesPassword:'secret'})).toThrow('API key');
  expect(()=>validateUserConfig({upstreams:['http://127.0.0.1/manifest.json']})).toThrow('public');expect(()=>validateUserConfig({upstreams:Array(13).fill('https://a.example')})).toThrow('12');
 });
 it('creates an install through HTTP and invalidates it when revoked',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'subsyncar-http-'));const base=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'});
  const providers=new ProviderHub((async()=>new Response(JSON.stringify({key:{valid:true},available:['charlie']}))) as typeof fetch);
  const server=createServer(createApp(base,{users:new UserConfigStore(dir),providers}));await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  try{
   const c={wyzieApiKey:'private-key',language:'ar',resultLocale:'en'};const validation=await fetch(origin+'/api/validate',{method:'POST',body:JSON.stringify(c)}).then(r=>r.json()) as {validationToken:string};
   const r=await fetch(origin+'/api/config',{method:'POST',body:JSON.stringify({...c,validationToken:validation.validationToken})});expect(r.status).toBe(201);const data=await r.json() as {manifestUrl:string,deleteUrl:string};expect(JSON.stringify(data)).not.toContain('private-key');
   const manifest=await fetch(origin+new URL(data.manifestUrl).pathname);expect(manifest.status).toBe(200);const m=await manifest.json() as {id:string,name:string,behaviorHints:{configurationRequired:boolean}};expect(m.id).toBe('com.subsyncar');expect(m.name).toBe('SubSyncer');expect(m.behaviorHints.configurationRequired).toBe(false);
   expect((await fetch(origin+'/manifest.json').then(r=>r.json()) as {behaviorHints:{configurationRequired:boolean}}).behaviorHints.configurationRequired).toBe(true);
   const rank=await fetch(origin+new URL(data.manifestUrl).pathname.replace('/manifest.json','/r/1/manifest.json')).then(r=>r.json()) as {id:string};expect(rank.id).toBe('com.subsyncar.r1');
   expect((await fetch(origin+new URL(data.deleteUrl).pathname,{method:'DELETE'})).status).toBe(200);expect((await fetch(origin+new URL(data.manifestUrl).pathname)).status).toBe(404);
   expect((await fetch(origin+'/c/bm90anNvbg/manifest.json')).status).toBe(400);
  }finally{await new Promise<void>(r=>server.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
 });
});
describe('public networking and archives',()=>{
 it.each(['127.0.0.1','10.1.1.1','192.168.0.1','172.18.0.2','169.254.169.254','100.64.0.1','::1','fc00::1','fe80::1','::ffff:127.0.0.1','::ffff:10.1.2.3'])('blocks private address %s',ip=>expect(isPublicAddress(ip)).toBe(false));
 it('allows public addresses',()=>{expect(isPublicAddress('1.1.1.1')).toBe(true);expect(isPublicAddress('2606:4700:4700::1111')).toBe(true);});
 it('rejects a DNS name resolving to loopback',async()=>{await expect(publicFetch('http://localtest.me/')).rejects.toThrow('Unsafe remote address');});
 it('selects the requested episode in a ZIP pack',()=>{
  const zip=zipSync({'Show.S01E01.srt':strToU8(srt),'Show.S01E02.srt':strToU8(srt.replace('Hello','Episode 2'))});
  expect(extractSrt(zip,{season:1,episode:2})).toContain('Episode 2');expect(()=>extractSrt(zip,{season:1,episode:3})).toThrow('Episode not found');
 });
});
