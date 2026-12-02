import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { request as httpRequest } from 'node:http';
import { BlockList, isIP } from 'node:net';
import { isFetchableUrl } from './net.js';
import { randomBytes } from 'node:crypto';
const blocked=new BlockList();
for(const [ip,bits] of [['0.0.0.0',8],['10.0.0.0',8],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.168.0.0',16],['192.0.0.0',24],['192.0.2.0',24],['198.51.100.0',24],['203.0.113.0',24],['100.64.0.0',10],['198.18.0.0',15],['224.0.0.0',4],['240.0.0.0',4]] as const) blocked.addSubnet(ip,bits,'ipv4');
for(const [ip,bits] of [['::',128],['::1',128],['fc00::',7],['fe80::',10],['fec0::',10],['ff00::',8],['2001:db8::',32],['64:ff9b::',96],['64:ff9b:1::',48],['2002::',16],['2001::',32]] as const) blocked.addSubnet(ip,bits,'ipv6');
/** Deprecated IPv4-compatible ::a.b.c.d is never a real public host. */
blocked.addSubnet('::',96,'ipv6');
/** The checked DNS answer to connect to: IPv4 first (containers often have no IPv6 route). */
export function pickAddress<T extends {family:number}>(addresses:readonly T[]):T{return addresses.find(a=>a.family===4)??addresses[0]!;}
/** A `lookup` that pins the connection to an already-checked address. It must answer asynchronously, like
 * dns.lookup: a synchronous answer lets a synchronous connect failure (e.g. ENETUNREACH on IPv6) fire before
 * http.request attaches its error listener, which is an uncaught exception that stops the whole server. */
export function pinnedLookup(address:{address:string;family:number}){
 return ((_host:unknown,opts:{all?:boolean}|undefined,cb:any)=>{process.nextTick(()=>opts?.all?cb(null,[address]):cb(null,address.address,address.family));}) as any;
}
export function isPublicAddress(ip:string):boolean {return !!isIP(ip) && !blocked.check(ip,isIP(ip)===6?'ipv6':'ipv4');}
/** Resolve once and pin the connection to the checked address, including redirects. */
const MAX_REMOTE_BYTES=10_000_000,MAX_ARCHIVE_BYTES=30_000_000;
/** A caller may raise the limit for one fetch (subtitle season packs), never above 30 MB. */
export type BoundedInit=RequestInit&{maxBytes?:number};
export async function publicFetch(raw:string,init:BoundedInit={},hops=0):Promise<Response> {
 const limit=Math.min(MAX_ARCHIVE_BYTES,Math.max(1,init.maxBytes??MAX_REMOTE_BYTES));
 if(!isFetchableUrl(raw) || hops>5) throw Error('Unsafe remote URL');
 const signal=init.signal??AbortSignal.timeout(20000);signal.throwIfAborted();
 const u=new URL(raw),host=u.hostname.replace(/^\[|\]$/g,'');
 const trusted=(process.env.TRUSTED_UPSTREAM_HOSTS??'').split(',').map(h=>h.trim()).includes(host) && (!u.port || u.port === '80' || u.port === '443');
 const addresses=await lookup(host,{all:true});signal.throwIfAborted();
 if(!addresses.length || (!trusted && addresses.some(a=>!isPublicAddress(a.address)))) throw Error('Unsafe remote address');
 const addr=pickAddress(addresses);
 return new Promise<Response>((resolve,reject)=>{
  const headers=Object.fromEntries(new Headers(init.headers).entries());
  const req=(u.protocol==='https:'?httpsRequest:httpRequest)(u,{
   method:init.method??'GET',headers,signal,
   lookup:pinnedLookup(addr),
  },res=>{
   res.on('error',reject);
   try{
    const status=res.statusCode??502,location=res.headers.location;
    if(status>=300 && status<400 && location && init.redirect!=='manual') {
     if(init.redirect==='error')throw Error('Remote redirect refused');
     const next=new URL(location,u),newHeaders=new Headers(init.headers);
     if(next.origin!==u.origin)for(const h of ['authorization','api-key','x-api-key','cookie','proxy-authorization','host','x-forwarded-for','x-aiostreams-user-ip'])newHeaders.delete(h);
     const method=(init.method??'GET').toUpperCase();
     const get=(status===303&&!['GET','HEAD'].includes(method))||([301,302].includes(status)&&method==='POST');
     if(get)for(const h of ['content-length','content-type'])newHeaders.delete(h);
     res.destroy();
     publicFetch(next.href,{...init,signal,headers:newHeaders,...(get?{method:'GET',body:undefined}:{})},hops+1).then(resolve,reject);return;
    }
    if(status<200||status>599)throw Error('Invalid remote status');
    if(Number(res.headers['content-length']??0)>limit)throw Error('Remote response too large');
    const chunks:Buffer[]=[];let size=0;
    res.on('data',(b:Buffer)=>{size+=b.length;if(size>limit){res.destroy();req.destroy();reject(Error('Remote response too large'));return;}chunks.push(b);});
    res.on('end',()=>{
     try{
      const responseHeaders=new Headers();for(const [k,v]of Object.entries(res.headers))if(v)responseHeaders.set(k,Array.isArray(v)?v.join(','):v);
      resolve(new Response([204,205,304].includes(status)||(init.method??'GET').toUpperCase()==='HEAD'?null:Buffer.concat(chunks),{status,headers:responseHeaders}));
     }catch{reject(Error('Invalid remote response'));}
    });
   }catch(error){res.destroy();reject(error);}
  });req.on('error',reject);
  if(init.body)req.write(init.body);req.end();
 });
}
/** Secret that exempts this process's own loopback calls from per-IP limits. */
export const INTERNAL_LOOPBACK_HEADER='x-subsyncer-internal',INTERNAL_LOOPBACK_TOKEN=randomBytes(24).toString('base64url');
const publicOrigin=()=>{try{return process.env.PUBLIC_URL?new URL(process.env.PUBLIC_URL.trim()).origin:undefined;}catch{return;}};
/** Caller-selected fetches use the same DNS-pinned policy in every deployment mode. */
export const remoteFetch:typeof fetch = (async (url:any,init?:RequestInit)=>{
 const target=new URL(String(url));
 // Only locally issued file tickets may use the hard-coded loopback bridge.
 // This keeps verification independent of hairpin routing and DNS propagation.
 if(target.origin===publicOrigin() && /^\/file\/[A-Za-z0-9_-]{32}\.srt$/.test(target.pathname)){
  const headers=new Headers(init?.headers);headers.set(INTERNAL_LOOPBACK_HEADER,INTERNAL_LOOPBACK_TOKEN);
  return fetch('http://127.0.0.1:'+(process.env.PORT??7010)+target.pathname,{...init,headers});
 }
 return publicFetch(String(url),init);
}) as typeof fetch;
