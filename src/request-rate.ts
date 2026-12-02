import {createHash} from 'node:crypto';
import {isIP,BlockList} from 'node:net';
import {lookup} from 'node:dns/promises';
import {join} from 'node:path';
import type {IncomingMessage} from 'node:http';
import {PrivateRecords} from './private-records.js';

export const REQUEST_RATES={search:{perMinute:17,burst:4},download:{perMinute:51,burst:8},ai:{perMinute:2.55,burst:2},sync:{perMinute:1.7,burst:1},ip:{perMinute:255,burst:255}} as const;
export type RequestKind=Exclude<keyof typeof REQUEST_RATES,'ip'>;
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
export function normalizeIP(ip:string):string|undefined {
 const value=ip.startsWith('::ffff:')?ip.slice(7):ip;
 if(!isIP(value))return;
 // URL canonicalization prevents alternate IPv6 spellings bypassing a limit.
 return isIP(value)===6?new URL('http://['+value+']/').hostname.slice(1,-1):value;
}
/** Rate-limit subject: IPv6 clients usually own a whole /64, so every limit keys on that prefix. */
export function rateSubject(ip:string):string {
 const value=normalizeIP(ip);if(!value||isIP(value)!==6)return value??ip;
 let text=value;const dotted=/(\d+\.\d+\.\d+\.\d+)$/.exec(text);
 if(dotted){const p=dotted[1]!.split('.').map(Number);text=text.slice(0,-dotted[1]!.length)+((p[0]!<<8)|p[1]!).toString(16)+':'+((p[2]!<<8)|p[3]!).toString(16);}
 const [head,tail]=text.split('::'),left=head?head.split(':'):[],right=tail!==undefined&&tail?tail.split(':'):[];
 const groups=tail===undefined?left:[...left,...Array(Math.max(0,8-left.length-right.length)).fill('0'),...right];
 return groups.slice(0,4).map(g=>(parseInt(g||'0',16)||0).toString(16)).join(':')+'::/64';
}
const LOOPBACK=new Set(['127.0.0.1','::1']);
export const isLoopback=(ip:string)=>LOOPBACK.has(normalizeIP(ip)??'')||/^127\./.test(normalizeIP(ip)??'');
/** Published Cloudflare edge ranges (cloudflare.com/ips, checked 2026-10-18). */
const CLOUDFLARE=new BlockList();
for(const range of ['173.245.48.0/20','103.21.244.0/22','103.22.200.0/22','103.31.4.0/22','141.101.64.0/18','108.162.192.0/18','190.93.240.0/20','188.114.96.0/20','197.234.240.0/22','198.41.128.0/17','162.158.0.0/15','104.16.0.0/13','104.24.0.0/14','172.64.0.0/13','131.0.72.0/22',
 '2400:cb00::/32','2606:4700::/32','2803:f800::/32','2405:b500::/32','2405:8100::/32','2a06:98c0::/29','2c0f:f248::/32']){const [net,bits]=range.split('/');CLOUDFLARE.addSubnet(net!,Number(bits),isIP(net!)===6?'ipv6':'ipv4');}
