import {afterEach,describe,expect,it,vi} from 'vitest';
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Readable} from 'node:stream';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {StreamBridge,type Requester} from '../src/stream-bridge.js';
import {loadConfig} from '../src/config.js';
import {buildManifest} from '../src/manifest.js';
import {UserConfigStore,validateUserConfig,applyUserConfig} from '../src/user-config.js';
import {createApp} from '../src/server.js';
import {mockNetwork} from './mock-network.js';
import {VideoTimingService} from '../src/video-sync/service.js';
import {ProviderHub} from '../src/providers.js';
const owner='a'.repeat(32),other='b'.repeat(32),address='8.8.8.8',client:Requester={address,userAgent:'Nuvio/1.0'};
const at=(ip:string,userAgent:string):Requester=>({address:ip,userAgent});
const config=()=>({...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),streamWrapper:true,streamAddons:['https://comet.example/private-key/manifest.json']});
const rows=[
 {name:'Comet',description:'A release',url:'https://comet.example/play/secret-one',behaviorHints:{filename:'Show.S01E01.mkv',videoSize:1000000,videoHash:'1234567890abcdef',bingeGroup:'comet-1080p',notWebReady:true}},
 {name:'AIOStreams',url:'https://video.example/resolve/Show.S01E01.Other.mkv'},
 {name:'Torrent',infoHash:'1'.repeat(40),fileIdx:3},
 {name:'Unsafe',url:'http://127.0.0.1/private'},
 {name:'Header auth',url:'https://video.example/headers',behaviorHints:{proxyHeaders:{request:{Authorization:'private-header'}}}},
 {name:'Opaque',url:'https://video.example/opaque-resolver'},
];
const token=(row:any)=>new URL(row.url).pathname.split('/')[2]!;
const dirs:string[]=[];afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
function directory(){const d=mkdtempSync(join(tmpdir(),'stream-bridge-'));dirs.push(d);return d;}
function fixture(){let now=Date.now();const fetcher=vi.fn<typeof fetch>(async()=>Response.json({streams:rows}));const bridge=new StreamBridge({fetch:fetcher,now:()=>now});return{bridge,fetcher,advance:(ms:number)=>{now+=ms;}};}
async function streams(bridge:StreamBridge,c=config(),who=owner,device=client){return bridge.streams(who,c,device,'series','tt123:1:1');}

