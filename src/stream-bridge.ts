import {mapPaced,pacer} from './breathe.js';
import {createHash} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {PrivateCipher,privateKey} from './private-records.js';
import {storageIndex} from './storage-index.js';
import {ResponseCache} from './response-cache.js';
import {publicFetch,isPublicAddress} from './public-fetch.js';
import {readBoundedBody} from './bounded-body.js';
import {isFetchableUrl} from './net.js';
import type {Config} from './config.js';
import type {RequestExtras} from './types.js';
import {isAioStreamsAddon,isAioBuiltinUsenet,aioUsenetLink,aioFileSize,AIO_USER_AGENT,type VideoFile} from './video-sync/sources.js';
import {adminUserId} from './admin-id.js';
import type {RawSubtitle} from './types.js';
import {languageFlag} from './languages.js';
import {streamFacts,hasEmbeddedLanguage,arabicSubtitles,matchPercent,subtitleBadge,formatName,formatDescription,networkService,exactSize,shareBySize,type TitleFacts,type StreamFacts} from './stream-format.js';
import {rankRulesReady,scoreStreams,rankOrder,normalisedScores,languageName,STREAM_LIMIT} from './stream-rank.js';
import {tmdbInfo,tmdbEpisodeTitles,judge} from './stream-match.js';
import {beforeDeadline} from './search-readiness.js';
import {rateSubject} from './request-rate.js';

/**
 * "Use my sorting": the limit shared between the addons in the order the user listed them, each keeping its own
 * order (1 addon 30, 2 addons 15 each, 3 addons 10 each). Taken one row per addon in turn, so a share an addon
 * cannot fill (few rows, or it failed) goes to the others. Rows come back grouped: addon 1, then 2, then 3.
 */
export function addonShare(rows:any[],limit:number):any[]{
 const groups=new Map<number,any[]>();
 for(const row of rows){const at=typeof row.__addon==='number'?row.__addon:0;let list=groups.get(at);if(!list)groups.set(at,list=[]);list.push(row);}
 const order=[...groups.keys()].sort((a,b)=>a-b),taken=new Map<number,number>(order.map(a=>[a,0]));
 for(let total=0,moved=true;total<limit&&moved;){moved=false;for(const a of order){if(total>=limit)break;const n=taken.get(a)!;if(n<groups.get(a)!.length){taken.set(a,n+1);total++;moved=true;}}}
 return order.flatMap(a=>groups.get(a)!.slice(0,taken.get(a)));
}
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** Installation-wide recovery accepts only a playback request this close to the subtitle request. */
const TICKET_TTL=24*3600000,CONTEXT_TTL=120000,NEARBY_MS=45000,LISTED_MS=600000,LISTED_WAIT_MS=1500,IDLE_WAIT_MS=350;
const MAX_TICKETS=8000,MAX_OWNER_TICKETS=2048,MAX_CONTEXTS=4000,MEMORY_TICKETS=4000;
/** A network that asked this install for anything (subtitles, streams, manifest) may open its addon-host links for a day. */
const SEEN_MS=24*3600000,MAX_SEEN=20000;
interface Ticket {owner:string;type:'movie'|'series';id:string;url:string;extras:RequestExtras;described?:boolean;
 /** AIOStreams Usenet rows: its size of the served file (extras.videoSize is the NZB's, as the player reports it). */fileSize?:number;settings:string;expires:number;identity:string;openedAt?:number;
 /** Digests of whoever asked for the stream list: the device, its address and its network (IPv6 /64). A ticket for a host
  * outside VIDEO_HOSTS opens only for that same device or network (see open()). */lister?:{client:string;address:string;network?:string}}
/** One playback requester opening one ticket; `client`/`address` are digests of that requester, not of the stream-list requester. */
/** One torrent row's file, as its addon described it (no URL: the app's torrent engine plays it). */
interface TorrentFile {infoHash:string;fileIdx?:number;filename?:string;videoSize?:number}
const TORRENT_TTL=6*3600000,MAX_TORRENT_TITLES=4000;
interface Observed {ticket:string;identity:string;client:string;address:string;last:number;expires:number}
export type SelectionMatch='client'|'address'|'installation';
/** `hashTrusted` is always false: the stream addon's videoHash is an unverified claim, fine for finding candidates only. */
export interface BridgeSelection {extras:RequestExtras;video:VideoFile;identity:string;match:SelectionMatch;hashTrusted:false}
export interface Requester {address:string;userAgent:string}
/** Match addon requests from a single client; retain only digests, never raw IPs or user agents. */
export function streamClient(address:string,userAgent:string){return address==='unknown'?'':digest([address,userAgent.slice(0,512)]);}
const requesterDigests=(who:Requester)=>({client:streamClient(who.address,who.userAgent),address:who.address==='unknown'?'':digest(['address',who.address]),network:who.address==='unknown'?'':digest(['network',rateSubject(who.address)])});
/** Rows in the English formatter layout with SubSyncer's Arabic subtitle answer per file (see stream-format.ts). */
export interface StreamFormat {subtitles:()=>Promise<RawSubtitle[]>;meta?:()=>Promise<TitleFacts|null>;langPref:string[]}
export const bridgeSettings=(config:Config)=>digest(config.streamAddons??[]);
/** Ticket identity stays on the addon list alone; the listing cache also follows how rows are sorted and written. */
const listSettings=(config:Config)=>[config.streamOwnSort===true,config.streamOwnFormat===true];
const VIDEO_PATH=/\.(?:mkv|mp4|m4v|webm|avi|mov|ts|m2ts|mpe?g|wmv|flv|ogv|3gp|m3u8|mpd)$/i;
/** Debrid and streaming CDNs that serve resolved video files. */
const VIDEO_HOSTS=/(?:^|\.)(?:real-debrid\.com|rdeb\.io|rdb\.so|torbox\.app|tb-cdn\.st|alldebrid\.com|debrid\.it|premiumize\.me|energycdn\.com|debrid-link\.(?:com|fr)|debrid\.link|offcloud\.com|easydebrid\.com)$/i;
/**
 * Wrap only video-like targets (extension, debrid CDN, or described file). The extension and the file name are the
 * addon's own claims, so they decide wrapping only: open() redirects anyone only to an https debrid CDN
 * (trustedDestination); any other host opens only for the device or network that listed it.
 */
