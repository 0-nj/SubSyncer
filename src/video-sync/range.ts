import { request as httpRequest } from 'node:http';
import { inWebdav, webdavConfig } from './webdav.js';
import { request as httpsRequest } from 'node:https';
import {createHash} from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isPublicAddress,pickAddress,pinnedLookup } from '../public-fetch.js';
import {isFetchableUrl} from '../net.js';
import {TimingError,errorDetail,retryTiming,retryAfterMs,type TimingDiagnostic} from './diagnostics.js';

/** Keep recognized non-TorBox debrid accounts out of server-side video reads. */
export function isRestrictedDebridVideo(raw:string):boolean {
 try{const host=new URL(raw).hostname.toLowerCase();return /(?:real-?debrid|all-?debrid|premiumize|debrid-?link)/.test(host)||['rdeb.io','rdcdn.com'].some(domain=>host===domain||host.endsWith('.'+domain));}catch{return true;}
}
/** Debrid hosts never read, even from a link an API returned: every one except Premiumize (opt-in, with its own key). */
export function isRefusedDebridVideo(raw:string):boolean {
 try{const host=new URL(raw).hostname.toLowerCase();return /(?:real-?debrid|all-?debrid|debrid-?link)/.test(host)||['rdeb.io','rdcdn.com'].some(domain=>host===domain||host.endsWith('.'+domain));}catch{return true;}
}
export function isPublicVideoUrl(raw:string):boolean{return isFetchableUrl(raw)&&!isRestrictedDebridVideo(raw);}

/** The only hosts SubSyncer reads video bytes from. */
export function isTorBoxVideo(url: URL): boolean {
  return url.protocol === 'https:' && !url.username && !url.password && (!url.port || url.port === '443') &&
    // tb-cdn.io/.st/.pw: the regional CDN an auto-CDN account gets (enam, wnam, ceur, neur, weur, japn); only
    // tb-cdn.earth was listed, so an AIOStreams link redirecting to enam was refused as "not TorBox" (2026-12-08).
    ['torbox.app','torbox.live','torbox.link','torbox.io','torbox.space','torbox.wtf','torbox.zip','tb-cdn.earth','tb-cdn.io','tb-cdn.st','tb-cdn.pw'].some(domain => url.hostname === domain || url.hostname.endsWith('.'+domain));
}
/** AIOStreams' built-in Usenet streaming (`/api/v1/usenet/stream/<token>[/<file>]`): AIOStreams fetches the articles
 *  itself, so the Usenet provider sees AIOStreams' address only. Any other AIOStreams path (its `/static/500.mp4`
 *  placeholder for a bad token, proxies, playback redirects) is not this. */
export function isAioUsenetStream(url:URL):boolean{
  // `/api/v1/engine/stream/<token>`: newer AIOStreams builds serve their Usenet streams there (reached from /debrid/playback).
  return url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&/^\/api\/v1\/(?:usenet|engine)\/stream\/[A-Za-z0-9._~%-]{8,}(?:\/[^/]{1,300})?$/.test(url.pathname);
}
/** AIOStreams' proxy (`/api/v1/proxy/<token>[/<file>]`): AIOStreams resolves the debrid or Usenet link and downloads the
 *  file itself, so the service sees AIOStreams' address only, for the player and for this read alike. */
/** TorBox's own CDN servers (nexus-*.enam.tb-cdn.io, *.tb-cdn.st, *.tb-cdn.pw, *.tb-cdn.earth). */
export function isTorBoxCdn(url:URL):boolean{return url.protocol==='https:'&&/(?:^|\.)tb-cdn\.[a-z]{2,10}$/i.test(url.hostname);}
/** A TorBox CDN server that has not served a file yet answers its first read with 400 in ~30 ms and the same link
 *  a second later with 206 (reproduced 2026-12-08: 2 of 8 cold files on enam; prod logged 450 such refusals as final). */
const COLD_CDN_WAIT_MS=1000,COLD_CDN_TRIES=2;
/** A StremThru Torz playback link for a TorBox file (`[/base]/stremio/torz/<config>/_/strem/<id>/tb/<infohash>/<file index>[/<name>]`).
 *  StremThru answers it with a redirect to TorBox's CDN; it is only ever followed, never read as video (videoAllowed). */
