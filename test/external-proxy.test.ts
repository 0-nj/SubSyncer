import {afterEach,beforeEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {findVideoFiles,externalProxyLink} from '../src/video-sync/sources.js';
import {VideoReader,isExternalProxyStream} from '../src/video-sync/range.js';
import {faqPage} from '../src/faq.js';
import {loadConfig} from '../src/config.js';

// MediaFlow Proxy or StremThru set as the AIOStreams proxy: AIOStreams makes the debrid link for the proxy's address and marks
// the row streamData.proxied; the row's link is on the proxy (AIOStreams packages/core/src/proxy, streams/proxifier.ts).
const name='Film.2024.1080p.BluRay.x264-GRP.mkv',size=8_000_000_000;
const mediaflow='https://mfp.example/proxy/stream/Film.mkv?d=https%3A%2F%2Faio.example%2Fapi%2Fv1%2Fdebrid%2Fplayback%2Fx&api_password=secret';
const mediaflowEncrypted='https://mfp.example/_token_gAAAAABmYWJjZGVmZ2hpamtsbW5vcA/proxy/stream/Film.mkv';
const stremthru='https://st.example/v0/proxy/eyJhbGciOiJIUzI1NiJ9.abc/Film.mkv';
const row=(url:string,service='realdebrid',proxied=true)=>({name:'[RD+] AIOStreams',url,behaviorHints:{filename:name,videoSize:size},streamData:{type:'debrid',proxied,service:{id:service,cached:true},size}});
const addon=(streams:unknown[])=>(async(url:string|URL|Request)=>String(url).endsWith('/manifest.json')
 ?new Response(JSON.stringify({id:'com.aiostreams.viren070.x'})):new Response(JSON.stringify({streams}))) as typeof fetch;
const config={...loadConfig({PUBLIC_MODE:'true'}),streamAddons:['https://aio.example/stremio/a/b/manifest.json']};
const hint={filename:name,videoSize:size};
const opts={skipImmediateRefresh:true,aioRetryMs:0};
let state:string;
beforeEach(()=>{state=mkdtempSync(join(tmpdir(),'extproxy-'));process.env.ADMIN_STATE_DIR=state;});
afterEach(()=>{delete process.env.ADMIN_STATE_DIR;rmSync(state,{recursive:true,force:true});});

it('recognises MediaFlow (plain and encrypted) and StremThru stream links only',()=>{
 for(const url of [mediaflow,mediaflowEncrypted,stremthru,'https://host.example/mfp/proxy/stream/Film.mkv?d=x','https://host.example/st/v0/proxy/abcdefgh12'])
  expect(isExternalProxyStream(new URL(url))).toBe(true);
 for(const url of [
  'http://mfp.example/proxy/stream/Film.mkv?d=x', // not https
  'https://u:p@mfp.example/proxy/stream/Film.mkv?d=x', // credentials in the link
  'https://mfp.example/proxy/stream/Film.mkv', // plain MediaFlow link without a source
  'https://mfp.example/proxy/hls/manifest.m3u8?d=x', // not the stream endpoint
  'https://mfp.example/proxy/ip?api_password=x',
  'https://st.example/v0/proxy', // StremThru's link maker, not a link
  'https://st.example/v0/proxy/abcdefgh12?x=1',
  'https://aio.example/api/v1/proxy/e.tok1abcdefgh/Film.mkv', // AIOStreams' own proxy has its own path
  'https://torrentio.example/realdebrid/key/hash/null/0/Film.mkv', // a resolver that redirects to the debrid host
 ])expect(isExternalProxyStream(new URL(url))).toBe(false);
});

it('names the proxy only for rows AIOStreams marks as proxied',()=>{
 expect(externalProxyLink(row(mediaflow))).toBe('mediaflow');
 expect(externalProxyLink(row(mediaflowEncrypted))).toBe('mediaflow');
 expect(externalProxyLink(row(stremthru))).toBe('stremthru');
 expect(externalProxyLink(row(mediaflow,'realdebrid',false))).toBeUndefined();
 expect(externalProxyLink({...row(mediaflow),streamData:undefined})).toBeUndefined();
});

it('opens a cached debrid row served through MediaFlow or StremThru',async()=>{
 expect(await findVideoFiles(config,hint,'movie','te1',{...opts,fetch:addon([row(mediaflow)])}))
  .toEqual([expect.objectContaining({url:mediaflow,source:'aiostreams-debrid',proxy:'mediaflow',size})]);
 expect(await findVideoFiles(config,hint,'movie','te2',{...opts,fetch:addon([row(stremthru,'alldebrid')])}))
  .toEqual([expect.objectContaining({url:stremthru,source:'aiostreams-debrid',proxy:'stremthru'})]);
 // Not marked proxied, uncached, another file, or not from AIOStreams at all: never.
 expect(await findVideoFiles(config,hint,'movie','te3',{...opts,fetch:addon([row(mediaflow,'realdebrid',false)])})).toEqual([]);
 expect(await findVideoFiles(config,hint,'movie','te4',{...opts,fetch:addon([{...row(mediaflow),streamData:{type:'debrid',proxied:true,service:{id:'realdebrid',cached:false}}}])})).toEqual([]);
 expect(await findVideoFiles(config,hint,'movie','te5',{...opts,fetch:addon([{...row(mediaflow),behaviorHints:{filename:'Other.2024.mkv',videoSize:size}}])})).toEqual([]);
 const plain=(async(url:string|URL|Request)=>String(url).endsWith('/manifest.json')?new Response(JSON.stringify({id:'org.other.addon'})):new Response(JSON.stringify({streams:[row(mediaflow)]}))) as typeof fetch;
 expect(await findVideoFiles({...config,streamAddons:['https://other-addon.example/manifest.json']},hint,'movie','te6',{...opts,fetch:plain})).toEqual([]);
 // TorBox with the install's own key keeps its account path.
 expect(await findVideoFiles({...config,torboxApiKey:'k'},hint,'movie','te7',{...opts,fetch:addon([row(mediaflow,'torbox')])}).catch(()=>[])).not.toEqual([expect.objectContaining({url:mediaflow})]);
});

it('reads the proxy\'s stream path only; a redirect off it (to the debrid host) is refused',()=>{
 const allowed=(reader:VideoReader,url:string)=>(reader as unknown as {allowed(u:URL):boolean}).allowed(new URL(url));
 const reader=new VideoReader(mediaflow,['https://aio.example'],1024,1000,[],undefined,[],false,['https://mfp.example']);
 try{
  expect(allowed(reader,mediaflow)).toBe(true);
  expect(allowed(reader,mediaflowEncrypted)).toBe(true);
  for(const url of ['https://abc.download.real-debrid.com/d/X/film.mkv','https://rdeb.io/d/X','https://mfp.example/proxy/ip?api_password=x','https://mfp.example/admin','https://st.example/v0/proxy/abcdefgh12','https://other.example/proxy/stream/Film.mkv?d=x'])
   expect(allowed(reader,url)).toBe(false);
 }finally{reader.close();}
 // Without the proxy's origin (any other source) its links are not readable.
 const other=new VideoReader(mediaflow,['https://aio.example'],1024,1000,[],undefined,['https://aio.example']);
 try{expect(allowed(other,mediaflow)).toBe(false);}finally{other.close();}
});

it('tells users that MediaFlow Proxy and StremThru work as the AIOStreams proxy',()=>{
 expect(faqPage()).toContain('MediaFlow Proxy or StremThru');
});
