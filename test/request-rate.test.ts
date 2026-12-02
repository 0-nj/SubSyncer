import {expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {IncomingMessage} from 'node:http';
import {RequestRateLimits,requestKind,clientAddress,normalizeIP} from '../src/request-rate.js';
it('enforces reduced bursts, refills continuously and isolates UUIDs',()=>{
 const limits=new RequestRateLimits();
 for(let i=0;i<4;i++)expect(limits.take('search','a','ip',0)).toBe(0);
 expect(limits.take('search','a','ip',0)).toBe(4);
 expect(limits.take('search','a','ip',2000)).toBe(2);
 expect(limits.take('search','a','ip',3600)).toBe(0);
 expect(limits.take('search','b','ip',0)).toBe(0);
 for(let i=0;i<8;i++)expect(limits.take('download','a','ip',0)).toBe(0);
 expect(limits.take('download','a','ip',0)).toBe(2);
 expect(limits.take('download','a','ip',1200)).toBe(0);
});
it('enforces fractional AI and sync start rates without changing concurrent work',()=>{
 const limits=new RequestRateLimits();
 expect(limits.take('ai','a','ip',0)).toBe(0);expect(limits.take('ai','a','ip',0)).toBe(0);
 expect(limits.take('ai','a','ip',0)).toBe(24);expect(limits.take('ai','a','ip',24000)).toBe(0);
 expect(limits.take('sync','a','ip',0)).toBe(0);expect(limits.take('sync','a','ip',0)).toBe(36);
});
it('limits rotating UUIDs by IP and does not charge rejected requests',()=>{
 const limits=new RequestRateLimits();for(let i=0;i<255;i++)expect(limits.take('search',String(i),'ip',0)).toBe(0);
 expect(limits.take('search','new','ip',0)).toBe(1);expect(limits.take('search','new','other',0)).toBe(0);
 expect(limits.take('search','new','ip',1000)).toBe(0);
});
it('persists three successful creations per UTC day with no hourly cap; failures roll back',()=>{
 const dir=mkdtempSync(join(tmpdir(),'request-limits-')),now=Date.parse('2026-10-17T23:59:00Z');
 try{let limits=new RequestRateLimits(dir);
 expect(()=>limits.create('ip',()=>{throw Error('save failed');},now)).toThrow('save failed');
 for(let i=0;i<3;i++)limits.create('ip',()=>i,now);
 limits=new RequestRateLimits(dir);expect(limits.creationRetry('ip',now)).toBe(60);
 expect(()=>limits.create('ip',()=>0,now)).toThrow('Installation daily limit');
 expect(limits.creationRetry('other',now)).toBe(0);expect(limits.creationRetry('ip',now+60000)).toBe(0);
 limits.create('ip',()=>true,now+60000);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
it('ignores spoofed headers unless the socket peer is a trusted proxy and walks from the right',()=>{
 const req=(peer:string,xff:string)=>({socket:{remoteAddress:peer},headers:{'x-forwarded-for':xff,'cf-connecting-ip':'1.1.1.1','remote-user':'fake'}} as unknown as IncomingMessage);
 const trusted=new Set(['172.18.0.16','172.18.0.2']);
 expect(clientAddress(req('203.0.113.1','1.1.1.1'),trusted)).toBe('203.0.113.1');
 expect(clientAddress(req('172.18.0.16','1.1.1.1, 203.0.113.1, 172.18.0.2'),trusted)).toBe('203.0.113.1');
 expect(clientAddress(req('172.18.0.16','invalid'),trusted)).toBe('172.18.0.16');
 expect(normalizeIP('::ffff:203.0.113.1')).toBe('203.0.113.1');
 expect(normalizeIP('2001:0db8:0:0::1')).toBe(normalizeIP('2001:db8::1'));
});
it('uses CF-Connecting-IP only when the verified hop in front of the trusted proxy is a Cloudflare edge and Cloudflare is enabled',()=>{
 const req=(peer:string,xff:string,cf?:string)=>({socket:{remoteAddress:peer},headers:{'x-forwarded-for':xff,...(cf===undefined?{}:{'cf-connecting-ip':cf})}} as unknown as IncomingMessage);
 const trusted=new Set(['172.18.0.16']);
 expect(clientAddress(req('172.18.0.16','162.158.10.1','198.51.100.7'),trusted,true)).toBe('198.51.100.7');
 expect(clientAddress(req('172.18.0.16','2606:4700::1','2001:db8::7'),trusted,true)).toBe('2001:db8::7');
 expect(clientAddress(req('172.18.0.16','162.158.10.1','198.51.100.7'),trusted)).toBe('162.158.10.1');
 // A direct-to-origin client cannot forge the visitor address.
 expect(clientAddress(req('172.18.0.16','203.0.113.9','198.51.100.7'),trusted,true)).toBe('203.0.113.9');
 expect(clientAddress(req('162.158.10.1','','198.51.100.7'),trusted,true)).toBe('162.158.10.1');
 expect(clientAddress(req('172.18.0.16','162.158.10.1','not-an-ip'),trusted,true)).toBe('162.158.10.1');
 expect(clientAddress(req('172.18.0.16','162.158.10.1'),trusted,true)).toBe('162.158.10.1');
});
it('classifies expensive public and private routes but excludes polling, assets, health and preflight',()=>{
 const owner='a'.repeat(32);
 for(const path of [`/u/${owner}/r/2/subtitles/series/tt1:1:1.json`,`/u/${owner}/api/subtitles/sources`,'/subtitles/movie/tt1.json'])expect(requestKind(path,'GET')).toBe('search');
 for(const path of [`/file/${owner}.srt`,`/select/${owner}.srt`,`/ai/job/${owner}.srt`,'/sync/download/abc.srt'])expect(requestKind(path,'GET')).toBe('download');
 expect(requestKind(`/u/${owner}/api/subtitles/translate-source`,'POST')).toBe('ai');
 expect(requestKind(`/u/${owner}/api/subtitles/sync`,'POST')).toBe('sync');
 for(const path of ['/health','/favicon.ico',`/ai/job/${owner}.json`,`/u/${owner}/manifest.json`])expect(requestKind(path,'GET')).toBeUndefined();
 expect(requestKind('/subtitles/movie/tt1.json','OPTIONS')).toBeUndefined();
});
it('does not throttle website title search, catalogs or title details for public or saved installs',()=>{
 const owner='a'.repeat(32);
 for(const route of ['search','discover','trending','media','episodes','recommendations','versions','preview']){
  for(const prefix of ['',`/u/${owner}`])for(const method of ['GET','HEAD']){
   expect(requestKind(prefix+'/api/subtitles/'+route,method)).toBeUndefined();
  }
 }
});