export function isStremThruTorBoxLink(url:URL):boolean{
  return url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&(!url.port||url.port==='443')&&
    /^(?:\/[^/]{1,100}){0,2}\/stremio\/torz\/[A-Za-z0-9_=-]{8,4000}\/_\/strem\/[^/]{1,200}\/tb\/[0-9a-f]{40}\/\d{1,6}(?:\/[^/]{1,300})?$/i.test(url.pathname);
}
export function isAioProxyStream(url:URL):boolean{
  return url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&/^\/api\/v1\/proxy\/[A-Za-z0-9._~%-]{8,}(?:\/[^/]{1,300})?$/.test(url.pathname);
}
/** MediaFlow Proxy or StremThru set as the AIOStreams proxy: like AIOStreams' own proxy, it downloads the file itself (the
 *  debrid link was made for its address), so the service sees the proxy's address only. MediaFlow: `[/_token_<t>][/base]
 *  /proxy/stream[/<file>]` (an unencrypted link names its source in `d`); StremThru: `[/base]/v0/proxy/<token>[/<file>]`. */
export function isExternalProxyStream(url:URL):boolean{
  if(url.protocol!=='https:'||url.username||url.password)return false;
  const p=url.pathname;
  if(/^\/_token_[A-Za-z0-9._~%=-]{16,}(?:\/[^/]{1,100}){0,3}\/proxy\/stream(?:\/[^/]{1,300})?$/.test(p))return true;
  if(/^(?:\/[^/]{1,100}){0,3}\/proxy\/stream(?:\/[^/]{1,300})?$/.test(p)&&!p.startsWith('/_token_'))return url.searchParams.has('d');
  return /^(?:\/[^/]{1,100}){0,3}\/v0\/proxy\/[A-Za-z0-9._~%-]{8,}(?:\/[^/]{1,300})?$/.test(p)&&!url.search;
}
export interface RangeResult { bytes:Buffer; size:number; url:string }
// Memory only: signed URLs are hashed as keys and never written to diagnostics.
const sharedRanges=new Map<string,{value:RangeResult;expires:number}>();
const cooldowns=new Map<string,{until:number;host:string}>();
const noMultipart=new Set<string>();
let sharedBytes=0;
const rangeKey=(value:string)=>createHash('sha256').update(value).digest('hex');
export function clearVideoReadCache():void {sharedRanges.clear();cooldowns.clear();noMultipart.clear();sharedBytes=0;}
class MultipartUnsupported extends Error {}
/** Parse binary MIME parts without decoding subtitle bytes as HTTP headers. */
export function parseRangeParts(body:Buffer,contentType:string,ranges:Array<{from:number;to:number}>,url:string):RangeResult[]{
 const match=/boundary=(?:"([^"\r\n]+)"|([^;\s\r\n]+))/i.exec(contentType),boundary=match?.[1]??match?.[2];
 if(!boundary||boundary.length>100)throw new TimingError('Invalid multipart range','range_refused',false);
 const marker=Buffer.from('--'+boundary),found=new Map<number,RangeResult>();let position=body.indexOf(marker),fileSize=0;
 while(position>=0){
  const start=position+marker.length;if(body.subarray(start,start+2).toString()==='--')break;
  const headersEnd=body.indexOf('\r\n\r\n',start),next=body.indexOf(Buffer.concat([Buffer.from('\r\n'),marker]),start);
  if(headersEnd<0||headersEnd-start>2048||next<headersEnd+4)throw new TimingError('Invalid multipart range','range_refused',false);
  const header=body.subarray(start,headersEnd).toString('ascii'),range=/content-range:\s*bytes (\d+)-(\d+)\/(\d+)/i.exec(header);
  if(!range)throw new TimingError('Missing multipart range','range_refused',false);
  const from=Number(range[1]),to=Number(range[2]),size=Number(range[3]),expected=ranges.find(r=>r.from===from);
  if(!expected||found.has(from)||![from,to,size].every(Number.isSafeInteger)||to!==Math.min(expected.to,size-1)||to<from||size<=to||(fileSize&&fileSize!==size)||next-headersEnd-4!==to-from+1)throw new TimingError('Mismatched multipart range','range_refused',false);
  fileSize=size;found.set(from,{bytes:Buffer.from(body.subarray(headersEnd+4,next)),size,url});position=next+2;
 }
 if(found.size!==ranges.length)throw new TimingError('Incomplete multipart range','range_refused',false);
 return ranges.map(r=>found.get(r.from)!);
}
// A CDN host that answers 429 has blocked this server's address for every file it serves (TorBox: about 500 reads a
// minute, then Retry-After 300), so the pause covers the whole host — for its Retry-After, else 300 s on TorBox, 30 s elsewhere.
const hostKey=(url:string)=>{try{return 'host:'+new URL(url).hostname;}catch{return '';}};
function noteRateLimit(raw:string,url:string,target:URL,retryAfter:string):number {
 const wait=Math.max(1000,retryAfterMs(retryAfter)??(isTorBoxVideo(target)?300_000:30_000)),until=Date.now()+wait;
 for(const key of [rangeKey(raw),rangeKey(url),hostKey(url)])if(key)cooldowns.set(key,{until,host:target.hostname});
 while(cooldowns.size>256)cooldowns.delete(cooldowns.keys().next().value!);
 return wait;
}
function checkCooldown(...urls:string[]):void {
 for(const url of urls)for(const key of [rangeKey(url),hostKey(url)]){const hit=key?cooldowns.get(key):undefined;if(!hit)continue;
  if(hit.until<=Date.now()){cooldowns.delete(key);continue;}
  throw new TimingError('Video host rate limited','rate_limited',true,429,hit.until-Date.now(),hit.host);
 }
}
/** Video reads are TorBox-only: a plain https host that is not TorBox (another debrid, a CDN) is 'not_torbox';
 *  plain http, credentials in the link, or a redirect loop stay 'unsafe_address'. */