export const isCloudflareEdge=(ip:string)=>{const v=isIP(ip);return !!v&&CLOUDFLARE.check(ip,v===6?'ipv6':'ipv4');};
/** `cloudflare` honors CF-Connecting-IP only when the verified hop in front of a trusted proxy is a Cloudflare edge; Cloudflare overwrites that header. */
export function clientAddress(req:IncomingMessage,trusted:ReadonlySet<string>,cloudflare=false):string {
 const peer=normalizeIP(req.socket?.remoteAddress??'')??'unknown';
 if(!trusted.has(peer))return peer;
 const header=req.headers['x-forwarded-for'];
 if(typeof header!=='string')return peer;
 // Proxies append on the right, so a client can only pad the left: keep the nearest 2048 characters (whole entries)
 // instead of giving up, which used to count the client as the proxy itself.
 const recent=header.length>2048?header.slice(-2048).replace(/^[^,]*,/,''):header;
 // Walk from the nearest hop. Only trusted proxies may vouch for the next hop;
 // the first untrusted address is the client and anything to its left is ignored.
 const chain=recent.split(',').map(s=>s.trim());
 for(let i=chain.length-1;i>=0;i--){
  const ip=normalizeIP(chain[i]!);if(!ip)return peer;
  if(trusted.has(ip))continue;
  const edge=req.headers['cf-connecting-ip'];
  if(cloudflare&&isCloudflareEdge(ip)&&typeof edge==='string'){const visitor=normalizeIP(edge.trim());if(visitor)return visitor;}
  return ip;
 }
 return peer;
}
/** Resolve only operator-selected proxy hosts; never trust a client-supplied proxy name. */
export class RequestIdentity {
 private trusted=new Set<string>();private auth=new Set<string>();private expires=0;private pending?:Promise<void>;
 private cloudflare:boolean;
 /**
  * `hosts` (REQUEST_TRUSTED_PROXIES) may vouch for X-Forwarded-For. `authHosts` (AUTH_PROXY_HOSTS) are the only peers
  * whose Remote-User header is believed; empty keeps the old rule (loopback or any REQUEST_TRUSTED_PROXIES host).
  */
 constructor(private hosts=(process.env.REQUEST_TRUSTED_PROXIES??'').split(',').map(x=>x.trim()).filter(Boolean),
  private authHosts=(process.env.AUTH_PROXY_HOSTS??'').split(',').map(x=>x.trim()).filter(x=>x&&x!=='cloudflare')){this.cloudflare=hosts.includes('cloudflare');}
 private static async resolve(hosts:string[]){
  const next=new Set<string>();
  for(const host of hosts){if(host==='cloudflare')continue;const ip=normalizeIP(host);if(ip)next.add(ip);else try{for(const row of await lookup(host,{all:true}))next.add(normalizeIP(row.address)!);}catch{/* Fail closed to socket address. */}}
  return next;
 }
 private async refresh(){
  if(this.expires<Date.now()&&!this.pending)this.pending=(async()=>{
   const [trusted,auth]=await Promise.all([RequestIdentity.resolve(this.hosts),RequestIdentity.resolve(this.authHosts)]);
   this.trusted=trusted;this.auth=auth;this.expires=Date.now()+60000;
  })().finally(()=>{this.pending=undefined;});
  if(this.pending)await this.pending;
 }
 async address(req:IncomingMessage){await this.refresh();return clientAddress(req,this.trusted,this.cloudflare);}
 /** An authenticating reverse proxy must be the socket peer: an AUTH_PROXY_HOSTS host when that list is set, else loopback or a configured REQUEST_TRUSTED_PROXIES host. */
 async trustedPeer(req:IncomingMessage){const peer=normalizeIP(req.socket?.remoteAddress??'');if(!peer)return false;
  if(this.authHosts.length){await this.refresh();return this.auth.has(peer);}
  if(isLoopback(peer))return true;await this.refresh();return this.trusted.has(peer);}
}
export function requestKind(path:string,method:string):RequestKind|undefined {
 if(method==='OPTIONS')return;
 const rest=path.replace(/^\/u\/[\w-]{32}/,'').replace(/^\/c\/[^/]+/,'').replace(/^\/r\/\d+/,'');
 if(method==='POST'){
  if(/\/api\/(?:ai\/(?:translate|job-action)|subtitles\/(?:translate-source|queue|request-action))$/.test(rest))return 'ai';
  if(/\/api\/subtitles\/(?:sync|manual-sync|embedded)$/.test(rest))return 'sync';
  if(rest==='/api/validate'||/^\/api\/config(?:\/[\w-]{32})?$/.test(rest))return 'search';
 }
 if(method!=='GET'&&method!=='HEAD')return;
 // Website title/catalog browsing and saved subtitle reads are unmetered.
 // Only searches that contact subtitle providers share the search bucket.
 if(/^\/(?:subtitles|stream)\//.test(rest)||/^\/api\/subtitles\/(?:sources|source-preview)$/.test(rest))return 'search';
 if(/^\/(?:file|select|shift|dual|os|subdl|ai\/(?:job|download)|sync\/download)\//.test(rest)&&!rest.endsWith('.json'))return 'download';
}
const BUCKET_CAP=20000,DAY=86400000;
export class RequestRateLimits {
 private buckets=new Map<string,{tokens:number;at:number}>();
 private daily:PrivateRecords<{day:string;count:number}>;
 constructor(dir=process.env.CONFIG_DIR?join(process.env.CONFIG_DIR,'..','request-limits'):undefined){this.daily=new PrivateRecords(dir);setInterval(()=>{try{this.prune();}catch{}},3600000).unref();}
 /** Check all buckets before charging any of them. Rejections never extend the wait. */
 take(kind:RequestKind,owner:string|undefined,ip:string,now=Date.now()):number {
  const subject=rateSubject(ip);
  const specs=[{key:digest('ip:'+subject),rule:REQUEST_RATES.ip},{key:digest(kind+':'+(owner?'uuid:'+owner:'ip:'+subject)),rule:REQUEST_RATES[kind]}];
  return this.consume(specs,now);
 }
 takeIP(ip:string,now=Date.now()):number{return this.consume([{key:digest('ip:'+rateSubject(ip)),rule:REQUEST_RATES.ip}],now);}
 /** Removed installations leave no per-owner buckets behind. */
 forget(owner:string){for(const kind of Object.keys(REQUEST_RATES))this.buckets.delete(digest(kind+':uuid:'+owner));}
 private consume(specs:Array<{key:string;rule:{burst:number;perMinute:number}}>,now:number):number{
  let retry=0;
  const states=specs.map(({key,rule})=>{const old=this.buckets.get(key);const tokens=Math.min(rule.burst,(old?.tokens??rule.burst)+Math.max(0,now-(old?.at??now))*rule.perMinute/60000);if(tokens<1)retry=Math.max(retry,Math.ceil((1-tokens)*60/rule.perMinute));return{key,tokens};});
  if(retry)return retry;
  // Map order is least-recently-used first: re-inserting on use lets the table
  // evict idle buckets instead of refusing new clients when it is full.
  for(const state of states){this.buckets.delete(state.key);this.buckets.set(state.key,{tokens:state.tokens-1,at:now});}
  while(this.buckets.size>BUCKET_CAP){const oldest=this.buckets.keys().next().value;if(oldest===undefined)break;this.buckets.delete(oldest);}
  return 0;
 }
 private creationKey(ip:string){return digest('creation:'+rateSubject(ip));}
 creationRetry(ip:string,now=Date.now()):number {let row;try{row=this.daily.get(this.creationKey(ip));}catch{return 0;}const day=new Date(now).toISOString().slice(0,10);return row?.day===day&&row.count>=3?Math.ceil((Date.parse(day+'T00:00:00Z')+DAY-now)/1000):0;}
 create<T>(ip:string,save:()=>T,now=Date.now()):T {
  if(this.creationRetry(ip,now))throw Error('Installation daily limit reached');
  const key=this.creationKey(ip),day=new Date(now).toISOString().slice(0,10),row=this.daily.get(key),count=row?.day===day?row.count:0;
  this.daily.put(key,{day,count:count+1});
  try{return save();}catch(error){this.daily.put(key,{day,count});throw error;}
 }
 /** Creation counters only matter for the current UTC day; drop them after two days. */
 prune(now=Date.now()){const cutoff=new Date(now-2*DAY).toISOString().slice(0,10);for(const {id,value}of this.daily.list())if(!(value.day>=cutoff))this.daily.delete(id);}
}
