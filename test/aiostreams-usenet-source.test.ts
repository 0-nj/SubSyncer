import {expect,it} from 'vitest';
import {findVideoFiles,isAioStreamsAddon,isAioBuiltinUsenet,publicAioInstance} from '../src/video-sync/sources.js';
import {loadConfig} from '../src/config.js';

// Shaped like a real AIOStreams answer (2026-12-02): rows link to /api/v1/debrid/playback/…, which redirects (307) to
// /api/v1/usenet/stream/<token>; AIOStreams labels its own Usenet rows streamData {type:'usenet', service:{id:'aiostreams'}}.
const name='Show.S01E01.1080p.WEB-FLUX.mkv';
const link=(n:number)=>`https://aio.example/api/v1/debrid/playback/cfg${n}/part/part/part/${n}.mkv`;
const row=(n:number,filename=name,service='aiostreams',type='usenet',videoSize=5_000_000,library=false)=>({name:'⚡',url:link(n),behaviorHints:{filename,videoSize},streamData:{type,service:{id:service,cached:true},library}});
let asked:string[]=[];
const addon=(streams:unknown[],id='com.aiostreams.viren070.00000000-aaa')=>(async(url:string|URL|Request,init?:RequestInit)=>{
 if(String(url).endsWith('/manifest.json'))return new Response(JSON.stringify({id}));
 asked.push(String((init?.headers as Record<string,string>|undefined)?.['User-Agent']));
 return new Response(JSON.stringify({streams}));
}) as typeof fetch;
const config=(addonUrl='https://aio.example/stremio/a/b/manifest.json',played?:string)=>({...loadConfig({PUBLIC_MODE:'true'}),streamAddons:[addonUrl],
 ...(played?{playbackVideo:{url:played,name,size:5_000_000,source:'stream-addon' as const}}:{})});
const hint={filename:name,videoSize:5_000_000};
const sources=(files:Array<{source:string}>)=>files.map(f=>f.source);

it('recognises only AIOStreams\' own Usenet rows',()=>{
 expect(isAioBuiltinUsenet(row(1))).toBe(true);
 expect(isAioBuiltinUsenet(row(1,name,'nzbdav'))).toBe(false);
 expect(isAioBuiltinUsenet(row(1,name,'torbox','debrid'))).toBe(false);
 expect(isAioBuiltinUsenet({url:link(1)})).toBe(false);
});

it('reads a stream picked from the SubSyncer list on a verified AIOStreams without asking for its rows again',async()=>{
 // AIOStreams' answers change between queries (other NZBs, new links): the picked link itself is what the player opened.
 asked=[];const files=await findVideoFiles(config(undefined,link(2)),hint,'series','tt1:1:1',{fetch:addon([row(9,'Different.mkv')])});
 expect(files).toEqual([expect.objectContaining({url:link(2),source:'aiostreams-usenet'})]);
 expect(asked).toEqual([]);
});

it('never treats nzbDAV, Easynews or other addons as AIOStreams Usenet',async()=>{
 const opts={skipImmediateRefresh:true};
 expect(sources(await findVideoFiles(config('https://aio.example/easynews/manifest.json',link(2)),hint,'series','tt1:1:3',{...opts,fetch:addon([row(2)],'org.easynews.plus')}))).not.toContain('aiostreams-usenet');
 // A picked link on another address is never opened there: only the same path on the addon's own address.
 expect((await findVideoFiles(config('https://moved.example/m/manifest.json',link(2)),hint,'series','tt1:1:4',{...opts,fetch:addon([row(2)])})).map(f=>f.url)).toEqual([link(2).replace('aio.example','moved.example')]);
 // Without the streams list: another Usenet service's row is not opened at all.
 expect(await findVideoFiles(config(),hint,'series','tt1:1:5',{...opts,fetch:addon([row(3,name,'nzbdav')])})).toEqual([]);
});

it('finds the named file among AIOStreams Usenet rows without the streams list, only when one fits',async()=>{
 const opts={skipImmediateRefresh:true};
 expect(await findVideoFiles(config(),hint,'series','tt1:1:6',{...opts,fetch:addon([row(1,'Other.S01E01.720p.mkv'),row(2)])}))
  .toEqual([expect.objectContaining({url:link(2),source:'aiostreams-usenet'})]);
 expect(await findVideoFiles(config(),hint,'series','tt1:1:7',{...opts,fetch:addon([row(1),row(2)])})).toEqual([]);
 expect(sources(await findVideoFiles(config(),{videoSize:5_000_000},'series','tt1:1:8',{...opts,fetch:addon([row(2)])}))).not.toContain('aiostreams-usenet');
});