function notTorBoxOrUnsafe(target:URL,hops:number):TimingError {
  return hops<=5&&target.protocol==='https:'&&!target.username&&!target.password?new TimingError('Video host is not TorBox','not_torbox',false):new TimingError('Unsafe video address','unsafe_address',false);
}
export class VideoReader {
  private used=0;
  private requests=0;
  private multipart?:boolean;
  private controller=new AbortController();
  private timer:ReturnType<typeof setTimeout>;
  private chunks=new Map<string,RangeResult>();
  private chunkBytes=0;
  private pending=new Map<string,Promise<RangeResult>>();
  constructor(private raw:string, private addonOrigins:string[]=[], private maxBytes=32*1024*1024, timeoutMs=45000,private torBoxOrigins:string[]=[],private onDiagnostic?:(event:TimingDiagnostic)=>void,private usenetOrigins:string[]=[],private homeDebrid=false,private proxyOrigins:string[]=[]) {
    this.timer=setTimeout(()=>this.controller.abort(),timeoutMs);this.timer.unref();
  }
  /** This reader reads a file of the server owner's AIOStreams WebDAV share (webdav.ts): links inside the share are
   *  allowed (a private address too) and get the owner's login; nothing outside it does. Set only for a file found there. */
  private webdav=false;
  allowWebdav():this{this.webdav=!!webdavConfig();return this;}
  private inShare(url:URL):boolean{return this.webdav&&inWebdav(url);}
  private headersFor(target:URL,headers:Record<string,string>):Record<string,string>{
    const config=this.inShare(target)?webdavConfig():undefined;return config?{...headers,Authorization:config.auth}:headers;
  }
  close():void {clearTimeout(this.timer);this.controller.abort();this.chunks.clear();this.chunkBytes=0;}
  /** Video bytes come from TorBox only (its known domains, or a CDN origin its API just returned); other hosts may only redirect there. */
  /** A link the provider's own API returned for the install's key (TorBox, Premiumize) is read as is, whatever its host. */
  /** homeDebrid: a Real-Debrid / AllDebrid link its API returned for the viewer's own key on a home server (one IP address). */
  private apiOrigin(url:URL):boolean {return url.protocol==='https:'&&!url.username&&!url.password&&this.torBoxOrigins.includes(url.origin)&&(this.homeDebrid||!isRefusedDebridVideo(url.href));}
  /** The install's own AIOStreams (manifest checked in sources.ts), on its Usenet stream or proxy path only. */
  private aioUsenet(url:URL):boolean {return this.usenetOrigins.includes(url.origin)&&(isAioUsenetStream(url)||isAioProxyStream(url));}
  /** Where a redirect leads. The install's AIOStreams names its own BASE_URL in the redirect to its Usenet stream; when that is
   *  another address than the addon link's, the same path is read on the addon link's address (sources.ts, ownAioUsenetLink). */
  private nextHop(location:string,from:URL):string{
    const next=new URL(location,from);
    if(!this.usenetOrigins.includes(from.origin)||this.usenetOrigins.includes(next.origin)||!/^https?:$/.test(next.protocol)||next.username||next.password)return next.href;
    const own=new URL(from.origin+next.pathname+next.search);
    return isAioUsenetStream(own)?own.href:next.href;
  }
  /** The MediaFlow / StremThru proxy named by the install's AIOStreams row, on its stream path only. */
  private externalProxy(url:URL):boolean {return this.proxyOrigins.includes(url.origin)&&isExternalProxyStream(url);}
  private videoAllowed(url:URL):boolean {return this.inShare(url)||this.apiOrigin(url)||this.aioUsenet(url)||this.externalProxy(url)||!isRestrictedDebridVideo(url.href)&&isTorBoxVideo(url);}
  private allowed(url:URL):boolean {
    // A StremThru Torz link from the install's own stream addon list: only a hop, its answer must redirect to TorBox.
    return this.inShare(url)||this.apiOrigin(url)||!isRestrictedDebridVideo(url.href)&&(this.videoAllowed(url) || (url.protocol === 'https:' && !url.username && !url.password && this.addonOrigins.includes(url.origin)) || this.addonOrigins.length>0&&isStremThruTorBoxLink(url));
  }
  /** Batch scattered subtitle packets; unsupported hosts use bounded ordinary reads. */
  async readMany(ranges:Array<{from:number;to:number}>,url=this.raw):Promise<RangeResult[]> {
    if(!ranges.length)return [];
    if(ranges.length>64||ranges.some(r=>!Number.isSafeInteger(r.from)||!Number.isSafeInteger(r.to)||r.from<0||r.to<r.from)||new Set(ranges.map(r=>r.from)).size!==ranges.length)throw new TimingError('Invalid video ranges','range_refused',false);
    const count=ranges.reduce((sum,r)=>sum+r.to-r.from+1,0);
    if(count>4*1024*1024||this.used+count>this.maxBytes)throw new TimingError('Video read budget exceeded','read_budget',false);
    checkCooldown(this.raw,url);
    const capability=rangeKey(new URL(url).origin);
    if(noMultipart.has(capability))this.multipart=false;
    if(ranges.length>1&&!noMultipart.has(capability)){
      try{const result=await retryTiming(()=>this.readMultipart(ranges,url),failure=>this.onDiagnostic?.({event:'video_timing_retry',stage:'probe',attempt:2,...failure}));this.multipart=true;return result;}
      catch(error){if(!(error instanceof MultipartUnsupported))throw error;this.multipart=false;noMultipart.add(capability);while(noMultipart.size>128)noMultipart.delete(noMultipart.values().next().value!);}
    }
    const result:RangeResult[]=new Array(ranges.length);let next=0,failed=false;
    const settled=await Promise.allSettled(Array.from({length:Math.min(4,ranges.length)},async()=>{while(!failed&&next<ranges.length){const index=next++,range=ranges[index]!;try{result[index]=await this.read(range.from,range.to,url);}catch(error){failed=true;throw error;}}}));
    const failure=settled.find(row=>row.status==='rejected');if(failure?.status==='rejected')throw failure.reason;
    return result;
  }
  private async readMultipart(ranges:Array<{from:number;to:number}>,url:string,hops=0,cold=0):Promise<RangeResult[]> {
    if(this.controller.signal.aborted)throw new TimingError('Video range unavailable','timeout',true);
    checkCooldown(this.raw,url);
    const target=new URL(url);if(hops>5||!this.allowed(target))throw notTorBoxOrUnsafe(target,hops);
    const addresses=await lookup(target.hostname,{all:true});if(!addresses.length||!this.inShare(target)&&addresses.some(a=>!isPublicAddress(a.address)))throw new TimingError('Unsafe video address','unsafe_address',false);
    const address=pickAddress(addresses),payloadLimit=ranges.reduce((n,r)=>n+r.to-r.from+1,0),bodyLimit=payloadLimit+64*2048;
    this.requests++;
    return new Promise((resolve,reject)=>{
      const req=(target.protocol==='https:'?httpsRequest:httpRequest)(target,{method:'GET',signal:this.controller.signal,headers:this.headersFor(target,{Range:'bytes='+ranges.map(r=>r.from+'-'+r.to).join(','),'User-Agent':'SubSyncer/1.5.5','Accept-Encoding':'identity'}),lookup:pinnedLookup(address)},res=>{
        const status=res.statusCode??500;
        if(status>=300&&status<400&&res.headers.location){res.destroy();this.readMultipart(ranges,this.nextHop(res.headers.location,target),hops+1).then(resolve,reject);return;}
        if(status===429){const wait=noteRateLimit(this.raw,url,target,String(res.headers['retry-after']??''));res.destroy();reject(new TimingError('Video host rate limited','rate_limited',true,429,wait,target.hostname));return;}
        if(!this.videoAllowed(target)){res.destroy();reject(notTorBoxOrUnsafe(target,hops));return;}
        if(status===400&&cold<COLD_CDN_TRIES&&isTorBoxCdn(target)){res.destroy();this.coldRetry(target,cold,()=>this.readMultipart(ranges,target.href,hops,cold+1)).then(resolve,reject);return;}
        const type=String(res.headers['content-type']??'');
        if([200,400,416].includes(status)||(status===206&&!/^multipart\/byteranges\b/i.test(type))){res.destroy();reject(new MultipartUnsupported());return;}
        if(status!==206){res.destroy();reject(new TimingError('Video range refused','http_error',status>=500,status,undefined,target.hostname));return;}
        if(Number(res.headers['content-length'])>bodyLimit){res.destroy();reject(new TimingError('Oversized video ranges','range_refused',false));return;}
        let received=0;const chunks:Buffer[]=[];
        res.on('data',(b:Buffer)=>{received+=b.length;if(received>bodyLimit){res.destroy(new TimingError('Oversized video ranges','range_refused',false));return;}chunks.push(b);});
        res.on('error',e=>reject(e instanceof TimingError?e:new TimingError('Video range interrupted','range_interrupted',true)));
        res.on('end',()=>{try{const parts=parseRangeParts(Buffer.concat(chunks),type,ranges,target.href),used=parts.reduce((n,p)=>n+p.bytes.length,0);if(this.used+used>this.maxBytes)throw new TimingError('Video read budget exceeded','read_budget',false);this.used+=used;resolve(parts);}catch(error){reject(error);}});
      });req.on('error',()=>reject(new TimingError('Video range unavailable',this.controller.signal.aborted?'timeout':'network_error',!this.controller.signal.aborted)));req.end();
    });
  }
  async read(from:number,to:number,url=this.raw,hops=0):Promise<RangeResult> {
    if(this.controller.signal.aborted)throw new TimingError('Video range unavailable','timeout',true);
    if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<0||to<from||to-from+1>4*1024*1024||hops>5)throw new TimingError('Video range unavailable','range_refused',false);
    const key=JSON.stringify([url,from,to,hops]),hit=this.chunks.get(key);if(hit)return hit;
    for(const [savedKey,value] of this.chunks){
      const [savedUrl,start]=JSON.parse(savedKey) as [string,number];
      if((savedUrl===url||value.url===url)&&from>=start&&to<start+value.bytes.length)return {bytes:value.bytes.subarray(from-start,to-start+1),size:value.size,url:value.url};
    }
    const pending=this.pending.get(key);if(pending)return pending;
    checkCooldown(this.raw,url);
    const sharedKey=rangeKey(JSON.stringify([url,from,to])),shared=sharedRanges.get(sharedKey);
    if(shared&&shared.expires>Date.now()&&this.allowed(new URL(url))&&this.videoAllowed(new URL(shared.value.url))){
      if(this.used+shared.value.bytes.length>this.maxBytes)throw new TimingError('Video read budget exceeded','read_budget',false);
      this.used+=shared.value.bytes.length;
      while(this.chunks.size&&(this.chunkBytes+shared.value.bytes.length>2*1024*1024||this.chunks.size>=16)){const oldest=this.chunks.keys().next().value!;this.chunkBytes-=this.chunks.get(oldest)!.bytes.length;this.chunks.delete(oldest);}
      this.chunks.set(key,shared.value);this.chunkBytes+=shared.value.bytes.length;
      return shared.value;
    }
    const task=retryTiming(()=>this.readOnce(from,to,url,hops),failure=>this.onDiagnostic?.({event:'video_timing_retry',stage:'probe',attempt:2,...failure})).then(value=>{
      if(value.bytes.length<=2*1024*1024&&!this.controller.signal.aborted){
        while(this.chunks.size&&(this.chunkBytes+value.bytes.length>2*1024*1024||this.chunks.size>=16)){const oldest=this.chunks.keys().next().value!;this.chunkBytes-=this.chunks.get(oldest)!.bytes.length;this.chunks.delete(oldest);}
        this.chunks.set(key,value);this.chunkBytes+=value.bytes.length;
        if(value.bytes.length<=256*1024){
          while(sharedRanges.size&&(sharedBytes+value.bytes.length>8*1024*1024||sharedRanges.size>=128)){
            const oldest=sharedRanges.keys().next().value!;sharedBytes-=sharedRanges.get(oldest)!.value.bytes.length;sharedRanges.delete(oldest);
          }
          const prior=sharedRanges.get(sharedKey);if(prior)sharedBytes-=prior.value.bytes.length;
          sharedRanges.set(sharedKey,{value,expires:Date.now()+30000});sharedBytes+=value.bytes.length;
        }
      }
      return value;
    }).finally(()=>this.pending.delete(key));
    this.pending.set(key,task);return task;
  }
  /** Wait for a cold TorBox CDN server, then read again (stops at the reader's deadline). */
  private async coldRetry<T>(target:URL,cold:number,run:()=>Promise<T>):Promise<T>{
    this.onDiagnostic?.({event:'video_timing_retry',stage:'probe',attempt:cold+2,code:'range_refused',retryable:true,status:400,host:target.hostname});
    await new Promise(done=>{const t=setTimeout(done,COLD_CDN_WAIT_MS);this.controller.signal.addEventListener('abort',()=>{clearTimeout(t);done(undefined);},{once:true});});
    if(this.controller.signal.aborted)throw new TimingError('Video range unavailable','timeout',true);
    return run();
  }
  private async readOnce(from:number,to:number,url:string,hops:number,cold=0):Promise<RangeResult> {
    checkCooldown(this.raw,url);
    if(this.controller.signal.aborted)throw new TimingError('Video range unavailable','timeout',true);
    if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<0||to<from||to-from+1>4*1024*1024||hops>5)throw new TimingError('Video range unavailable','range_refused',false);
    const target=new URL(url);if(!this.allowed(target))throw new TimingError('Video host is not TorBox','not_torbox',false);
    const addresses=await lookup(target.hostname,{all:true});
    if(!addresses.length||!this.inShare(target)&&addresses.some(a=>!isPublicAddress(a.address)))throw new TimingError('Unsafe video address','unsafe_address',false);
    const address=pickAddress(addresses);
    this.requests++;
    return new Promise<RangeResult>((resolve,reject)=>{
      const req=(target.protocol==='https:'?httpsRequest:httpRequest)(target,{
        method:'GET',signal:this.controller.signal,headers:this.headersFor(target,{Range:`bytes=${from}-${to}`,'User-Agent':'SubSyncer/1.5.5','Accept-Encoding':'identity'}),
        lookup:pinnedLookup(address),
      },res=>{
        const status=res.statusCode??500;
        if(status===429)noteRateLimit(this.raw,url,target,String(res.headers['retry-after']??''));
        if(status>=300&&status<400&&res.headers.location){res.destroy();this.readOnce(from,to,this.nextHop(res.headers.location,target),hops+1).then(resolve,reject);return;}
        if(status===400&&cold<COLD_CDN_TRIES&&isTorBoxCdn(target)&&this.videoAllowed(target)){res.destroy();this.coldRetry(target,cold,()=>this.readOnce(from,to,target.href,hops,cold+1)).then(resolve,reject);return;}
        // Refuse the response at its headers, before a server ignoring Range sends the video.
        // Proxies (AIOStreams, MediaFlow) may answer a longer range than asked from the right start: only the asked bytes are read.
        const rangeHeader=String(res.headers['content-range']??'').trim();
        const range=/^bytes (\d+)-(\d+)\/(\d+)$/i.exec(rangeHeader);
        if(status!==206||!this.videoAllowed(target)||!range||Number(range[1])!==from||Number(range[2])<from||!Number.isSafeInteger(Number(range[3]))){
          // Without a stated reason, the answer's own headers say what was wrong (no links or keys in them).
          const headerDetail=status<300&&status!==429?`content-range ${rangeHeader.slice(0,60)||'missing'}${rangeHeader&&!range?' (unreadable)':''}`:[res.headers['content-type']&&`type ${String(res.headers['content-type']).slice(0,40)}`,res.headers['content-length']!==undefined&&`length ${String(res.headers['content-length']).slice(0,12)}`,res.headers['server']&&`server ${String(res.headers['server']).slice(0,30)}`].filter(Boolean).join(', ')||undefined;
          const refuse=(detail?:string)=>reject(new TimingError(status===429?'Video host rate limited':'Video range refused',status===429?'rate_limited':status>=500?'http_error':'range_refused',status===429||status>=500,status,retryAfterMs(String(res.headers['retry-after']??'')),target.hostname,detail??headerDetail));
          // A 4xx says why in a short body (TorBox's CDN answered 400 to 15 first reads on prod 2026-12-05, reason unknown):
          // read it only when the server states a small length, and keep 1 KB of it for the log.
          const length=Number(res.headers['content-length']);
          if(status>=400&&status<500&&status!==429&&Number.isSafeInteger(length)&&length>0&&length<=4096){
            const parts:Buffer[]=[];let size=0,done=false;
            const finish=()=>{if(done)return;done=true;res.destroy();const text=Buffer.concat(parts).toString('utf8').trim();let said=text;try{const j=JSON.parse(text);said=[j?.error,j?.detail,j?.message].find(x=>typeof x==='string'&&x)??text;}catch{}refuse(said&&!/^\s*</.test(said)?errorDetail(said):said?'non-text response':undefined);};
            res.on('data',(b:Buffer)=>{parts.push(b);size+=b.length;if(size>=1024)finish();});res.on('end',finish);res.on('error',finish);res.on('close',finish);
            return;
          }
          res.destroy();refuse();return;}
        const end=Math.min(Number(range[2]),to),sent=Number(range[2])-from+1,expected=end-from+1, size=Number(range[3]);
        if(expected<=0||size<=0||Number(range[2])>=size||this.used+expected>this.maxBytes){res.destroy();reject(new TimingError('Video read budget exceeded','read_budget',false));return;}
        this.used+=expected;
        let received=0,done=false;const chunks:Buffer[]=[];
        const finish=()=>{if(done)return;done=true;res.destroy();resolve({bytes:Buffer.concat(chunks).subarray(0,expected),size,url:target.href});};
        res.on('data',(chunk:Buffer)=>{if(done)return;received+=chunk.length;if(received>sent){done=true;res.destroy();reject(new TimingError('Oversized video range','range_refused',false,206,undefined,target.hostname,'body longer than content-range'));return;}chunks.push(chunk);if(received>=expected)finish();});
        res.on('error',error=>{if(done)return;done=true;reject(error instanceof TimingError?error:new TimingError('Video range interrupted','range_interrupted',true));});
        res.on('end',()=>{if(done)return;if(received>=expected)finish();else{done=true;reject(new TimingError('Incomplete video range','range_interrupted',true));}});
      });req.on('error',()=>reject(new TimingError('Video range unavailable',this.controller.signal.aborted?'timeout':'network_error',!this.controller.signal.aborted)));req.end();
    });
  }
  get bytesRead():number{return this.used;}
  get remainingBytes():number{return Math.max(0,this.maxBytes-this.used);}
  get requestCount():number{return this.requests;}
  get supportsMultipart():boolean|undefined{return this.multipart;}
}
const MASK=(1n<<64n)-1n;
export function videoHash(size:number,head:Buffer,tail:Buffer):string {
  let sum=BigInt(size);for(const chunk of [head,tail])for(let i=0;i+8<=chunk.length;i+=8)sum=(sum+chunk.readBigUInt64LE(i))&MASK;
  return (sum&MASK).toString(16).padStart(16,'0');
}
