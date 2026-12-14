import {afterAll,afterEach,beforeAll,describe,expect,it} from 'vitest';
import {createServer,type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {findWebdavFile,parseListing,webdavConfig,nameScore,releaseNamed} from '../src/video-sync/webdav.js';
import {findVideoFiles} from '../src/video-sync/sources.js';
import {VideoReader} from '../src/video-sync/range.js';
import {hasVideoConnection} from '../src/video-sync/service.js';
import {loadConfig} from '../src/config.js';

// AIOStreams' share (packages/server routes/webdav.js, core shares/library.js, nightly 2026-12-07):
// /webdav/usenet/content/[category/]<release>/…/<file>, Basic auth with an AIOSTREAMS_AUTH user holding `webdav`.
const BASE='http://aio.local:3000/webdav';
const AUTH='Basic '+Buffer.from('subsyncer:secret').toString('base64');
const name='Dune.Part.One.2021.2160p.UHD.BluRay.REMUX.HDR.HEVC.Atmos-FraMeSToR.mkv';
const release=name.replace(/\.mkv$/,'');
const entry=(href:string,dir:boolean,size=0)=>`<D:response><D:href>${href}</D:href><D:propstat><D:prop><D:resourcetype>${dir?'<D:collection/>':''}</D:resourcetype>${size?`<D:getcontentlength>${size}</D:getcontentlength>`:''}</D:prop></D:propstat></D:response>`;
const ms=(...rows:string[])=>`<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">${rows.join('')}</D:multistatus>`;
const enc=(s:string)=>s.split('/').map(encodeURIComponent).join('/');
const tree:Record<string,string>={
 '/webdav/usenet/content/':ms(entry('/webdav/usenet/content/',true),entry('/webdav/usenet/content/movies/',true),entry('/webdav/usenet/content/Other.Film.2020.1080p-GRP/',true),entry('http://evil.example/webdav/usenet/content/x/',true)),
 '/webdav/usenet/content/movies/':ms(entry('/webdav/usenet/content/movies/',true),entry(enc(`/webdav/usenet/content/movies/${release}`)+'/',true)),
 [enc(`/webdav/usenet/content/movies/${release}`)+'/']:ms(entry(enc(`/webdav/usenet/content/movies/${release}`)+'/',true),entry(enc(`/webdav/usenet/content/movies/${release}/${name}`),false,70_000_000_000),entry(enc(`/webdav/usenet/content/movies/${release}/${release}.nfo`),false,2000)),
};
let auths:string[]=[];
const dav=(async(url:string|URL|Request,init?:RequestInit)=>{
 auths.push(String((init?.headers as Record<string,string>).Authorization));
 expect(init?.method).toBe('PROPFIND');expect((init?.headers as Record<string,string>).Depth).toBe('1');
 const body=tree[new URL(String(url)).pathname];
 return body?new Response(body,{status:207}):new Response('',{status:404});
}) as typeof fetch;
const config={origin:'http://aio.local:3000',basePath:'/webdav',auth:AUTH};
const env=(on:boolean)=>{if(on){process.env.AIOSTREAMS_WEBDAV_URL=BASE+'/';process.env.AIOSTREAMS_WEBDAV_USER='subsyncer';process.env.AIOSTREAMS_WEBDAV_PASS='secret';}else{delete process.env.AIOSTREAMS_WEBDAV_URL;delete process.env.AIOSTREAMS_WEBDAV_USER;delete process.env.AIOSTREAMS_WEBDAV_PASS;}};
afterEach(()=>env(false));

describe('AIOStreams WebDAV settings',()=>{
 it('is off unless the owner sets address, user and password',()=>{
  expect(webdavConfig()).toBeUndefined();
  env(true);expect(webdavConfig()).toEqual(config);
  process.env.AIOSTREAMS_WEBDAV_URL='http://u:p@aio.local/webdav';expect(webdavConfig()).toBeUndefined();
  process.env.AIOSTREAMS_WEBDAV_URL='ftp://aio.local/webdav';expect(webdavConfig()).toBeUndefined();
  process.env.AIOSTREAMS_WEBDAV_URL=BASE;delete process.env.AIOSTREAMS_WEBDAV_PASS;expect(webdavConfig()).toBeUndefined();
 });
 it('counts as a video connection only when set',()=>{
  const c=loadConfig({PUBLIC_MODE:'true'});
  expect(hasVideoConnection(c)).toBe(false);env(true);expect(hasVideoConnection(c)).toBe(true);
 });
});

describe('the library lookup',()=>{
 it('reads a PROPFIND answer: folders, sizes, decoded names; the folder itself and links outside the share are dropped',()=>{
  const rows=parseListing(tree['/webdav/usenet/content/']!,BASE+'/usenet/content/',config);
  expect(rows.map(r=>[r.name,r.dir])).toEqual([['movies',true],['Other.Film.2020.1080p-GRP',true]]);
  const files=parseListing(tree[enc(`/webdav/usenet/content/movies/${release}`)+'/']!,BASE+enc(`/usenet/content/movies/${release}`)+'/',config);
  expect(files[0]).toMatchObject({name,dir:false,size:70_000_000_000});
 });
 it('finds the played file through a category folder, with the login on every listing',async()=>{
  auths=[];
  const file=await findWebdavFile({filename:name,videoSize:75_000_000_000},{fetch:dav,config});
  expect(file).toMatchObject({name,size:70_000_000_000,source:'aiostreams-webdav'});
  expect(file!.url).toBe(BASE+enc(`/usenet/content/movies/${release}/${name}`));
  expect(auths.length).toBeGreaterThan(1);expect(new Set(auths)).toEqual(new Set([AUTH]));
 });
 it('refuses a file whose size does not fit the played one',async()=>{
  expect(await findWebdavFile({filename:name,videoSize:20_000_000_000},{fetch:dav,config})).toBeUndefined();
 });
 it('matches a played name without its extension to the file',async()=>{
  expect(await findWebdavFile({filename:release},{fetch:dav,config})).toMatchObject({name,size:70_000_000_000,source:'aiostreams-webdav'});
 });
 it('takes the only video of a release folder named exactly as the played NZB when the file is named otherwise',async()=>{
  const folder=enc(`/webdav/usenet/content/movies/${release}`)+'/';
  const renamed=(async(url:string|URL|Request,init?:RequestInit)=>{
   const path=new URL(String(url)).pathname;
   if(path===folder)return new Response(ms(entry(folder,true),entry(folder+'abc123.mkv',false,70_000_000_000)),{status:207});
   return dav(url,init);
  }) as typeof fetch;
  expect(await findWebdavFile({filename:release},{fetch:renamed,config})).toMatchObject({name:release,size:70_000_000_000,source:'aiostreams-webdav'});
  expect(await findWebdavFile({filename:'Dune.Part.One.2021.2160p.UHD.BluRay.REMUX-OTHER'},{fetch:renamed,config})).toBeUndefined();
 });
 it('takes an obfuscated file in a release folder AIOStreams marked as a second copy (-<8 hex>)',async()=>{
  // Live library 2026-12-14: Oppenheimer…REMUX-FraMeSToR-80024db6/6abIrz….mkv, played as …REMUX-FraMeSToR.mkv.
  const copy=enc(`/webdav/usenet/content/${release}-80024db6`)+'/';
  const copies=(async(url:string|URL|Request,init?:RequestInit)=>{
   const path=new URL(String(url)).pathname;
   if(path==='/webdav/usenet/content/')return new Response(ms(entry(path,true),entry(copy,true)),{status:207});
   if(path===copy)return new Response(ms(entry(copy,true),entry(copy+'6abIrzNOw5rxaREwW7c8mR1Rlk3DlTHK.mkv',false,70_000_000_000)),{status:207});
   return dav(url,init);
  }) as typeof fetch;
  expect(await findWebdavFile({filename:name,videoSize:70_000_000_000},{fetch:copies,config})).toMatchObject({name,size:70_000_000_000,source:'aiostreams-webdav'});
  expect(releaseNamed(`${release}-80024db6`,name)).toBe(true);
  expect(releaseNamed(`${release}-8002`,name)).toBe(false);
  expect(releaseNamed(`${release}-zzzzzzzz`,name)).toBe(false);
 });
 it('picks the copy that played when AIOStreams holds two of one release: its log, else the newest',async()=>{
  // Live library 2026-12-14: From.S04E07…-playWEB-28aa0bac and -3f2e56d5, both grabbed 2026-12-02; the log's
  // "release 28aa0bac70a8… imported" names the copy a play used. A first copy has no suffix: its by-id folder shares its time.
  const at=(iso:string)=>`<D:getlastmodified>${new Date(iso).toUTCString()}</D:getlastmodified>`;
  const dated=(href:string,dir:boolean,iso:string,size=0)=>entry(href,dir,size).replace('</D:resourcetype>','</D:resourcetype>'+at(iso));
  const plain=enc(`/webdav/usenet/content/${release}`)+'/',older=enc(`/webdav/usenet/content/${release}-3f2e56d5`)+'/',newer=enc(`/webdav/usenet/content/${release}-28aa0bac`)+'/';
  const when:Record<string,string>={[plain]:'2026-11-20T10:00:00Z',[older]:'2026-12-02T18:19:59Z',[newer]:'2026-12-02T18:20:09Z'};
  const lib=(async(url:string|URL|Request)=>{
   const path=new URL(String(url)).pathname;
   if(path==='/webdav/usenet/content/')return new Response(ms(entry(path,true),...Object.entries(when).map(([h,t])=>dated(h,true,t))),{status:207});
   if(path==='/webdav/usenet/by-id/')return new Response(ms(entry(path,true),dated('/webdav/usenet/by-id/aaaa1111'+'0'.repeat(32)+'/',true,when[plain]!),dated('/webdav/usenet/by-id/3f2e56d5'+'0'.repeat(32)+'/',true,when[older]!)),{status:207});
   if(path in when)return new Response(ms(entry(path,true),entry(path+'x'+path.length+'.mkv',false,70_000_000_000)),{status:207});
   return new Response('',{status:404});
  }) as typeof fetch;
  const played=async(ids:string[])=>(await findWebdavFile({filename:name,videoSize:70_000_000_000},{fetch:lib,config,imports:async()=>ids}))!.url;
  expect(await played([])).toContain(newer);
  expect(await played(['3f2e56d5'+'9'.repeat(32),'28aa0bac'+'9'.repeat(32)])).toContain(older);
  expect(await played(['aaaa1111'+'0'.repeat(32)])).toContain(plain);
  expect(await played(['ffffffff'+'0'.repeat(32)])).toContain(newer);
  // the log is not asked when there is only one copy
  let asked=0;await findWebdavFile({filename:name,videoSize:70_000_000_000},{fetch:dav,config,imports:async()=>{asked++;return [];}});
  expect(asked).toBe(0);
 });
 it('finds a file in the torrents library (AIOStreams\' own torrent engine) the same way',async()=>{
  const tname='Arrival.2016.1080p.BluRay.x264-SPARKS.mkv',tfolder=enc('/webdav/torrents/content/'+tname.replace(/\.mkv$/,''))+'/';
  const seen:string[]=[];
  const torrents=(async(url:string|URL|Request,init?:RequestInit)=>{
   const path=new URL(String(url)).pathname;seen.push(path);
   if(path==='/webdav/torrents/content/')return new Response(ms(entry(path,true),entry(tfolder,true)),{status:207});
   if(path===tfolder)return new Response(ms(entry(tfolder,true),entry(tfolder+enc(tname),false,9_000_000_000)),{status:207});
   return dav(url,init);
  }) as typeof fetch;
  const file=await findWebdavFile({filename:tname,videoSize:9_000_000_000},{fetch:torrents,config});
  expect(file).toMatchObject({name:tname,size:9_000_000_000,source:'aiostreams-webdav'});
  expect(file!.url).toBe(BASE+tfolder.replace('/webdav','')+enc(tname));
  expect(seen).toContain('/webdav/usenet/content/');
 });
 it('still finds a Usenet file when the torrents library is refused',async()=>{
  const half=(async(url:string|URL|Request,init?:RequestInit)=>new URL(String(url)).pathname.startsWith('/webdav/torrents/')?new Response('',{status:500}):dav(url,init)) as typeof fetch;
  expect(await findWebdavFile({filename:name,videoSize:75_000_000_000},{fetch:half,config})).toMatchObject({name,source:'aiostreams-webdav'});
 });
 it('finds nothing for another title',async()=>{
  expect(await findWebdavFile({filename:'Blade.Runner.2049.2017.2160p.REMUX.mkv'},{fetch:dav,config})).toBeUndefined();
  expect(nameScore('movies',name)).toBe(0);
 });
 it('says why a login is refused',async()=>{
  const refused=(async()=>new Response('Unauthorized',{status:401})) as typeof fetch;
  await expect(findWebdavFile({filename:name},{fetch:refused,config})).rejects.toMatchObject({code:'http_error',status:401,detail:'WebDAV login refused'});
 });
 it('is asked by video discovery only when the owner set it',async()=>{
  const c=loadConfig({PUBLIC_MODE:'true'});
  expect(await findVideoFiles(c,{filename:name,videoSize:75_000_000_000},'movie','tt1160419',{webdavFetch:dav})).toEqual([]);
  env(true);
  const events:unknown[]=[];
  const files=await findVideoFiles(c,{filename:name,videoSize:75_000_000_000},'movie','tt1160419',{webdavFetch:dav,onDiagnostic:e=>events.push(e)});
  expect(files).toEqual([expect.objectContaining({source:'aiostreams-webdav',name})]);
  expect(events).toContainEqual(expect.objectContaining({source:'aiostreams-webdav',operation:'library_lookup',candidates:1}));
 });
});

describe('reading a WebDAV file',()=>{
 let server:Server,port=0;const seen:Array<{path:string;auth?:string}>=[];
 const body=Buffer.alloc(200_000,7);
 beforeAll(async()=>{
  server=createServer((req,res)=>{
   seen.push({path:req.url!,auth:req.headers.authorization});
   if(req.url==='/webdav/usenet/content/moved.mkv'){res.writeHead(302,{location:`http://127.0.0.1:${port}/outside/file.mkv`}).end();return;}
   if(req.headers.authorization!==AUTH){res.writeHead(401).end();return;}
   const m=/bytes=(\d+)-(\d+)/.exec(String(req.headers.range));const from=Number(m![1]),to=Number(m![2]);
   res.writeHead(206,{'content-range':`bytes ${from}-${to}/${body.length}`,'content-length':String(to-from+1)}).end(body.subarray(from,to+1));
  });
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));port=(server.address() as AddressInfo).port;
 });
 afterAll(()=>server.close());
 const fileUrl=()=>`http://127.0.0.1:${port}/webdav/usenet/content/movies/x/${name}`;
 const share=()=>{process.env.AIOSTREAMS_WEBDAV_URL=`http://127.0.0.1:${port}/webdav`;process.env.AIOSTREAMS_WEBDAV_USER='subsyncer';process.env.AIOSTREAMS_WEBDAV_PASS='secret';};
 it('reads a private address with the login when the reader is for a WebDAV file',async()=>{
  share();seen.length=0;
  const reader=new VideoReader(fileUrl(),[],1024*1024,5000).allowWebdav();
  const got=await reader.read(0,99);reader.close();
  expect(got.bytes.length).toBe(100);expect(got.size).toBe(200_000);
  expect(seen[0]).toEqual({path:`/webdav/usenet/content/movies/x/${name}`,auth:AUTH});
 });
 it('refuses the same link on any other reader, and sends no login',async()=>{
  share();seen.length=0;
  const reader=new VideoReader(fileUrl(),[`http://127.0.0.1:${port}`],1024*1024,5000);
  await expect(reader.read(0,99)).rejects.toMatchObject({code:'not_torbox'});reader.close();
  expect(seen).toEqual([]);
 });
 it('never sends the login outside the share path, nor follows a redirect off it',async()=>{
  share();seen.length=0;
  const outside=new VideoReader(`http://127.0.0.1:${port}/other/file.mkv`,[],1024*1024,5000).allowWebdav();
  await expect(outside.read(0,99)).rejects.toBeTruthy();outside.close();
  expect(seen).toEqual([]);
  const moved=new VideoReader(`http://127.0.0.1:${port}/webdav/usenet/content/moved.mkv`,[],1024*1024,5000).allowWebdav();
  await expect(moved.read(0,99)).rejects.toBeTruthy();moved.close();
  expect(seen).toEqual([{path:'/webdav/usenet/content/moved.mkv',auth:AUTH}]);
 });
 it('does nothing when the owner has not set the share',async()=>{
  seen.length=0;
  const reader=new VideoReader(fileUrl(),[],1024*1024,5000).allowWebdav();
  await expect(reader.read(0,99)).rejects.toBeTruthy();reader.close();
  expect(seen).toEqual([]);
 });
});