it('prefers the AIOStreams library row when several NZBs share the file name',async()=>{
 const opts={skipImmediateRefresh:true};
 const rows=[row(1),row(2,name,'aiostreams','usenet',5_000_000,true),row(3)];
 asked=[];
 expect(await findVideoFiles(config(),hint,'series','tt1:2:1',{...opts,fetch:addon(rows)})).toEqual([expect.objectContaining({url:link(2),source:'aiostreams-usenet'})]);
 expect(asked[0]).toMatch(/^AIO/);
});

it('caches the manifest check per addon',async()=>{
 let calls=0;const f=(async()=>{calls++;return new Response(JSON.stringify({id:'com.aiostreams.viren070'}));}) as typeof fetch;
 expect(await isAioStreamsAddon('https://cache.example/m/manifest.json',f)).toBe(true);
 expect(await isAioStreamsAddon('https://cache.example/m/manifest.json',f)).toBe(true);
 expect(calls).toBe(1);
});

it('takes the library row of the played name even when AIOStreams now reports another size',async()=>{
 const opts={skipImmediateRefresh:true,aioRetryMs:0};
 const rows=[row(1,name,'aiostreams','usenet',7_000_000),row(2,name,'aiostreams','usenet',7_100_000,true)];
 expect(await findVideoFiles(config(),hint,'series','tt1:3:1',{...opts,fetch:addon(rows)})).toEqual([expect.objectContaining({url:link(2),source:'aiostreams-usenet'})]);
 // Without the library mark, another size is another NZB: not opened.
 expect(await findVideoFiles(config(),hint,'series','tt1:3:3',{...opts,fetch:addon([row(1,name,'aiostreams','usenet',7_000_000)])})).toEqual([]);
});

it('asks AIOStreams once more when its first answer has no fitting row',async()=>{
 let n=0;asked=[];
 const f=(async(url:string|URL|Request,init?:RequestInit)=>{
  if(String(url).endsWith('/manifest.json'))return new Response(JSON.stringify({id:'com.aiostreams.viren070.x'}));
  asked.push(String((init?.headers as Record<string,string>|undefined)?.['User-Agent']));
  return new Response(JSON.stringify({streams:n++?[row(4,name,'aiostreams','usenet',5_000_000,true)]:[row(1,'Other.S01E01.mkv')]}));
 }) as typeof fetch;
 const files=await findVideoFiles(config(),hint,'series','tt1:3:2',{skipImmediateRefresh:true,aioRetryMs:0,fetch:f});
 expect(files).toEqual([expect.objectContaining({url:link(4),source:'aiostreams-usenet'})]);
 expect(asked).toHaveLength(2);
});

it('carries AIOStreams\' own file size (streamData.size) beside the NZB size the player reports',async()=>{
 const r={...row(5,name,'aiostreams','usenet',5_000_000,true)};r.streamData={...r.streamData,size:4_630_000} as any;
 const files=await findVideoFiles(config(),hint,'series','tt1:4:1',{skipImmediateRefresh:true,aioRetryMs:0,fetch:addon([r])});
 expect(files).toEqual([expect.objectContaining({url:link(5),size:5_000_000,fileSize:4_630_000})]);
});

it('asks AIOStreams while the TorBox account lookup is still running',async()=>{
 const order:string[]=[];
 const f=(async(url:string|URL|Request,init?:RequestInit)=>{
  const u=new URL(String(url));
  if(u.pathname.endsWith('/manifest.json'))return new Response(JSON.stringify({id:'com.aiostreams.viren070.x'}));
  if(u.hostname.includes('torbox')){order.push('torbox-start');await new Promise(r=>setTimeout(r,200));order.push('torbox-end');return Response.json({success:true,data:[]});}
  order.push('aio');return new Response(JSON.stringify({streams:[row(6,name,'aiostreams','usenet',5_000_000,true)]}));
 }) as typeof fetch;
 const files=await findVideoFiles({...config(),torboxApiKey:'parallel-key'},hint,'series','tt1:5:1',{skipImmediateRefresh:true,aioRetryMs:0,fetch:f});
 expect(files).toEqual([expect.objectContaining({url:link(6),source:'aiostreams-usenet'})]);
 expect(order.indexOf('aio')).toBeLessThan(order.lastIndexOf('torbox-end'));
 expect(order.filter(x=>x==='aio')).toHaveLength(1);
});

it('offers the same-name posts nearest the played NZB size, to be confirmed by their served file size',async()=>{
 // The played row's NZB size is 4,630,000; later answers list other posts at about 5,000,000. A 3,000,000 row is too far off.
 const measured={filename:name,videoSize:4_630_000};
 const rows=[row(7,name,'aiostreams','usenet',5_000_000),row(8,name,'aiostreams','usenet',5_010_000),row(9,name,'aiostreams','usenet',5_020_000),row(10,name,'aiostreams','usenet',3_000_000)];
 const files=await findVideoFiles(config(),measured,'series','tt1:6:1',{skipImmediateRefresh:true,aioRetryMs:0,fetch:addon(rows)});
 expect(files).toEqual([expect.objectContaining({url:link(7),confirmSize:4_630_000}),expect.objectContaining({url:link(8),confirmSize:4_630_000})]);
 // A size-matching row needs no confirmation.
 const exact=await findVideoFiles(config(),measured,'series','tt1:6:2',{skipImmediateRefresh:true,aioRetryMs:0,fetch:addon([row(7),row(11,name,'aiostreams','usenet',4_630_000)])});
 expect(exact).toEqual([expect.objectContaining({url:link(11)})]);expect(exact[0]!.confirmSize).toBeUndefined();
});

