import { sameName, NZB_FILE_RATIO, type VideoFile } from './sources.js';
import type { RequestExtras } from '../types.js';
import { TimingError } from './diagnostics.js';
import { aioServer, selfHostLocked } from '../runtime-settings.js';
import { recentImports } from './aio-logs.js';

/**
 * AIOStreams' WebDAV share of its built-in Usenet and torrent libraries, for a server that runs next to its own AIOStreams.
 * Set by the server owner only (the admin Self-host tab, or AIOSTREAMS_WEBDAV_URL / _USER / _PASS), never by an install: the login reads the
 * whole library. Use an AIOStreams user with only the `webdav` permission
 * (AIOSTREAMS_AUTH_PERMISSIONS=subsyncer=webdav); an unlisted AIOStreams user is an admin.
 * The address may be private (http://aiostreams:3000/webdav): it is the owner's own, so the public-address rule that
 * guards every other video read does not apply to it, and the login is sent to this origin and path only.
 */
export interface WebdavConfig {origin:string;basePath:string;auth:string}

let cached:{key:string;value:WebdavConfig|undefined}|undefined;
export function webdavConfig(server=aioServer()):WebdavConfig|undefined{
  if(selfHostLocked())return undefined;
  const {webdavUrl:raw,webdavUser:user,webdavPass:pass}=server;
  const key=raw+'\n'+user+'\n'+pass;
  if(cached?.key===key)return cached.value;
  let value:WebdavConfig|undefined;
  try{
    const u=new URL(raw);
    if(user&&pass&&(u.protocol==='http:'||u.protocol==='https:')&&!u.username&&!u.password&&!u.search&&!u.hash)
      value={origin:u.origin,basePath:u.pathname.replace(/\/+$/,''),auth:'Basic '+Buffer.from(user+':'+pass).toString('base64')};
  }catch{/* not set or not a link */}
  cached={key,value};
  return value;
}
/** A link inside the configured share (same origin, below its path), the only place the login is sent. */
export function inWebdav(url:URL,config=webdavConfig()):boolean{
  return !!config&&url.origin===config.origin&&!url.username&&!url.password&&url.pathname.startsWith(config.basePath+'/');
}

interface Entry {url:string;name:string;dir:boolean;size:number;modified:number}
const MAX_LISTING=8*1024*1024;
const tag=(name:string)=>new RegExp(String.raw`<(?:[\w-]+:)?${name}\b[^>]*?(?:/>|>([\s\S]*?)</(?:[\w-]+:)?${name}>)`,'i');
const xmlText=(s:string)=>s.replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi,(_,n)=>String.fromCodePoint(parseInt(n,16))).replace(/&amp;/g,'&');
/** The entries of a PROPFIND (Depth: 1) answer, the folder itself left out; links outside the share are dropped. */
export function parseListing(xml:string,folder:string,config:WebdavConfig):Entry[]{
  const self=new URL(folder).pathname.replace(/\/+$/,''),out:Entry[]=[];
  for(const block of xml.match(/<(?:[\w-]+:)?response\b[\s\S]*?<\/(?:[\w-]+:)?response>/gi)??[]){
    const href=tag('href').exec(block)?.[1];if(!href)continue;
    let url:URL;try{url=new URL(xmlText(href.trim()),folder);}catch{continue;}
    if(!inWebdav(url,config)||url.pathname.replace(/\/+$/,'')===self)continue;
    const type=tag('resourcetype').exec(block),dir=!!type&&/<(?:[\w-]+:)?collection\b/i.test(type[0]);
    let name:string;try{name=decodeURIComponent(url.pathname.replace(/\/+$/,'').split('/').at(-1)??'');}catch{continue;}
    const size=Number(tag('getcontentlength').exec(block)?.[1]?.trim()??0),modified=Date.parse(xmlText(tag('getlastmodified').exec(block)?.[1]?.trim()??''));
    if(name)out.push({url:url.href,name,dir,size:Number.isSafeInteger(size)&&size>0?size:0,modified:Number.isFinite(modified)?modified:0});
  }
  return out;
}
async function list(folder:string,config:WebdavConfig,fetcher:typeof fetch,signal?:AbortSignal):Promise<Entry[]>{
  const res=await fetcher(folder,{method:'PROPFIND',redirect:'manual',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(6000)]):AbortSignal.timeout(6000),
    headers:{Authorization:config.auth,Depth:'1','Content-Type':'application/xml','User-Agent':'SubSyncer'},
    body:'<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getlastmodified/></d:prop></d:propfind>'});
  // 401/403: wrong login, or the AIOStreams user lacks the `webdav` permission; 404 with "WebDAV is disabled" is the share off.
  if(res.status===404&&/disabled/i.test(await res.text().catch(()=>'')))throw new TimingError('WebDAV is disabled in AIOStreams','http_error',false,404,undefined,undefined,'WebDAV is disabled');
  if(res.status===404)return [];
  if(res.status!==207&&res.status!==200)throw new TimingError('WebDAV listing failed','http_error',res.status>=500,res.status,undefined,undefined,res.status===401||res.status===403?'WebDAV login refused':undefined);
  const length=Number(res.headers.get('content-length'));
  if(length>MAX_LISTING)throw new TimingError('WebDAV listing too large','read_budget',false);
  const text=await res.text();
  if(text.length>MAX_LISTING)throw new TimingError('WebDAV listing too large','read_budget',false);
  return parseListing(text,folder,config);
}

