import {AsyncLocalStorage} from 'node:async_hooks';
import {adminUserId} from './admin-id.js';

/** Tags JSON log lines with the admin id of the installation being served (never the private token). */
interface LogContext {install?:string;client?:string;trail?:TrailEntry[]}
const context=new AsyncLocalStorage<LogContext>();

/** One problem seen while serving a request, kept with its support code (no URLs, file names, tokens or subtitle text). */
export interface TrailEntry {event:string;source?:string;code?:string;status?:number;stage?:string;operation?:string;detail?:string}
const TRAIL_EVENTS=/^(?:source_search_failed|subtitle_download_error|video_timing_failure|video_timing_retry|ai_translation_failed|ai_key_blocked|ai_source_candidate_failed|ai_provider_busy_wait|ai_public_withheld|provider_search_failed|stream_bridge_list|aiostreams_usenet_rows|private_record_quarantined)$/;
const clean=(v:unknown,max=160)=>typeof v==='string'?v.replace(/https?:\/\/\S+/gi,'[link]').replace(/[A-Za-z0-9_-]{24,}/g,'[id]').slice(0,max):undefined;
function remember(store:LogContext,line:string){
 if(!line.includes('"event":"'))return;
 let o:Record<string,unknown>;try{o=JSON.parse(line);}catch{return;}
 if(typeof o.event!=='string'||!TRAIL_EVENTS.test(o.event))return;
 // Stream lists are only interesting when an addon failed.
 if(o.event==='stream_bridge_list'&&!(Number(o.addonsFailed)>0))return;
 const e:TrailEntry={event:o.event};
 for(const k of ['source','code','stage','operation'] as const){const v=clean(o[k],60);if(v)e[k]=v;}
 if(Number.isInteger(o.status))e.status=o.status as number;
 const detail=clean(o.detail??o.error??o.reason);if(detail)e.detail=detail;
 if(o.event==='stream_bridge_list')e.detail='addons failed: '+Number(o.addonsFailed);
 (store.trail??=[]).length<40&&store.trail.push(e);
}
/** Problems logged so far by the current request. */
export const logTrail=():TrailEntry[]=>[...(context.getStore()?.trail??[])];
export const withLogContext=<T>(run:()=>T):T=>context.run({},run);
/** Labels the current request once its owner is known; later awaits in the same request inherit it. */
export function setLogInstall(token:string|undefined){const store=context.getStore();if(store&&token&&/^[\w-]{32}$/.test(token))store.install=adminUserId(token);}
/** Runs queued work under its own owner, not under whichever request drained the queue. */
export const withLogInstall=<T>(token:string,run:()=>T):T=>context.run(/^[\w-]{32}$/.test(token)?{install:adminUserId(token)}:{},run);

/** Best-effort player name from the request; the raw User-Agent is logged alongside so new apps can be added. */
export function playerClient(userAgent:string,origin=''):string {
 const ua=userAgent.toLowerCase(),from=origin.toLowerCase();
 for(const [name,pattern] of [['nuvio',/nuvio/],['fusion',/fusion/],['omni',/\bomni/],['vidi',/\bvidi/],['infuse',/infuse/],['kodi',/kodi/],['syncler',/syncler/],['aiostreams',/aiostreams/]] as const)if(pattern.test(ua)||pattern.test(from))return name;
 if(/web\.stremio\.com|stremio\.com/.test(from))return 'stremio-web';
 if(/stremio/.test(ua))return /android|\btv\b/.test(ua)?'stremio-android':/iphone|ipad|ios/.test(ua)?'stremio-ios':'stremio-desktop';
 if(/okhttp|dalvik|exoplayer/.test(ua))return 'android-app';
 if(/cfnetwork|darwin/.test(ua))return 'apple-app';
 if(/mozilla/.test(ua))return 'browser';
 return ua?'other':'none';
}
export function setLogClient(userAgent:string,origin?:string){const store=context.getStore();if(store)store.client=playerClient(userAgent,origin);}

export function tagLine(line:unknown):unknown {
 const store=context.getStore();
 if(store&&typeof line==='string'&&line.startsWith('{'))try{remember(store,line);}catch{}
 if(!store?.install&&!store?.client||typeof line!=='string'||!line.startsWith('{')||!line.endsWith('}')||line.includes('"install":'))return line;
 const tags=[store.install?'"install":"'+store.install+'"':'',store.client?'"client":"'+store.client+'"':''].filter(Boolean).join(',');
 return '{'+tags+(line==='{}'?'':',')+line.slice(1);
}

let patched=false;
export function tagConsoleLogs(){
 if(patched)return;patched=true;
 for(const name of ['log','info','warn','error'] as const){const write=console[name].bind(console);console[name]=(first?:unknown,...rest:unknown[])=>write(tagLine(first),...rest);}
}