describe('optional stream forwarding and playback evidence',()=>{
 it('passes the viewer IP to the addon on the stream list request, and never a private address',async()=>{
  const f=fixture();await streams(f.bridge);
  const sent=new Headers(f.fetcher.mock.calls.find(([u])=>String(u).includes('/stream/'))![1]!.headers);
  expect(sent.get('x-forwarded-for')).toBe(address);expect(sent.get('x-aiostreams-user-ip')).toBe(address);
  const g=fixture();await streams(g.bridge,config(),owner,{address:'10.0.0.5',userAgent:'Nuvio/1.0'});
  const local=new Headers(g.fetcher.mock.calls.find(([u])=>String(u).includes('/stream/'))![1]!.headers);
  expect(local.get('x-forwarded-for')).toBeNull();expect(local.get('x-aiostreams-user-ip')).toBeNull();
 });
 it('wraps HTTP streams without resolving media, preserves metadata and unsupported playback, and excludes unsafe URLs',async()=>{
  const f=fixture(),data=await streams(f.bridge);
  expect(f.fetcher).toHaveBeenCalledTimes(1);expect(String(f.fetcher.mock.calls[0]![0])).toBe('https://comet.example/private-key/stream/series/tt123%3A1%3A1.json');
  expect(data.streams).toHaveLength(5);expect(data.streams[0].name).toBe('SubSyncer · Comet');
  expect(data.streams[0].behaviorHints).toEqual(rows[0]!.behaviorHints);
  expect(data.streams[0].url).toMatch(/^https:\/\/subs.example\/play\/[\w-]{32}\//);
  expect(JSON.stringify(data)).not.toContain('secret-one');expect(JSON.stringify(data)).not.toContain('private-key');
  expect(data.streams[2]).toMatchObject({infoHash:'1'.repeat(40),fileIdx:3});
  expect(data.streams[3].url).toBe('https://video.example/headers');
  // /play must not become an open redirect: a URL that does not look like a video file is passed through unwrapped.
  expect(data.streams[4].url).toBe('https://video.example/opaque-resolver');
  expect(f.bridge.selection(owner,config(),client,'series','tt123:1:1')).toBeNull();
  await streams(f.bridge);expect(f.fetcher).toHaveBeenCalledTimes(1);
 });
 it('records GET only, attributes playback to whoever opened the ticket, and returns the original URL for a redirect',async()=>{
  const f=fixture(),data=await streams(f.bridge),id=token(data.streams[0]),device=at('9.9.9.9','ExoPlayer/2.19');
  // A stranger who only has the link cannot follow it to an addon's own host (2026-11-27 audit: open redirect).
  expect(f.bridge.open(id,()=>config(),device,'GET')).toBeNull();
  // The install's own device (it asked the install for subtitles from this network) can.
  f.bridge.noteClient(owner,at('9.9.9.9','Stremio/5'));
  expect(f.bridge.open(id,()=>config(),device,'HEAD')).toEqual({url:rows[0]!.url});
  expect(f.bridge.selection(owner,config(),device,'series','tt123:1:1')).toBeNull();
  // A different address than the stream-list requester still opens and records the ticket.
  expect(f.bridge.open(id,()=>config(),device,'GET')).toEqual({url:rows[0]!.url});
  expect(f.bridge.selection(owner,config(),device,'series','tt123:1:1')).toMatchObject({match:'client',extras:{filename:'Show.S01E01.mkv',videoHash:'1234567890abcdef'},video:{url:rows[0]!.url}});
  expect(f.bridge.selection(owner,config(),at('9.9.9.9','Stremio/5'),'series','tt123:1:1')?.match).toBe('address');
  expect(f.bridge.selection(other,config(),device,'series','tt123:1:1')).toBeNull();
  expect(f.bridge.selection(owner,config(),device,'series','tt123:1:2')).toBeNull();
  expect(f.bridge.selection(owner,{...config(),streamAddons:['https://new.example/manifest.json']},device,'series','tt123:1:1')).toBeNull();
 });
 it('recovers server-side discovery followed by device playback and a device subtitle request with a different user agent',async()=>{
  const f=fixture(),server=at('203.0.113.10','AIOStreams/2.0'),player=at('198.51.100.7','ExoPlayerLib/2.19'),addonClient=at('198.51.100.7','Stremio/5.0');
  const data=await streams(f.bridge,config(),owner,server),id=token(data.streams[0]);
  expect(f.bridge.selection(owner,config(),addonClient,'series','tt123:1:1')).toBeNull();
  f.bridge.noteClient(owner,addonClient);// the device's own subtitle/manifest requests to this install
  f.bridge.open(id,()=>config(),player,'GET');
  expect(f.bridge.selection(owner,config(),addonClient,'series','tt123:1:1')).toMatchObject({match:'address',video:{url:rows[0]!.url},extras:{videoHash:'1234567890abcdef'}});
  // Dual-stack or another edge: an unrelated address recovers only a recent, unambiguous playback.
  const elsewhere=at('2001:db8::7','Stremio/5.0');
  expect(f.bridge.selection(owner,config(),elsewhere,'series','tt123:1:1')?.match).toBe('installation');
  f.advance(45001);expect(f.bridge.selection(owner,config(),elsewhere,'series','tt123:1:1')).toBeNull();
  expect(f.bridge.selection(owner,config(),addonClient,'series','tt123:1:1')?.match).toBe('address');
  f.advance(75000);expect(f.bridge.selection(owner,config(),addonClient,'series','tt123:1:1')).toBeNull();
 });
 it('isolates devices, ignores a server probe for the device that played, and declines installation-wide guesses when releases conflict',async()=>{
  const f=fixture(),server=at('203.0.113.10','AIOStreams/2.0'),data=await streams(f.bridge,config(),owner,server);
  const one=at('198.51.100.7','ExoPlayer'),two=at('192.0.2.44','VLC/3'),stranger=at('192.0.2.200','Stremio/5.0');
  f.bridge.noteClient(owner,at('198.51.100.7','Stremio/5.0'));f.bridge.noteClient(owner,at('192.0.2.44','Stremio/5.0'));
  f.bridge.open(token(data.streams[1]),()=>config(),server,'GET');// AIOStreams probing or a prefetch
  f.bridge.open(token(data.streams[0]),()=>config(),one,'GET');
  expect(f.bridge.selection(owner,config(),at('198.51.100.7','Stremio/5.0'),'series','tt123:1:1')?.video.url).toBe(rows[0]!.url);
  expect(f.bridge.selection(owner,config(),stranger,'series','tt123:1:1')).toBeNull();
  f.bridge.open(token(data.streams[1]),()=>config(),two,'GET');
  expect(f.bridge.selection(owner,config(),at('192.0.2.44','Stremio/5.0'),'series','tt123:1:1')?.video.url).toBe(rows[1]!.url);
  expect(f.bridge.selection(owner,config(),at('198.51.100.7','Stremio/5.0'),'series','tt123:1:1')?.video.url).toBe(rows[0]!.url);
  expect(f.bridge.selection(owner,config(),stranger,'series','tt123:1:1')).toBeNull();
  expect(f.bridge.selection(other,config(),one,'series','tt123:1:1')).toBeNull();
 });
 it('breaks a tie between releases opened by one device only with the hash or file the player names',async()=>{
  const f=fixture(),data=await streams(f.bridge),device=at('198.51.100.7','ExoPlayer'),app=at('198.51.100.7','Stremio/5.0');
  f.bridge.noteClient(owner,app);
  f.bridge.open(token(data.streams[0]),()=>config(),device,'GET');f.bridge.open(token(data.streams[1]),()=>config(),device,'GET');
  expect(f.bridge.selection(owner,config(),device,'series','tt123:1:1')).toBeNull();
  expect(f.bridge.selection(owner,config(),device,'series','tt123:1:1',{})).toBeNull();
  expect(f.bridge.selection(owner,config(),device,'series','tt123:1:1',{videoHash:'1234567890ABCDEF'})?.video.url).toBe(rows[0]!.url);
  expect(f.bridge.selection(owner,config(),app,'series','tt123:1:1',{filename:'Show.S01E01.mkv',videoSize:1000000})?.video.url).toBe(rows[0]!.url);
  expect(f.bridge.selection(owner,config(),device,'series','tt123:1:1',{videoHash:'ffffffffffffffff'})).toBeNull();
  expect(f.bridge.selection(owner,config(),device,'series','tt123:1:1',{filename:'Show.S01E01.mkv',videoSize:5})).toBeNull();
 });
 it('never falls through from a conflicting own selection to a broader match',async()=>{
  const f=fixture(),data=await streams(f.bridge),device=at('198.51.100.7','ExoPlayer');
  f.bridge.noteClient(owner,device);f.bridge.noteClient(owner,at('192.0.2.44','VLC/3'));
  f.bridge.open(token(data.streams[0]),()=>config(),device,'GET');f.bridge.open(token(data.streams[1]),()=>config(),device,'GET');
  f.bridge.open(token(data.streams[0]),()=>config(),at('192.0.2.44','VLC/3'),'GET');
  expect(f.bridge.selection(owner,config(),device,'series','tt123:1:1')).toBeNull();
  expect(f.bridge.selection(owner,config(),at('198.51.100.7','Stremio/5.0'),'series','tt123:1:1')).toBeNull();
 });
 it('declines ambiguous selections rather than guessing from the latest request',async()=>{
  const f=fixture(),data=await streams(f.bridge);
  f.bridge.open(token(data.streams[0]),()=>config(),client,'GET');
  f.bridge.open(token(data.streams[1]),()=>config(),client,'GET');
  expect(f.bridge.selection(owner,config(),client,'series','tt123:1:1')).toBeNull();
  f.advance(120001);expect(f.bridge.selection(owner,config(),client,'series','tt123:1:1')).toBeNull();
  f.bridge.open(token(data.streams[1]),()=>config(),client,'GET');
  expect(f.bridge.selection(owner,config(),client,'series','tt123:1:1')?.video.url).toBe(rows[1]!.url);
 });
 it('bounds the race where subtitles arrive before the player opens its video link, waiting longer only after a wrapped list',async()=>{
  vi.useFakeTimers();try{
   const f=fixture(),player=at('198.51.100.7','ExoPlayer'),addonClient=at('198.51.100.7','Stremio/5.0');
   f.bridge.noteClient(owner,addonClient);
   expect(f.bridge.waitMs(owner,'series','tt123:1:1')).toBe(350);
   const data=await streams(f.bridge,config(),owner,at('203.0.113.10','AIOStreams/2.0'));
   expect(f.bridge.waitMs(owner,'series','tt123:1:1')).toBe(1500);expect(f.bridge.waitMs(owner,'series','tt123:1:2')).toBe(350);
   const pending=f.bridge.waitForSelection(owner,config(),addonClient,'series','tt123:1:1');
   await vi.advanceTimersByTimeAsync(900);f.bridge.open(token(data.streams[0]),()=>config(),player,'GET');
   expect((await pending)?.extras.filename).toBe('Show.S01E01.mkv');
   const unrelated=f.bridge.waitForSelection(owner,config(),addonClient,'series','tt123:1:2',5);
   await vi.advanceTimersByTimeAsync(10);expect(await unrelated).toBeNull();
  }finally{vi.useRealTimers();}
 });
 it('revokes tickets when disabled, manifests change, setup is removed, or the ticket expires',async()=>{
  const f=fixture(),data=await streams(f.bridge),id=token(data.streams[0]);
  expect(f.bridge.open(id,()=>({...config(),streamWrapper:false}),client,'GET')).toBeNull();
  expect(f.bridge.open(id,()=>({...config(),streamAddons:['https://new.example/manifest.json']}),client,'GET')).toBeNull();
  expect(f.bridge.open(id,()=>null,client,'GET')).toBeNull();
  f.advance(86400001);expect(f.bridge.open(id,()=>config(),client,'GET')).toBeNull();
 });
 it('encrypts signed media links on disk and retains private tickets/context across restart',async()=>{
  const dir=directory(),fetcher=vi.fn<typeof fetch>(async()=>Response.json({streams:rows.slice(0,1)}));
  const first=new StreamBridge({dir,fetch:fetcher}),data=await streams(first),id=token(data.streams[0]);
  first.open(id,()=>config(),client,'GET');
  const files=readdirSync(dir,{recursive:true,withFileTypes:true}).filter(entry=>entry.isFile());
  expect(files.length).toBeGreaterThan(0);
  for(const file of files)expect(readFileSync(join(file.parentPath,file.name)).includes(Buffer.from('secret-one'))).toBe(false);
  const restored=new StreamBridge({dir});
  expect(restored.open(id,()=>config(),client,'HEAD')).toEqual({url:rows[0]!.url});
  expect(restored.selection(owner,config(),client,'series','tt123:1:1')?.video.url).toBe(rows[0]!.url);
 });
 it('fails individual addons independently and never exposes configured URLs in errors',async()=>{
  const fetcher=vi.fn<typeof fetch>(async url=>{if(String(url).includes('broken'))throw Error('private credential URL');return Response.json({streams:rows.slice(0,1)});});
  const bridge=new StreamBridge({fetch:fetcher});
  const result=await streams(bridge,{...config(),streamAddons:['https://broken.example/secret/manifest.json',...config().streamAddons!]});
  expect(result.streams).toHaveLength(1);expect(result.warnings).toEqual(['Streaming addon 1 unavailable']);
  expect(JSON.stringify(result)).not.toContain('secret/manifest');
  expect(await streams(bridge,{...config(),streamWrapper:false})).toEqual({streams:[]});
 });
 it('advertises stream resources only for enabled main installs',()=>{
  expect(buildManifest({name:'SubSyncer'}).resources).toEqual(['subtitles']);
  expect(buildManifest({name:'SubSyncer',streamWrapper:true}).resources).toContainEqual(expect.objectContaining({name:'stream'}));
  expect(buildManifest({name:'SubSyncer',streamWrapper:true,rank:1}).resources).toEqual(['subtitles']);
  expect(buildManifest({name:'SubSyncer',streamWrapper:true}).resources).not.toContainEqual(expect.objectContaining({name:'meta'}));
 });
 it('validates opt-in and keeps server-only selected URLs out of user configuration',()=>{
  expect(()=>validateUserConfig({streamWrapper:true})).toThrow('streaming addon manifest');
  expect(()=>validateUserConfig({streamWrapper:'true'})).toThrow('Invalid stream wrapper');
  const saved=validateUserConfig({streamWrapper:true,streamAddons:config().streamAddons,playbackVideo:{url:'https://malicious.example'}});
  expect(applyUserConfig(config(),saved).streamWrapper).toBe(true);expect(saved).not.toHaveProperty('playbackVideo');
  expect(applyUserConfig(config(),validateUserConfig({})).streamWrapper).toBe(false);
 });
});

async function call(app:ReturnType<typeof createApp>,path:string,method='GET',who:Requester=client){
 const req=Readable.from([]) as unknown as IncomingMessage;req.method=method;req.url=path;req.headers={host:'subs.example','user-agent':who.userAgent};
 Object.defineProperty(req,'socket',{value:{remoteAddress:who.address}});
 let status=0,body='';const headers:Record<string,string>={};
 const res={setHeader:(k:string,v:string)=>headers[k.toLowerCase()]=String(v),writeHead:(s:number,h?:Record<string,string>)=>{status=s;for(const[k,v]of Object.entries(h??{}))headers[k.toLowerCase()]=String(v);},end:(s?:string)=>{body=s??'';}} as unknown as ServerResponse;
 await app(req,res);return {status,headers,body};
}
it('serves personal stream routes and redirects without fetching video bytes or recording HEAD as playback',async()=>{
 mockNetwork(vi.fn(async()=>Response.json({subtitles:[]})));
 const store=new UserConfigStore(directory()),saved=validateUserConfig({streamWrapper:true,streamAddons:config().streamAddons});
 const who=store.save(saved),fetcher=vi.fn<typeof fetch>(async()=>Response.json({streams:rows.slice(0,1)})),bridge=new StreamBridge({fetch:fetcher});
 const app=createApp(config(),{users:store,streamBridge:bridge});
 const manifest=await call(app,'/u/'+who+'/manifest.json');
 expect(JSON.parse(manifest.body).resources).toContainEqual(expect.objectContaining({name:'stream'}));
 const result=await call(app,'/u/'+who+'/stream/series/tt123:1:1.json');expect(result.status).toBe(200);
 const stream=JSON.parse(result.body).streams[0],path=new URL(stream.url).pathname;
 const head=await call(app,path,'HEAD');expect(head.status).toBe(307);expect(bridge.selection(who,applyUserConfig(config(),saved),client,'series','tt123:1:1')).toBeNull();
 const opened=await call(app,path);expect(opened.status).toBe(307);expect(opened.headers.location).toBe(rows[0]!.url);expect(opened.headers['cache-control']).toContain('no-store');
 expect(bridge.selection(who,applyUserConfig(config(),saved),client,'series','tt123:1:1')?.extras.videoHash).toBe('1234567890abcdef');
 expect(fetcher).toHaveBeenCalledTimes(1);
 store.delete(who);expect((await call(app,path)).status).toBe(410);
});


it('recovers missing subtitle request details from playback, and declines them after conflicting selections',async()=>{
 const network=vi.fn(async()=>Response.json({subtitles:[]}));mockNetwork(network);
 const store=new UserConfigStore(directory()),saved=validateUserConfig({streamWrapper:true,streamAddons:config().streamAddons});
 const who=store.save(saved),bridge=new StreamBridge({fetch:vi.fn<typeof fetch>(async()=>Response.json({streams:rows.slice(0,2)}))});
 const providers=new ProviderHub(),search=vi.spyOn(providers,'search').mockResolvedValue({subtitles:[],errors:[]});
 const prepare=vi.spyOn(VideoTimingService.prototype,'prepare').mockResolvedValue({extras:{},reference:null,status:'unavailable'});
 const app=createApp(config(),{users:store,streamBridge:bridge,providers});
 const result=await call(app,'/u/'+who+'/stream/series/tt123:1:1.json');const streams=JSON.parse(result.body).streams;
 await call(app,new URL(streams[0].url).pathname);
 const subtitles=await call(app,'/u/'+who+'/subtitles/series/tt123:1:1.json');expect(subtitles.status).toBe(200);
 expect(prepare).toHaveBeenCalledWith(expect.objectContaining({playbackVideo:expect.objectContaining({url:rows[0]!.url})}),expect.objectContaining({videoHash:'1234567890abcdef',filename:'Show.S01E01.mkv'}),'series','tt123:1:1');
 expect(search.mock.calls.some(call=>call[3]?.videoHash==='1234567890abcdef')).toBe(true);
 prepare.mockClear();search.mockClear();
 await call(app,new URL(streams[1].url).pathname);
 await call(app,'/u/'+who+'/subtitles/series/tt123:1:1.json');
 expect(prepare).not.toHaveBeenCalled();
 expect(search.mock.calls.every(call=>!call[0].playbackVideo&&!call[3]?.videoHash)).toBe(true);
});

it('recovers playback when AIOStreams lists streams server-side and the device plays and requests subtitles itself',async()=>{
 mockNetwork(vi.fn(async()=>Response.json({subtitles:[]})));
 const store=new UserConfigStore(directory()),saved=validateUserConfig({streamWrapper:true,streamAddons:config().streamAddons});
 const who=store.save(saved),bridge=new StreamBridge({fetch:vi.fn<typeof fetch>(async()=>Response.json({streams:rows.slice(0,2)}))});
 const providers=new ProviderHub(),search=vi.spyOn(providers,'search').mockResolvedValue({subtitles:[],errors:[]});
 const prepare=vi.spyOn(VideoTimingService.prototype,'prepare').mockResolvedValue({extras:{},reference:null,status:'unavailable'});
 const app=createApp(config(),{users:store,streamBridge:bridge,providers});
 const server=at('203.0.113.10','AIOStreams/2.0'),player=at('198.51.100.7','ExoPlayerLib/2.19'),addonClient=at('198.51.100.7','Stremio/5.0');
 const listed=JSON.parse((await call(app,'/u/'+who+'/stream/series/tt123:1:1.json','GET',server)).body).streams;
 // Subtitles arrive first; the player opens its link shortly after from a different process.
 const subtitles=call(app,'/u/'+who+'/subtitles/series/tt123:1:1.json','GET',addonClient);
 await new Promise(r=>setTimeout(r,200));
 const opened=await call(app,new URL(listed[0].url).pathname,'GET',player);expect(opened.status).toBe(307);expect(opened.headers.location).toBe(rows[0]!.url);
 expect((await subtitles).status).toBe(200);
 expect(prepare).toHaveBeenCalledWith(expect.objectContaining({playbackVideo:expect.objectContaining({url:rows[0]!.url})}),expect.objectContaining({videoHash:'1234567890abcdef',filename:'Show.S01E01.mkv'}),'series','tt123:1:1');
 expect(search.mock.calls.some(call=>call[3]?.videoHash==='1234567890abcdef')).toBe(true);
 // Another device in the same installation opening a different release makes installation-wide recovery ambiguous.
 prepare.mockClear();search.mockClear();
 await call(app,new URL(listed[1].url).pathname,'GET',at('192.0.2.44','VLC/3'));
 await call(app,'/u/'+who+'/subtitles/series/tt123:1:1.json','GET',at('192.0.2.200','Stremio/5.0'));
 expect(prepare).not.toHaveBeenCalled();
 expect(search.mock.calls.every(call=>!call[0].playbackVideo&&!call[3]?.videoHash)).toBe(true);
});

describe('wrapper logging',()=>{
 it('logs what each list could wrap and whether the listing device opens the stream, without links, tokens or addresses',async()=>{
  const lines:string[]=[];vi.spyOn(console,'log').mockImplementation((line:unknown)=>{lines.push(String(line));});
  const f=fixture(),data=await streams(f.bridge);
  const list=JSON.parse(lines.find(l=>l.includes('"stream_bridge_list"'))!);
  expect(list).toMatchObject({mediaId:'tt123:1:1',wrapped:2,torrent:1,headers:1,addonsFailed:0});
  const id=token(data.streams.find((s:any)=>s.url?.startsWith('https://subs.example/play/')));
  f.bridge.open(id,()=>config(),client,'GET');
  f.bridge.noteClient(owner,at('9.9.9.9','Nuvio/1.0 (webOS)'));
  f.bridge.open(id,()=>config(),at('9.9.9.9','Nuvio/1.0 (webOS)'),'GET');
  const opens=lines.filter(l=>l.includes('"stream_bridge_open"')).map(l=>JSON.parse(l));
  expect(opens.map(o=>[o.sameDevice,o.sameNetwork])).toEqual([[true,true],[false,false]]);
  expect(opens[0].install).toMatch(/^[0-9a-f-]{36}$/);
  const all=lines.join('\n');for(const secret of [owner,id,address,'9.9.9.9','comet.example','secret-one'])expect(all).not.toContain(secret);
 });
});

describe('formatted stream rows (STREAM_SUBTITLE_MATCH)',()=>{
 it('asks AIOStreams for its stream data, writes the English layout with the Arabic answer, and drops streamData',async()=>{
  const fileName='Show.S01E01.1080p.WEB-DL.DDP5.1.H.264-GRP.mkv';
  const fetcher=vi.fn<typeof fetch>(async()=>Response.json({streams:[
   {name:'AIO',description:'old',url:'https://video.example/a/'+fileName,behaviorHints:{filename:fileName,videoSize:2_000_000_000},streamData:{type:'debrid',service:{id:'realdebrid',cached:true},filename:fileName,parsedFile:{resolution:'1080p',quality:'WEB-DL',visualTags:[],audioTags:['DD+'],audioChannels:['5.1'],languages:['English'],seasons:[1],episodes:[1],title:'Show'}}},
   {name:'Torrentio\n720p',title:'Show.S01E01.720p.HDTV.x264-OTHER\n👤 5',infoHash:'2'.repeat(40)},
  ]}));
  const bridge=new StreamBridge({fetch:fetcher});
  const subtitles=vi.fn(async()=>[{id:'1',url:'u',lang:'ar',releaseName:'Show.S01E01.1080p.WEB-DL.DDP5.1.H.264-GRP'}]);
  const data=await bridge.streams(owner,config(),client,'series','tt123:1:1',{langPref:['ar'],subtitles});
  expect(new Headers(fetcher.mock.calls[0]![1]!.headers).get('user-agent')).toMatch(/^AIO/);
  expect(subtitles).toHaveBeenCalledTimes(1);
  expect(data.streams[0].description).toContain('🇸🇦 99%');expect(data.streams[0].description).toContain('[RD]');
  expect(data.streams[0].name).toContain('⚡1080P');expect(data.streams[0].streamData).toBeUndefined();
  expect(data.streams[0].url).toMatch(/^https:\/\/subs.example\/play\//);
  expect(data.streams[1].description).toMatch(/🇸🇦 \d{1,2}%/);expect(data.streams[1].title).toBeUndefined();
  const none=await new StreamBridge({fetch:fetcher}).streams(owner,config(),client,'series','tt123:1:1',{langPref:['ar'],subtitles:async()=>[]});
  expect(none.streams[0].description).toContain('🇸🇦 ✗');
  // Off: the addon's own text, no AIO user agent.
  const plain=await new StreamBridge({fetch:fetcher}).streams(owner,config(),client,'series','tt123:1:1');
  expect(plain.streams[0].description).toBe('old');expect(new Headers(fetcher.mock.calls.at(-1)![1]!.headers).get('user-agent')).toBeNull();
 });
});

describe('P2P rows: file name and size kept for the subtitle request',()=>{
 const torrents=[
  {name:'TPB',infoHash:'a'.repeat(40),fileIdx:0,behaviorHints:{filename:'Show.S01E01.1080p.WEB.mkv',videoSize:2_000_000_000}},
  {name:'TPB',infoHash:'b'.repeat(40),fileIdx:2,behaviorHints:{filename:'Show.S01E01.2160p.WEB.mkv',videoSize:9_000_000_000}},
  {name:'Torrentio',infoHash:'c'.repeat(40),behaviorHints:{filename:'Show.S01E01.720p.HDTV.mkv'}},
 ];
 const make=()=>{const fetcher=vi.fn<typeof fetch>(async()=>Response.json({streams:torrents}));return new StreamBridge({fetch:fetcher});};
 it('size → file name, file name → size, nothing for a guess',async()=>{
  const bridge=make();const data=await streams(bridge);
  // Row order follows the ranking rules, which load from the network when it is there (CI): check presence, not order.
  expect(data.streams).toHaveLength(3);expect(data.streams.map((s:any)=>s.infoHash)).toContain('a'.repeat(40));
  expect(bridge.torrentDetails(owner,'series','tt123:1:1',{videoSize:9_000_000_000,videoHash:'1234567890abcdef'})).toEqual({filename:'Show.S01E01.2160p.WEB.mkv'});
  expect(bridge.torrentDetails(owner,'series','tt123:1:1',{filename:'Show.S01E01.1080p.WEB.mkv'})).toEqual({videoSize:2_000_000_000});
  expect(bridge.torrentDetails(owner,'series','tt123:1:1',{filename:'Show.S01E01.720p.HDTV.mkv'})).toBeNull();
  expect(bridge.torrentDetails(owner,'series','tt123:1:1',{videoSize:5})).toBeNull();
  expect(bridge.torrentDetails(owner,'series','tt123:1:1',{})).toBeNull();
  expect(bridge.torrentDetails(other,'series','tt123:1:1',{videoSize:9_000_000_000})).toBeNull();
  expect(bridge.torrentDetails(owner,'series','tt123:1:2',{videoSize:9_000_000_000})).toBeNull();
  bridge.forget(owner);
  expect(bridge.torrentDetails(owner,'series','tt123:1:1',{videoSize:9_000_000_000})).toBeNull();
 });
});

describe('AIOStreams built-in Usenet rows',()=>{
 it('asks AIOStreams with the AIO User-Agent, wraps only its own Usenet rows and never forwards streamData',async()=>{
  const play='https://aio.example/api/v1/debrid/playback/cfg/a/b/c/Show.S01E01';
  const aioRows=[
   {name:'AIO',url:play,behaviorHints:{filename:'Show.S01E01.1080p.WEB-FLUX',videoSize:5_000_000},streamData:{type:'usenet',service:{id:'aiostreams'},library:true,size:4_630_000}},
   {name:'nzbDAV',url:'https://aio.example/api/v1/debrid/playback/cfg/a/b/c/Other',behaviorHints:{filename:'Show.S01E01.720p'},streamData:{type:'usenet',service:{id:'nzbdav'}}},
  ];
  const fetcher=vi.fn<typeof fetch>(async url=>String(url).endsWith('/manifest.json')?Response.json({id:'com.aiostreams.viren070.x'}):Response.json({streams:aioRows}));
  const bridge=new StreamBridge({fetch:fetcher});
  const c={...config(),streamAddons:['https://aio.example/stremio/u/cfg/manifest.json']};
  const out=await bridge.streams(owner,c,client,'series','tt9:1:1');
  const listCall=fetcher.mock.calls.find(([u])=>String(u).includes('/stream/'))!;
  expect(new Headers(listCall[1]!.headers).get('user-agent')).toMatch(/^AIO/);
  expect(out.streams[0].url).toMatch(/^https:\/\/subs\.example\/play\//);
  expect(out.streams[1].url).toBe(aioRows[1]!.url);
  expect(out.streams.some((s:any)=>'streamData'in s)).toBe(false);
  bridge.noteClient(owner,client);
  expect(bridge.open(out.streams[0].url.split('/')[4],()=>c,client,'GET')).toEqual({url:play});
  expect(bridge.selection(owner,c,client,'series','tt9:1:1')?.video).toMatchObject({url:play,size:5_000_000,fileSize:4_630_000});
  // The same row from an addon that is not AIOStreams stays unwrapped.
  const plain=new StreamBridge({fetch:vi.fn<typeof fetch>(async url=>String(url).endsWith('/manifest.json')?Response.json({id:'org.other'}):Response.json({streams:aioRows}))});
  const other=await plain.streams(owner,{...config(),streamAddons:['https://aio2.example/m/manifest.json']},client,'series','tt9:1:1');
  expect(other.streams.every((s:any)=>!s.url.startsWith('https://subs.example/play/'))).toBe(true);
 });
});

describe('a named subtitle request just before the player opens the stream',()=>{
 it('waits for the open only when the named file was a wrapped row just listed',async()=>{
  const f=fixture(),data=await streams(f.bridge);
  expect(f.bridge.listedFile(owner,'series','tt123:1:1','Show.S01E01.mkv')).toBe(true);
  expect(f.bridge.listedFile(owner,'series','tt123:1:1','Unlisted.S01E01.mkv')).toBe(false);
  expect(f.bridge.listedFile(owner,'series','tt123:1:2','Show.S01E01.mkv')).toBe(false);
  const browser=at(address,'Mozilla/5.0'),player=at(address,'libmpv');
  const waiting=f.bridge.waitForSelection(owner,config(),browser,'series','tt123:1:1',undefined,{filename:'Show.S01E01.mkv'});
  setTimeout(()=>f.bridge.open(token(data.streams[0]),()=>config(),player,'GET'),150);
  expect(await waiting).toMatchObject({match:'address',video:{url:rows[0]!.url}});
 });
});