const VIDEO=/\.(?:mkv|mp4|m4v|avi|ts|m2ts|mov|webm|wmv)$/i;
const words=(s:string)=>s.toLowerCase().replace(VIDEO,'').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** Share of the played name's words that a folder name has (a release folder carries the release name). */
export function nameScore(folder:string,filename:string):number{
  const want=words(filename),have=new Set(words(folder));
  return want.length?want.filter(w=>have.has(w)).length/want.length:0;
}
/** The played size (an NZB's, for an AIOStreams Usenet play) fits the file: equal, or the NZB a little larger. */
function sizeFits(size:number,hint:RequestExtras):boolean{
  if(!hint.videoSize||!size)return true;
  return size===hint.videoSize||size>=hint.videoSize*NZB_FILE_RATIO.min&&size<=hint.videoSize*NZB_FILE_RATIO.max;
}
const folderUrl=(url:string)=>url.endsWith('/')?url:url+'/';
/** AIOStreams adds `-<8 hex>` to a release folder when the same release was grabbed twice (two NZBs of one name). */
const RELEASE_COPY=/-([0-9a-f]{8})$/i;
/** A release folder named for the played file: its name, or that name with AIOStreams' copy suffix. */
export function releaseNamed(folder:string,filename:string):boolean{
  return sameName(folder,filename)||RELEASE_COPY.test(folder)&&sameName(folder.replace(RELEASE_COPY,''),filename);
}

/** The Self-host tab's "Test connection": can this login list the share's Usenet library? */
export async function checkWebdav(config=webdavConfig(),fetcher:typeof fetch=fetch):Promise<string>{
  if(!config)return 'not set';
  try{await list(`${config.origin}${config.basePath}/usenet/content/`,config,fetcher);return 'ok';}
  catch(error){
    if(error instanceof TimingError)return error.detail==='WebDAV login refused'?'login refused: check the user name and password, and that AIOStreams gives this user the webdav permission':error.detail??error.message;
    return 'cannot reach '+config.origin+(error instanceof Error?' ('+error.message.slice(0,120)+')':'');
  }
}

/**
 * Which of several copies of one release played. AIOStreams imports the release again on every play and logs
 * "release <id> imported"; a copy's `-<8 hex>` suffix is the start of that id, and a first copy (no suffix) is the
 * `by-id/<id>/` folder made in the same second. With the owner's log login (AIOSTREAMS_LOGS_*), the copy imported last
 * within the play window comes first; without it, or with no match, the newest copy does. The size check still decides.
 */
async function orderCopies(copies:Entry[],config:WebdavConfig,ls:(folder:string)=>Promise<Entry[]>,imports:()=>Promise<string[]>):Promise<Entry[]>{
  const newest=[...copies].sort((a,b)=>b.modified-a.modified);
  if(copies.length<2)return newest;
  const ids=await imports().catch(()=>[] as string[]);
  if(!ids.length)return newest;
  const idOf=new Map<Entry,string>(),libraries=new Set<string>();
  for(const copy of copies){
    const suffix=RELEASE_COPY.exec(copy.name)?.[1];
    if(suffix)idOf.set(copy,suffix.toLowerCase());
    else{const library=WEBDAV_LIBRARIES.find(l=>new URL(copy.url).pathname.startsWith(`${config.basePath}/${l}/`));if(library)libraries.add(library);}
  }
  const byId=(await Promise.all([...libraries].map(l=>ls(`${config.origin}${config.basePath}/${l}/by-id/`).catch(()=>[] as Entry[])))).flat();
  for(const copy of copies)if(!idOf.has(copy)&&copy.modified){
    const same=byId.filter(e=>e.dir&&e.modified===copy.modified);
    if(same.length===1)idOf.set(copy,same[0]!.name.toLowerCase());
  }
  for(const id of ids){
    const hit=copies.find(c=>{const own=idOf.get(c);return !!own&&id.toLowerCase().startsWith(own);});
    if(hit)return [hit,...newest.filter(c=>c!==hit)];
  }
  return newest;
}

