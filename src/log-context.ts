import {AsyncLocalStorage} from 'node:async_hooks';
import {adminUserId} from './admin-id.js';

/** Tags JSON log lines with the admin id of the installation being served (never the private token). */
interface LogContext {install?:string;client?:string}
const context=new AsyncLocalStorage<LogContext>();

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
 if(!store?.install&&!store?.client||typeof line!=='string'||!line.startsWith('{')||!line.endsWith('}')||line.includes('"install":'))return line;
 const tags=[store.install?'"install":"'+store.install+'"':'',store.client?'"client":"'+store.client+'"':''].filter(Boolean).join(',');
 return '{'+tags+(line==='{}'?'':',')+line.slice(1);
}

let patched=false;
export function tagConsoleLogs(){
 if(patched)return;patched=true;
 for(const name of ['log','info','warn','error'] as const){const write=console[name].bind(console);console[name]=(first?:unknown,...rest:unknown[])=>write(tagLine(first),...rest);}
}