export function redirectableStream(url:string,described:boolean):boolean {
 if(!isFetchableUrl(url))return false;
 try{const u=new URL(url);return described||VIDEO_PATH.test(decodeURIComponent(u.pathname))||VIDEO_HOSTS.test(u.hostname);}catch{return false;}
}
/** A real destination policy: https on a known debrid CDN, the only targets /play redirects for any requester. */
export function trustedDestination(url:string):boolean {
 if(!isFetchableUrl(url))return false;
 try{const u=new URL(url);return u.protocol==='https:'&&VIDEO_HOSTS.test(u.hostname);}catch{return false;}
}
function hints(stream:any):RequestExtras {
 const raw=stream.behaviorHints??{},extras:RequestExtras={};
 if(typeof raw.videoHash==='string'&&/^[a-f0-9]{16}$/i.test(raw.videoHash))extras.videoHash=raw.videoHash.toLowerCase();
 if(Number.isSafeInteger(raw.videoSize)&&raw.videoSize>0)extras.videoSize=raw.videoSize;
 let filename=typeof raw.filename==='string'?raw.filename:'';
 if(!filename)try{const path=decodeURIComponent(new URL(stream.url).pathname.split('/').at(-1)??'');if(/\.(?:mkv|mp4|m4v|webm)$/i.test(path))filename=path;}catch{}
 if(!filename){const names=String(stream.description??stream.title??'').split(/\r?\n/).map(line=>line.trim().replace(/^(?:\[[^\]\r\n]{0,100}\]\s*)+/,'').replace(/^[📁📄🎬]\s*/u,''))
  .filter(line=>/^[^<>\r\n]{1,300}\.(?:mkv|mp4|m4v|webm)$/i.test(line)&&!line.includes('://'));if(new Set(names).size===1)filename=names[0]!;}
 if(filename&&filename.length<=300&&!/[\r\n\x00]/.test(filename))extras.filename=filename;
 return extras;
}
/**
 * Opaque redirect tickets. The ticket alone authorizes opening its stream, and playback is attributed to
 * whichever requester actually opened it.
 */