/** AIOStreams' libraries on the share: its Usenet downloads and its own torrent engine's (not a debrid service's). */
export const WEBDAV_LIBRARIES=['usenet','torrents'] as const;
/**
 * The played file in the libraries: `<share>/{usenet,torrents}/content/[category/]<release>/…/<file>`. Release folders are
 * ranked by the played name; at most 3 are opened, two levels deep. A file of exactly the played name wins; otherwise a release
 * folder of the played name with one video in it (the player can name the NZB rather than the file).
 */
export async function findWebdavFile(hint:RequestExtras,options:{fetch?:typeof fetch;signal?:AbortSignal;config?:WebdavConfig;imports?:()=>Promise<string[]>}={}):Promise<VideoFile|undefined>{
  const config=options.config??webdavConfig(),filename=hint.filename;
  if(!config||!filename)return undefined;
  const fetcher=options.fetch??fetch,ls=(folder:string)=>list(folderUrl(folder),config,fetcher,options.signal),imports=options.imports??(()=>recentImports());
  // Usenet first, as before; a torrents library that is missing or refused leaves the Usenet answer as it was.
  const [usenet,...rest]=await Promise.all(WEBDAV_LIBRARIES.map((library,i)=>{const listing=ls(`${config.origin}${config.basePath}/${library}/content/`);return i?listing.catch(()=>[] as Entry[]):listing;}));
  const top=[...usenet!,...rest.flat()];
  const direct=(await orderCopies(top.filter(e=>!e.dir&&sameName(e.name,filename)&&sizeFits(e.size,hint)),config,ls,imports))[0];
  if(direct)return {url:direct.url,name:direct.name,size:direct.size,source:'aiostreams-webdav'};
  // Folders that do not look like the release are categories (AIOStreams' own, or the owner's): one level more.
  const releases=top.filter(e=>e.dir&&nameScore(e.name,filename)>=.5);
  const categories=top.filter(e=>e.dir&&nameScore(e.name,filename)<.5).slice(0,8*WEBDAV_LIBRARIES.length);
  for(const listing of await Promise.all(categories.map(c=>ls(c.url).catch(()=>[] as Entry[]))))
    releases.push(...listing.filter(e=>e.dir&&nameScore(e.name,filename)>=.5));
  releases.sort((a,b)=>nameScore(b.name,filename)-nameScore(a.name,filename));
  // Copies of the played release (AIOStreams grabbed two NZBs of one name) go first, the one that played leading.
  const copies=releases.filter(r=>releaseNamed(r.name,filename));
  if(copies.length>1)releases.splice(0,releases.length,...await orderCopies(copies,config,ls,imports),...releases.filter(r=>!copies.includes(r)));
  for(const release of releases.slice(0,3)){
    const files:Entry[]=[],inside=await ls(release.url);
    files.push(...inside.filter(e=>!e.dir));
    for(const sub of inside.filter(e=>e.dir).slice(0,4))files.push(...(await ls(sub.url).catch(()=>[] as Entry[])).filter(e=>!e.dir));
    const videos=files.filter(e=>VIDEO.test(e.name)&&e.size>128*1024&&!/\bsample\b/i.test(e.name));
    const exact=videos.find(e=>sameName(e.name,filename)&&sizeFits(e.size,hint));
    if(exact)return {url:exact.url,name:exact.name,size:exact.size,source:'aiostreams-webdav'};
    // Named by its release folder: the folder must carry the played name exactly, and hold one video only.
    // The played name stands in for the file's, so the timing checks downstream see the name the player gave.
    if(releaseNamed(release.name,filename)&&videos.length===1&&sizeFits(videos[0]!.size,hint))
      return {url:videos[0]!.url,name:filename,size:videos[0]!.size,source:'aiostreams-webdav'};
  }
  return undefined;
}