it('uses the AIOStreams answer already asked in a TorBox-only round, and asks no other addon then',async()=>{
 const seen:string[]=[];
 const f=(async(url:string|URL|Request)=>{
  const u=new URL(String(url));seen.push(u.hostname+u.pathname);
  if(u.pathname.endsWith('/manifest.json'))return new Response(JSON.stringify({id:u.hostname==='aio.example'?'com.aiostreams.viren070.x':'org.other'}));
  if(u.hostname.includes('torbox'))return Response.json({success:true,data:[]});
  return new Response(JSON.stringify({streams:[row(12,'Show.S01E01.1080p.WEB-FLUX','aiostreams','usenet',5_000_000,true)]}));
 }) as typeof fetch;
 const c={...config(),torboxApiKey:'round-key',streamAddons:['https://aio.example/stremio/a/b/manifest.json','https://other.example/m/manifest.json']};
 const files=await findVideoFiles(c,hint,'series','tt1:7:1',{skipStreamLookup:true,skipImmediateRefresh:true,aioRetryMs:0,fetch:f});
 // The library row named without .mkv is the played file.
 expect(files).toEqual([expect.objectContaining({url:link(12),source:'aiostreams-usenet'})]);
 expect(seen.some(x=>x.startsWith('other.example/stream/'))).toBe(false);
});

it('never reads video through a public AIOStreams instance: its Usenet rows, its proxy or a picked Usenet link',async()=>{
 const opts={skipImmediateRefresh:true};
 const pub='https://aiostreams.elfhosted.com/stremio/a/b/manifest.json',pubLink=(n:number)=>link(n).replace('https://aio.example','https://aiostreams.elfhosted.com');
 const pubRow=(n:number)=>({...row(n),url:pubLink(n)});
 // The same rows on a self-hosted instance are read.
 expect(sources(await findVideoFiles(config(),hint,'series','tt1:9:1',{...opts,fetch:addon([row(2)])}))).toContain('aiostreams-usenet');
 expect(await findVideoFiles(config(pub),hint,'series','tt1:9:2',{...opts,fetch:addon([pubRow(2)])})).toEqual([]);
 expect(sources(await findVideoFiles(config(pub,pubLink(2)),hint,'series','tt1:9:3',{...opts,fetch:addon([pubRow(2)])}))).not.toContain('aiostreams-usenet');
 // A cached RD row on the public instance's own proxy is not opened either.
 const proxied={name:'RD',url:'https://aiostreams.elfhosted.com/api/v1/proxy/e.tok1abcdefgh/'+name,behaviorHints:{filename:name,videoSize:5_000_000},streamData:{type:'debrid',proxied:true,service:{id:'realdebrid',cached:true}}};
 expect(await findVideoFiles(config(pub),hint,'series','tt1:9:4',{...opts,fetch:addon([proxied])})).toEqual([]);
 expect(await findVideoFiles(config(pub),hint,'series','tt1:9:6',{...opts,fetch:addon([{...proxied,url:'https://aiostreams.elfhosted.com/api/v1/proxy/x/'+name}])})).toEqual([]);
 expect(sources(await findVideoFiles(config(),hint,'series','tt1:9:5',{...opts,fetch:addon([{...proxied,url:'https://aio.example/api/v1/proxy/e.tok1abcdefgh/'+name}])}))).toContain('aiostreams-debrid');
});

it('knows the public AIOStreams instances, and more from AIOSTREAMS_PUBLIC_HOSTS',()=>{
 for(const host of ['aiostreams.viren070.me','aiostreams.elfhosted.com','aiostreams.stremio.ru','aio.atbphosting.com','aiostreams-stable.forthewizards.uk'])
  expect(publicAioInstance(`https://${host}/stremio/x/manifest.json`)).toBe(true);
 expect(publicAioInstance('https://aio.home.example/stremio/x/manifest.json')).toBe(false);
 expect(publicAioInstance('not a link')).toBe(false);
 process.env.AIOSTREAMS_PUBLIC_HOSTS='https://aio.shared.example/, other.example';
 try{expect(publicAioInstance('https://aio.shared.example/x')).toBe(true);expect(publicAioInstance('https://other.example/x')).toBe(true);}
 finally{delete process.env.AIOSTREAMS_PUBLIC_HOSTS;}
 expect(publicAioInstance('https://aio.shared.example/x')).toBe(false);
});