export class StreamBridge {
 /** Bounded in-memory LRU over an encrypted SQLite store (when a directory is configured). */
 private tickets=new Map<string,Ticket>();
 private listed=new Map<string,number>();
 /** File names (lower case) of the wrapped rows last listed per install + title. */
 private listedNames=new Map<string,Set<string>>();
 /** digest(owner, network) → last request time: the install's own devices (AIOStreams lists server-side, the device plays). */
 private seen=new Map<string,number>();
 private contexts=new Map<string,Observed[]>();
 private listCache=new ResponseCache(100,16_000_000);
 private waiting=new Map<string,Set<()=>void>>();
 /** P2P rows listed per install + title: torrents cannot go through /play, so their file name and size are kept to fill a subtitle request that names only one of them. */
 private torrents=new Map<string,{owner:string;rows:TorrentFile[];expires:number}>();
 private db?:DatabaseSync;private cipher?:PrivateCipher;
 constructor(private options:{dir?:string;fetch?:typeof fetch;now?:()=>number}={}){
  if(options.dir){
   this.cipher=new PrivateCipher(privateKey(options.dir));this.db=storageIndex(options.dir,'bridge');
   this.db.exec('CREATE TABLE IF NOT EXISTS tickets (id TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL, body BLOB NOT NULL); CREATE INDEX IF NOT EXISTS tickets_owner ON tickets (owner, expires); CREATE TABLE IF NOT EXISTS contexts (id TEXT PRIMARY KEY, expires INTEGER NOT NULL, body BLOB NOT NULL);');
  }
  setInterval(()=>{try{this.prune();}catch{console.warn(JSON.stringify({event:'stream_bridge_prune_failed'}));}},60000).unref();
 }
 private now(){return this.options.now?.()??Date.now();}
 private key(owner:string,type:string,id:string){return digest(['media',owner,type,id]);}
 private remember<V>(map:Map<string,V>,key:string,value:V,cap:number){map.delete(key);map.set(key,value);while(map.size>cap)map.delete(map.keys().next().value!);}
 private ticket(token:string):Ticket|undefined{
  const hit=this.tickets.get(token);if(hit){this.remember(this.tickets,token,hit,MEMORY_TICKETS);return hit;}
  const row=this.db?.prepare('SELECT body FROM tickets WHERE id = ?').get(token) as {body:Uint8Array}|undefined;
  const value=row?this.cipher!.open<Ticket>(row.body):undefined;if(value)this.remember(this.tickets,token,value,MEMORY_TICKETS);return value;
 }
 /** Per-installation cap is enforced at write time: the installation's oldest tickets make room. */
 private storeTicket(token:string,ticket:Ticket,fresh:boolean){
  this.remember(this.tickets,token,ticket,MEMORY_TICKETS);if(!this.db)return;
  const owner=digest(['owner',ticket.owner]);
  if(fresh){const {n}=this.db.prepare('SELECT COUNT(*) AS n FROM tickets WHERE owner = ?').get(owner) as {n:number};
   if(n>=MAX_OWNER_TICKETS)for(const {id}of this.db.prepare('SELECT id FROM tickets WHERE owner = ? ORDER BY expires LIMIT ?').all(owner,n-MAX_OWNER_TICKETS+1) as Array<{id:string}>){this.db.prepare('DELETE FROM tickets WHERE id = ?').run(id);this.tickets.delete(id);}}
  this.db.prepare('INSERT INTO tickets (id, owner, expires, body) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET expires = excluded.expires, body = excluded.body').run(token,owner,ticket.expires,this.cipher!.seal(ticket));
 }
 private context(key:string):Observed[]{
  const hit=this.contexts.get(key);if(hit)return hit;
  const row=this.db?.prepare('SELECT body FROM contexts WHERE id = ?').get(key) as {body:Uint8Array}|undefined;
  const value=row?this.cipher!.open<Observed[]>(row.body)??[]:[];if(row)this.remember(this.contexts,key,value,MAX_CONTEXTS);return value;
 }
 private storeContext(key:string,value:Observed[]){
  this.remember(this.contexts,key,value,MAX_CONTEXTS);
  this.db?.prepare('INSERT INTO contexts (id, expires, body) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET expires = excluded.expires, body = excluded.body').run(key,Math.max(0,...value.map(o=>o.expires)),this.cipher!.seal(value));
 }
 /** Runs on a timer, off the request path. */
 prune(){
  const now=this.now();
  for(const [token,row]of this.tickets)if(row.expires<=now)this.tickets.delete(token);
  for(const [key,rows]of this.contexts)if(!rows.some(o=>o.expires>now))this.contexts.delete(key);
  for(const [key,at]of this.listed)if(now-at>LISTED_MS){this.listed.delete(key);this.listedNames.delete(key);}
  for(const [key,row]of this.torrents)if(row.expires<=now)this.torrents.delete(key);
  for(const [key,at]of this.seen)if(now-at>SEEN_MS)this.seen.delete(key);
  if(this.db){
   this.db.prepare('DELETE FROM tickets WHERE expires <= ?').run(now);this.db.prepare('DELETE FROM contexts WHERE expires <= ?').run(now);
   this.db.prepare('DELETE FROM tickets WHERE id IN (SELECT id FROM tickets ORDER BY expires DESC LIMIT -1 OFFSET ?)').run(MAX_TICKETS);
   this.db.prepare('DELETE FROM contexts WHERE id IN (SELECT id FROM contexts ORDER BY expires DESC LIMIT -1 OFFSET ?)').run(MAX_CONTEXTS);
  }
 }
 /** Called for each request under /u/<owner>/: that device's network is one of the install's own. */
 noteClient(owner:string,who:Requester){const {network}=requesterDigests(who);if(network)this.remember(this.seen,digest(['seen',owner,network]),this.now(),MAX_SEEN);}
 private seenNetwork(owner:string,network:string){if(!network)return false;const at=this.seen.get(digest(['seen',owner,network]));return at!==undefined&&this.now()-at<=SEEN_MS;}
 /** Remove every ticket of a deleted installation. Contexts are keyed by digest and expire within minutes. */
 forget(owner:string){
  for(const [token,row]of this.tickets)if(row.owner===owner)this.tickets.delete(token);
  for(const [key,row]of this.torrents)if(row.owner===owner)this.torrents.delete(key);
  this.db?.prepare('DELETE FROM tickets WHERE owner = ?').run(digest(['owner',owner]));
 }
 async streams(owner:string,config:Config,lister:Requester,type:'movie'|'series',id:string,format?:StreamFormat):Promise<{streams:any[];warnings?:string[]}>{
  if(!config.streamWrapper||!config.streamAddons?.length)return {streams:[]};
  this.noteClient(owner,lister);
  const {client,address:listerAddress,network:listerNetwork}=requesterDigests(lister),key=digest([owner,bridgeSettings(config),client,type,id,config.publicUrl,!!format,...listSettings(config),config.langPref[0]]);
  // The viewer's own IP, so the addon (and the debrid services behind it) treat this listing as theirs, as when the app asks directly.
  const viewer:Record<string,string>=isPublicAddress(lister.address)?{'X-Forwarded-For':lister.address,'X-AIOStreams-User-IP':lister.address}:{};
  const body=await this.listCache.getOrLoad(key,async()=>{
   const warnings:string[]=[];
   // The subtitle search runs beside the addon requests, not after them.
   const early=format?{subs:Promise.resolve().then(format.subtitles).catch(()=>[] as RawSubtitle[]),meta:Promise.resolve().then(()=>format.meta?.()??null).catch(()=>null)}:undefined;
   const results=await Promise.all(config.streamAddons!.map(async(manifest,index)=>{
    try{
     if(!isFetchableUrl(manifest)||new URL(manifest).origin===new URL(config.publicUrl).origin)throw Error();
     const base=manifest.replace(/\/manifest\.json$/,''),fetcher=this.options.fetch??publicFetch as typeof fetch;
     // AIOStreams labels its own Usenet rows (streamData) only for callers whose User-Agent starts with "AIO".
     const aio=await isAioStreamsAddon(manifest,fetcher).catch(()=>false),aioOrigin=aio?new URL(manifest).origin:undefined;
     const response=await fetcher(base+'/stream/'+type+'/'+encodeURIComponent(id)+'.json',{signal:AbortSignal.timeout(8000),headers:{Accept:'application/json',...viewer,
      ...(format||aio?{'User-Agent':AIO_USER_AGENT}:{})}});
     if(!response.ok)throw Error();
     const parsed=JSON.parse((await readBoundedBody(response,2_000_000)).toString('utf8'));
     if(!Array.isArray(parsed.streams))throw Error();
     return parsed.streams.slice(0,256).filter((s:any)=>s&&typeof s==='object'&&!Array.isArray(s)&&JSON.stringify(s).length<=64000)
      .map((s:any)=>Object.defineProperties(s,{__addon:{value:index,enumerable:false,configurable:true},__aioOrigin:{value:aioOrigin,enumerable:false,configurable:true}}));
    }catch{warnings.push('Streaming addon '+(index+1)+' unavailable');return [];}
   }));
   // Only the best STREAM_LIMIT rows go on (src/stream-rank.ts), so tickets and formatting are spent on them alone.
   const unique:any[]=[],ids=new Set<string>();
   for(const raw of results.flat()){const identity=digest(raw.url??[raw.infoHash,raw.fileIdx,raw.ytId,raw.externalUrl]);if(ids.has(identity))continue;ids.add(identity);unique.push(raw);}
   const ranked=await this.rank(unique,type,early?.meta,id,config.streamOwnSort===true);
   this.rememberShown(owner,type,id,ranked);
   const torrents:any[]=[];
   const streams:any[]=[],seen=new Set<string>(),count={wrapped:0,torrent:0,headers:0,notVideo:0,failed:0,aioUsenet:0};
   // One transaction per listing keeps up to 256 ticket writes to a single commit.
   let open=false;try{this.db?.exec('BEGIN');open=!!this.db;}catch{}
   try{for(const raw of ranked){
    if(streams.length>=256)break;
    const identity=digest(raw.url??[raw.infoHash,raw.fileIdx,raw.ytId,raw.externalUrl]);if(seen.has(identity))continue;seen.add(identity);
    const name=(typeof raw.name==='string'?raw.name:'Stream').slice(0,180);
    const stream:any={...raw,name:config.addonName+' · '+name};delete stream.streamData;if(format)Object.defineProperty(stream,'__raw',{value:raw,enumerable:false,configurable:true});
    // Preserve torrent/special/header-auth playback unchanged; a redirect cannot
    // safely replace a torrent or transfer host-bound Authorization headers.
    const customHeaders=raw.behaviorHints?.proxyHeaders?.request;
    const playable=typeof raw.url==='string'&&raw.url.length<=8192&&isFetchableUrl(raw.url)&&new URL(raw.url).origin!==new URL(config.publicUrl).origin;
    if(!playable){if(raw.infoHash||raw.ytId||raw.externalUrl){streams.push(stream);count.torrent++;if(typeof raw.infoHash==='string')torrents.push(raw);}continue;}
    if(customHeaders&&Object.keys(customHeaders).length){streams.push(stream);count.headers++;continue;}
    // 'Described' needs a video file name: a bare videoSize hint is free for any addon to send, so it would turn /play into an open redirect.
    // AIOStreams' own Usenet rows have no extension and link to its playback path, which redirects to the Usenet stream.
    const aioUsenet=!!raw.__aioOrigin&&isAioBuiltinUsenet(raw)&&aioUsenetLink(raw.url,raw.__aioOrigin);
    const extras=hints(raw),described=aioUsenet||!!(extras.filename&&typeof raw.behaviorHints?.filename==='string'&&VIDEO_PATH.test(extras.filename));
    // Anything that does not look like a video file stays unwrapped (played directly), never redirected from this domain.
    if(!redirectableStream(raw.url,described)){streams.push(stream);count.notVideo++;continue;}
    const token=createHash('sha256').update(JSON.stringify([owner,client,type,id,raw.url,bridgeSettings(config)])).digest('base64url').slice(0,32);
    const previous=this.ticket(token);
    const fileSize=aioUsenet?aioFileSize(raw):undefined;
    const ticket:Ticket={owner,type,id,url:raw.url,extras,described,...(fileSize?{fileSize}:{}),settings:bridgeSettings(config),expires:this.now()+TICKET_TTL,
     ...(previous?.openedAt?{openedAt:previous.openedAt}:{}),lister:{client,address:listerAddress,network:listerNetwork},identity:digest(extras.videoHash??(extras.filename&&extras.videoSize?[extras.filename,extras.videoSize]:raw.url))};
    try{this.storeTicket(token,ticket,!previous);}catch{console.warn(JSON.stringify({event:'stream_bridge_store_failed'}));streams.push({...raw,name:stream.name});count.failed++;continue;}
    count.wrapped++;if(aioUsenet)count.aioUsenet++;
    const filename=extras.filename?.replace(/\\/g,'/').split('/').at(-1)??'video';
    stream.url=config.publicUrl+'/play/'+token+'/'+encodeURIComponent(filename);
    streams.push(stream);
   }}finally{if(open)try{this.db!.exec('COMMIT');}catch{try{this.db!.exec('ROLLBACK');}catch{}}}
   this.rememberTorrents(owner,type,id,torrents);
   if(format&&early)await this.format(streams,config,format,early,id);
   // What the wrapper could take over: only wrapped streams can tell SubSyncer which file was played.
   console.log(JSON.stringify({event:'stream_bridge_list',mediaId:id,streams:streams.length,...count,addonsFailed:warnings.length}));
   return {body:JSON.stringify({streams,...(warnings.length?{warnings}:{} )}),ttlMs:15000};
  });
  const parsed=JSON.parse(body);
  const wrapped=parsed.streams.filter((s:any)=>typeof s.url==='string'&&s.url.startsWith(config.publicUrl+'/play/'));
  if(this.listed.size<10000&&wrapped.length){
   const key=this.key(owner,type,id),names=new Set<string>();
   for(const s of wrapped)try{names.add(decodeURIComponent(s.url.split('/').at(-1)).toLowerCase());}catch{}
   this.listed.set(key,this.now());this.listedNames.delete(key);this.listedNames.set(key,names);
   while(this.listedNames.size>10000)this.listedNames.delete(this.listedNames.keys().next().value!);
  }
  return parsed;
 }
 /**
  * Title matching, then the best STREAM_LIMIT rows by Vidhin05's ranked expressions (stream-rank.ts): highest
  * score first, the addons' own order between equal scores. Matching (stream-match.ts, set like the owner's
  * AIOStreams): rows for another title (exact name, same-name titles, year, season/episode, episode name, IMDb id)
  * are left out; when that would leave none, none is. A row with no language takes its matched name's. Each kept row carries its score share and expression names for the formatter (`__rank`).
  */
 private async rank(rows:any[],type:'movie'|'series',meta:Promise<TitleFacts|null>|undefined,id:string,ownSort=false):Promise<any[]>{
  // "Use my sorting": the addons' own order and count; title matching still leaves out rows for another title.
  const keep=(list:any[])=>!STREAM_LIMIT?list:ownSort?addonShare(list,STREAM_LIMIT):list.slice(0,STREAM_LIMIT);
  if(!rows.length)return rows;
  const started=Date.now();
  try{
   const empty=():StreamFacts=>({visualTags:[],audioTags:[],audioChannels:[],languages:[],subtitles:[],subtitleTracks:[]});
   const imdb=/^(tt\d+)/.exec(id)?.[1];
   const [facts,m,info,rules]=await Promise.all([mapPaced('stream_names',rows,r=>streamFacts(r).catch(empty)),meta??Promise.resolve(null),
    imdb?tmdbInfo(imdb,type).catch(()=>null):Promise.resolve(null),rankRulesReady()]);
   const se=/:(\d+):(\d+)$/.exec(id),season=se?Number(se[1]):undefined,episode=se?Number(se[2]):undefined;
   const episodeTitles=info?.id&&type==='series'&&season!==undefined&&episode!==undefined?await beforeDeadline(tmdbEpisodeTitles(info.id,season,episode),Date.now()+2500,()=>[]):undefined;
   const req={imdb,type,season,episode,isAnime:m?.isAnime===true,episodeTitles};
   // AIOStreams-style matching (stream-match.ts); a match that would leave nothing leaves everything
   const verdicts=await mapPaced('stream_match',rows,(r,i)=>judge(facts[i]!,info,req,[r.name,r.title,r.description].filter(x=>typeof x==='string').join(' ').slice(0,3000)));
   const why=verdicts.map(v=>v.why);
   let idx=rows.map((_,i)=>i).filter(i=>!why[i]);
   const reasons:Record<string,number>={};for(const w of why)if(w)reasons[w]=(reasons[w]??0)+1;
   // language inference: a stream with no language of its own takes the matched name's language
   for(const i of idx){const lang=verdicts[i]!.language;if(lang){facts[i]={...facts[i]!,languages:[...facts[i]!.languages,lang]};Object.defineProperty(rows[i],'__rank',{value:{languages:facts[i]!.languages},enumerable:false,configurable:true});}}
   if(!idx.length){idx=rows.map((_,i)=>i);reasons.keptAll=rows.length;}
   const dropped=rows.length-idx.length;
   if(!rules||ownSort){console.log(JSON.stringify({event:'stream_rank',mediaId:id,streams:rows.length,matchDropped:dropped,why:reasons,kept:Math.min(idx.length,STREAM_LIMIT||idx.length),rules:false,...(ownSort?{ownSort:true}:{})}));return keep(idx.map(i=>rows[i]));}
   const isAnime=m?.isAnime===true,picked:string[][]=[];
   const list=idx.map(i=>facts[i]!);
   const scores=scoreStreams(rules,list,{queryType:(isAnime?'anime.':'')+type,isAnime,originalLanguage:languageName(m?.originalLanguage),title:m?.title,...(se?{season:Number(se[1]),episode:Number(se[2])}:{})},picked);
   const order=rankOrder(scores,STREAM_LIMIT),share=normalisedScores(scores);
   for(const k of order){const row=rows[idx[k]!];Object.defineProperty(row,'__rank',{value:{...(row.__rank??{}),score:scores[k],nSeScore:share[k],rseMatched:picked[k]??[]},enumerable:false,configurable:true});}
   console.log(JSON.stringify({event:'stream_rank',mediaId:id,streams:rows.length,matchDropped:dropped,why:reasons,titles:info?.titles.length??0,kept:order.length,top:scores[order[0]!]??0,ms:Date.now()-started}));
   return order.map(k=>rows[idx[k]!]);
  }catch{console.warn(JSON.stringify({event:'stream_rank_failed',mediaId:id}));return keep(rows);}
 }

