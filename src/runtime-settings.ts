import { readFileSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

export const adminStateDir=()=>process.env.ADMIN_STATE_DIR??(process.env.CONFIG_DIR?join(process.env.CONFIG_DIR,'..','admin'):undefined);
export const ACTIVITY_PAGE_LIMIT=5;
/** Active AI jobs allowed across the server (and per bulk request); one default everywhere. */
export const QUEUE_LIMIT_DEFAULT=50;
export interface RuntimeSettings {
 aiDailyLimit:number;syncDailyLimit:number;queueLimit:number;
 searchTimeoutMs:number;verifyTimeoutMs:number;
 testingBypassEnabled:boolean;disabledUsers:string[];
 /** Self-hosted only: read any debrid or Usenet file listed by the install's AIOStreams (see selfHostDebrid()). */
 selfHostDebrid:boolean;
 /** Time subtitles by the voices in videos with no subtitle track (see audioSync()). */
 audioSync:boolean;
}
const ranges={aiDailyLimit:[0,10000],syncDailyLimit:[0,10000],queueLimit:[1,200],searchTimeoutMs:[1000,30000],verifyTimeoutMs:[1000,30000]} as const;
let saved:{path:string;at:number;value:Partial<RuntimeSettings>}|undefined;
export function runtimeOverrides():Partial<RuntimeSettings>{
 const dir=adminStateDir();if(!dir)return {};
 const path=join(dir,'settings.json');if(saved?.path===path&&Date.now()-saved.at<1000)return saved.value;
 let value:Partial<RuntimeSettings>={};try{value=JSON.parse(readFileSync(path,'utf8'));}catch{}
 saved={path,at:Date.now(),value};return value;
}
export function runtimeLimit(name:keyof typeof ranges,fallback:number):number{
 const value=runtimeOverrides()[name],range=ranges[name];
 return Number.isInteger(value)&&value!>=range[0]&&value!<=range[1]?value!:fallback;
}
/** Translations one installation may have queued or running at once ("Episodes per queue" in admin). */
export const queueLimit=()=>runtimeLimit('queueLimit',QUEUE_LIMIT_DEFAULT);
/** Translations the whole server holds queued or running at once (AI_QUEUE_GLOBAL_LIMIT, default 200), never below one user's limit. */
export const globalQueueLimit=()=>{const raw=Number(process.env.AI_QUEUE_GLOBAL_LIMIT);return Math.max(queueLimit(),Number.isInteger(raw)&&raw>0?raw:200);};
/** Environment defaults for daily allowances. 0 always means unlimited, which is also the default for both. */
const DAILY_ENV={aiDailyLimit:['AI_DAILY_LIMIT',0],syncDailyLimit:['SYNC_DAILY_LIMIT',0]} as const;
export function dailyLimitDefault(name:keyof typeof DAILY_ENV):number{
 const [variable,fallback]=DAILY_ENV[name],raw=process.env[variable]?.trim(),value=raw?Number(raw):NaN;
 return Number.isInteger(value)&&value>=0?Math.min(value,ranges[name][1]):fallback;
}
/** The one place daily allowances resolve: admin override, else environment default. 0 means unlimited. */
export function effectiveDailyLimit(name:keyof typeof DAILY_ENV):number{return runtimeLimit(name,dailyLimitDefault(name));}
export function runtimeSettings():RuntimeSettings{
 return {aiDailyLimit:effectiveDailyLimit('aiDailyLimit'),syncDailyLimit:effectiveDailyLimit('syncDailyLimit'),queueLimit:queueLimit(),searchTimeoutMs:runtimeLimit('searchTimeoutMs',20000),verifyTimeoutMs:runtimeLimit('verifyTimeoutMs',Number(process.env.VERIFY_TIMEOUT_MS)||2500),testingBypassEnabled:runtimeOverrides().testingBypassEnabled!==false,disabledUsers:runtimeOverrides().disabledUsers??[],selfHostDebrid:selfHostDebrid(),audioSync:audioSync()};
}
/** Debrid services allow one IP address at a time. A server that shares its viewers' address (a home server) may read
 *  their files through AIOStreams; a public server must not. Off unless SELF_HOST_DEBRID=true or the admin turns it on. */
export function selfHostDebrid():boolean{
 const saved=runtimeOverrides().selfHostDebrid;
 return typeof saved==='boolean'?saved:process.env.SELF_HOST_DEBRID?.trim().toLowerCase()==='true';
}
/** Audio sync reads tens to hundreds of MB of a video with no subtitle track and runs a speech model on it, so it is
 *  for a self-hosted server with room for that. Off unless AUDIO_SYNC=true or the admin turns it on. */
export function audioSync():boolean{
 const saved=runtimeOverrides().audioSync;
 return typeof saved==='boolean'?saved:process.env.AUDIO_SYNC?.trim().toLowerCase()==='true';
}
/** Persist only the settings sent; unsent values keep following their environment defaults. */
export function saveRuntimeSettings(input:unknown):RuntimeSettings{
 if(!input||typeof input!=='object'||Array.isArray(input))throw Error('Send valid settings');
 const values=input as Record<string,unknown>,next:Record<string,unknown>={...runtimeOverrides()};
 for(const [name,value]of Object.entries(values)){
  if(name in ranges){const range=ranges[name as keyof typeof ranges];if(!Number.isInteger(value)||Number(value)<range[0]||Number(value)>range[1])throw Error(name+' must be between '+range[0]+' and '+range[1]);next[name]=value;}
  else if(name==='selfHostDebrid'){if(typeof value!=='boolean')throw Error('Choose whether debrid reads are enabled');next[name]=value;}
  else if(name==='audioSync'){if(typeof value!=='boolean')throw Error('Choose whether audio sync is enabled');next[name]=value;}
  else if(name==='testingBypassEnabled'){if(typeof value!=='boolean')throw Error('Choose whether testing exemptions are enabled');next[name]=value;}
  else if(name==='disabledUsers'){if(!Array.isArray(value)||value.length>10000||value.some(id=>typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id)))throw Error('Invalid installation IDs');next[name]=[...new Set(value)];}
  else throw Error('Unknown setting: '+name);
 }
 const dir=adminStateDir();if(!dir)throw Error('Persistent admin storage is not configured');
 mkdirSync(dir,{recursive:true,mode:0o700});const file=join(dir,'settings.json'),temp=file+'.'+randomBytes(8).toString('hex')+'.tmp';
 writeFileSync(temp,JSON.stringify(next),{mode:0o600,flag:'wx'});renameSync(temp,file);saved={path:file,at:Date.now(),value:next as Partial<RuntimeSettings>};return runtimeSettings();
}