 /** Rewrites name/description in place, from the addon's own row (kept on `__raw`, not serialised). */
 private async format(streams:any[],config:Config,format:StreamFormat,early:{subs:Promise<RawSubtitle[]>;meta:Promise<TitleFacts|null>},id:string){
  const started=Date.now();
  try{
   const [subs,meta]=await Promise.all([early.subs,early.meta]);
   const arabic=await arabicSubtitles(subs,format.langPref);
   const count={embedded:0,matched:0,none:0,sharedBySize:0};
   const rows:{stream:any;raw:any;facts:StreamFacts;size?:number;embedded:boolean;percent?:number}[]=[];
   const pause=pacer('stream_rows');
   for(const stream of streams){
    await pause();
    const raw=stream.__raw??stream;
    try{
     const facts={...await streamFacts(raw),...(raw.__rank??{})},embedded=hasEmbeddedLanguage(facts,raw,format.langPref[0]!);
     const percent=embedded?undefined:await matchPercent(facts.filename,arabic,{service:networkService(facts.network)});
     rows.push({stream,raw,facts,size:exactSize(raw),embedded,percent});
    }catch{/* one odd row keeps the addon's own text */}
   }
   const before=rows.map(r=>r.embedded?100:r.percent??0);
   shareBySize(rows);
   for(const [i,{stream,raw,facts,embedded,percent}] of rows.entries()){
    if((embedded?100:percent??0)!==before[i])count.sharedBySize++;
    try{
     count[embedded?'embedded':percent?'matched':'none']++;
     // Stream rows always use 1234: the digits choice is for subtitles and the subtitle list only.
     const badge=subtitleBadge(embedded,percent,undefined,languageFlag(format.langPref[0]!));
     if(config.streamOwnFormat){
      // "Use my formatter": the addon's own name and text, with SubSyncer's subtitle answer (the language's flag) as one more line.
      const own=typeof raw.description==='string'?raw.description:typeof raw.title==='string'?raw.title:'';
      stream.name=typeof raw.name==='string'&&raw.name.trim()?raw.name.slice(0,180):config.addonName;
      stream.description=(own.trimEnd()?own.trimEnd()+'\n':'')+badge;delete stream.title;
     }else{
      stream.name=formatName(facts);
      stream.description=formatDescription(facts,meta??{},badge,config.addonName);
      delete stream.title;
     }
    }catch{/* one odd row keeps the addon's own text */}
   }
   console.log(JSON.stringify({event:'stream_format',mediaId:id,arabicSubtitles:arabic.length,...count,ms:Date.now()-started}));
  }catch{console.warn(JSON.stringify({event:'stream_format_failed',mediaId:id}));}
  for(const stream of streams){delete stream.__raw;delete stream.streamData;}
 }
 /** HEAD and addon discovery do not establish playback. GET records a short-lived observation for whoever opened it. */
 open(token:string,configFor:(owner:string)=>Config|null,player:Requester,method:string):{url:string}|null {
  let row:Ticket|undefined;try{row=this.ticket(token);}catch{return null;}
  if(!row||row.expires<=this.now()||!redirectableStream(row.url,row.described===true))return null;
  const config=configFor(row.owner);
  if(!config?.streamWrapper||bridgeSettings(config)!==row.settings)return null;
  const {client,address,network}=requesterDigests(player);
  // An addon-chosen host is not a destination policy: without this, anyone handed the link would be sent from this domain
  // to any page the install's addon named. Debrid CDNs open for anyone; other hosts only for the listing device or
  // network, or a network that itself asked this install for something in the last day (its own player behind a
  // server-side lister such as AIOStreams). A stranger who only got the link is refused (410).
  if(!trustedDestination(row.url)){
   const l=row.lister;
   if(!((l&&((client&&l.client===client)||(address&&l.address===address)||(network&&l.network===network)))||this.seenNetwork(row.owner,network)))return null;
  }
  if(method==='GET')try{
   const now=this.now(),key=this.key(row.owner,row.type,row.id);
   // Did the device (or at least the network) that listed the streams open this one? (digests compared, never logged)
   console.log(JSON.stringify({event:'stream_bridge_open',install:adminUserId(row.owner),mediaId:row.id,sameDevice:row.lister?row.lister.client===client:null,sameNetwork:row.lister?row.lister.address===address:null,userAgent:player.userAgent.slice(0,120)}));
   // Opening is tracked in memory; the encrypted row is rewritten at most every ten minutes.
   const persist=!row.openedAt||now-row.openedAt>600000;row.openedAt=now;if(persist)this.storeTicket(token,row,false);
   const observed=this.context(key).filter(o=>o.expires>now&&!(o.ticket===token&&o.client===client&&o.address===address));
   this.storeContext(key,[...observed.slice(-15),{ticket:token,identity:row.identity,client,address,last:now,expires:now+CONTEXT_TTL}]);
   for(const ready of [...this.waiting.get(key)??[]])ready();
  }catch{console.warn(JSON.stringify({event:'stream_bridge_record_failed'}));/* Tracking storage must not interrupt video playback. */}
  return {url:row.url};
 }
 /**
  * Prefer the requester's own playback, then its network address, then a recent install-wide playback.
  * Conflicting releases in a tier decline; install-wide recovery needs the whole two-minute window to agree.
  */
 selection(owner:string,config:Config,requester:Requester,type:string,id:string,hint?:RequestExtras):BridgeSelection|null {
  if(!config.streamWrapper)return null;
  const now=this.now(),{client,address}=requesterDigests(requester);
  let observed:Observed[];try{observed=this.context(this.key(owner,type,id)).filter(o=>o.expires>now);}catch{return null;}
  const own=client?observed.filter(o=>o.client===client):[],near=address?observed.filter(o=>o.address===address):[];
  let [match,pool]:[SelectionMatch,Observed[]]=own.length?['client',own]:near.length?['address',near]:['installation',observed.some(o=>now-o.last<=NEARBY_MS)?observed:[]];
  // Several releases opened close together (the app probing streams): the file the player names in its own request decides, never a guess.
  if(new Set(pool.map(o=>o.identity)).size!==1&&hint)pool=this.matchingHint(pool,hint);
  if(new Set(pool.map(o=>o.identity)).size!==1)return null;
  const last=pool.reduce((a,b)=>b.last>=a.last?b:a);
  let row:Ticket|undefined;try{row=this.ticket(last.ticket);}catch{return null;}
  if(!row||row.owner!==owner||row.type!==type||row.id!==id||row.settings!==bridgeSettings(config)||row.expires<=now||!isFetchableUrl(row.url))return null;
  return {extras:{...row.extras},video:{url:row.url,name:row.extras.filename??'',size:row.extras.videoSize??0,hash:row.extras.videoHash,source:'stream-addon',...(row.fileSize?{fileSize:row.fileSize}:{})},identity:row.identity,match,hashTrusted:false};
 }
 /** Observations whose ticket carries the hash, or the same file name and size, that the player's request names. */
 private matchingHint(pool:Observed[],hint:RequestExtras):Observed[]{
  const base=(v?:string)=>v?.replace(/\\/g,'/').split('/').at(-1);
  return pool.filter(o=>{
   let row:Ticket|undefined;try{row=this.ticket(o.ticket);}catch{return false;}
   const x=row?.extras;if(!x)return false;
   if(hint.videoHash&&x.videoHash)return hint.videoHash.toLowerCase()===x.videoHash.toLowerCase();
   const name=base(hint.filename);
   return !!name&&name===base(x.filename)&&(hint.videoSize===undefined||x.videoSize===undefined||hint.videoSize===x.videoSize);
  });
 }
 private shown=new Map<string,{names:string[];expires:number}>();
 /** The first file names of the list as shown (any kind of row): the likeliest picks when a play names nothing. */
 private rememberShown(owner:string,type:string,id:string,ranked:any[]){
  const names:string[]=[];
  for(const raw of ranked){if(names.length>=3)break;const name=hints(raw).filename;if(name)names.push(name.replace(/\\/g,'/').split('/').at(-1)!.slice(0,300));}
  const key=this.key(owner,type,id);this.shown.delete(key);if(!names.length)return;
  if(this.shown.size>=MAX_TORRENT_TITLES)this.shown.delete(this.shown.keys().next().value!);
  this.shown.set(key,{names,expires:this.now()+TORRENT_TTL});
 }
 /** File names of the top rows this install was shown for the title, best first. */
 shownNames(owner:string,type:string,id:string):string[]{const e=this.shown.get(this.key(owner,type,id));return e&&e.expires>this.now()?e.names:[];}
 private rememberTorrents(owner:string,type:string,id:string,raw:any[]){
  const rows:TorrentFile[]=[];
  for(const r of raw.slice(0,256)){
   if(!/^[a-f0-9]{40}$/i.test(r.infoHash))continue;
   const x=hints(r);
   rows.push({infoHash:r.infoHash.toLowerCase(),...(Number.isSafeInteger(r.fileIdx)&&r.fileIdx>=0?{fileIdx:r.fileIdx}:{}),...(x.filename?{filename:x.filename}:{}),...(x.videoSize?{videoSize:x.videoSize}:{})});
  }
  const key=this.key(owner,type,id);this.torrents.delete(key);
  if(!rows.some(r=>r.filename||r.videoSize))return;
  if(this.torrents.size>=MAX_TORRENT_TITLES)this.torrents.delete(this.torrents.keys().next().value!);
  this.torrents.set(key,{owner,rows,expires:this.now()+TORRENT_TTL});
 }
 /**
  * P2P: the details a subtitle request is missing, from the torrent rows this install was shown for the title.
  * Only an exact fit counts: a size matching one file name, or a file name matching one size. A request that
  * names neither gets nothing (several torrents were listed; which one plays is not known).
  */
 torrentDetails(owner:string,type:string,id:string,hint:RequestExtras):RequestExtras|null{
  const entry=this.torrents.get(this.key(owner,type,id));
  if(!entry||entry.expires<=this.now())return null;
  const base=(v?:string)=>v?.replace(/\\/g,'/').split('/').at(-1);
  if(hint.filename&&hint.videoSize)return null;
  if(hint.filename){
   const sizes=new Set(entry.rows.filter(r=>r.videoSize&&base(r.filename)===base(hint.filename)).map(r=>r.videoSize!));
   return sizes.size===1?{videoSize:[...sizes][0]!}:null;
  }
  if(hint.videoSize){
   const names=new Set(entry.rows.filter(r=>r.filename&&r.videoSize===hint.videoSize).map(r=>base(r.filename)!));
   return names.size===1?{filename:entry.rows.find(r=>r.videoSize===hint.videoSize&&r.filename)!.filename!}:null;
  }
  return null;
 }
 /** Whether this installation was just shown wrapped streams for the title (logged with each selection). */
 listedRecently(owner:string,type:string,id:string){const at=this.listed.get(this.key(owner,type,id));return at!==undefined&&this.now()-at<=LISTED_MS;}
 /** Whether the file a player names was one of the wrapped rows just listed: its /play open may still be on the way
  *  (Stremio asks for subtitles about 0.2 s before its player opens the stream). */
 listedFile(owner:string,type:string,id:string,filename?:string){
  if(!filename||!this.listedRecently(owner,type,id))return false;
  return this.listedNames.get(this.key(owner,type,id))?.has(filename.replace(/\\/g,'/').split('/').at(-1)!.toLowerCase())??false;
 }
 /** Wait longer only when this installation was just shown wrapped streams for the title. */
 waitMs(owner:string,type:string,id:string){const at=this.listed.get(this.key(owner,type,id));return at!==undefined&&this.now()-at<=LISTED_MS?LISTED_WAIT_MS:IDLE_WAIT_MS;}
 async waitForSelection(owner:string,config:Config,requester:Requester,type:string,id:string,waitMs=this.waitMs(owner,type,id),hint?:RequestExtras):Promise<BridgeSelection|null>{
  const current=this.selection(owner,config,requester,type,id,hint);if(current||!config.streamWrapper)return current;
  const key=this.key(owner,type,id),listeners=this.waiting.get(key)??new Set<()=>void>();if(listeners.size>=16)return null;
  return new Promise(resolve=>{
   // Keep waiting through an unrelated or ambiguous open; a later open of the same file can still resolve it.
   let timedOut=false;
   const done=()=>{const found=this.selection(owner,config,requester,type,id,hint);if(found||timedOut){clearTimeout(timer);listeners.delete(done);if(!listeners.size)this.waiting.delete(key);resolve(found);}};
   const timer=setTimeout(()=>{timedOut=true;done();},Math.min(LISTED_WAIT_MS,Math.max(0,waitMs)));listeners.add(done);this.waiting.set(key,listeners);
  });
 }
}
