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
 /** Time subtitles by the voices in videos with no subtitle track (see audioSync()). */
 audioSync:boolean;
 /** This server shares its viewers' internet connection (a home server): Real-Debrid and AllDebrid keys may be read (see homeServer()). */
 homeServer:boolean;
 /** Test: time only by audio; the video's own subtitle tracks and other timing references are ignored (see audioOnly()). */
 audioOnly:boolean;
 /** AI Arabic translation hears the played video's voices for speaker gender (see voiceGender()). */
 voiceGender:boolean;
 /** Send this server's public AI subtitles to the SubSyncer hub and read its reviewed ones back (see aiShare()). */
 aiShare:boolean;
 /** Self-hosted services left out (AIOStreams service ids, or 'other' for any service not in SELF_HOST_SERVICES). */
 selfHostOff:string[];
 /** Audio sync reads per video (MB) and per day (GB). */
 audioMaxMb:number;audioDailyGb:number;
 /** SELF_HOST_FEATURES=false: home server, audio sync, audio-only, voice gender, WebDAV and the AIOStreams log are off whatever else says (see selfHostLocked()). */
 selfHostLocked:boolean;
 /** Your own AIOStreams (Self-host tab, else environment). Passwords never leave the server: only whether one is set. */
 aiostreams:AioServerView;
}
/** Where SubSyncer reaches the owner's own AIOStreams, and the two logins it may use there (WebDAV library, admin log). */
export interface AioServer {webdavUrl:string;webdavUser:string;webdavPass:string;logsUrl:string;logsUser:string;logsPass:string;fromEnv:boolean}
export interface AioServerView {url:string;webdavUser:string;webdavPassSet:boolean;logsUser:string;logsPassSet:boolean;fromEnv:boolean}
interface SavedAio {url:string;webdavUser:string;webdavPass:string;logsUser:string;logsPass:string}
const ranges={audioMaxMb:[50,4096],audioDailyGb:[1,1000],aiDailyLimit:[0,10000],syncDailyLimit:[0,10000],queueLimit:[1,200],searchTimeoutMs:[1000,30000],verifyTimeoutMs:[1000,30000]} as const;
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
 return {aiDailyLimit:effectiveDailyLimit('aiDailyLimit'),syncDailyLimit:effectiveDailyLimit('syncDailyLimit'),queueLimit:queueLimit(),searchTimeoutMs:runtimeLimit('searchTimeoutMs',20000),verifyTimeoutMs:runtimeLimit('verifyTimeoutMs',Number(process.env.VERIFY_TIMEOUT_MS)||2500),testingBypassEnabled:runtimeOverrides().testingBypassEnabled!==false,disabledUsers:runtimeOverrides().disabledUsers??[],audioSync:audioSync(),audioOnly:audioOnly(),voiceGender:voiceGender(),aiShare:aiShare(),homeServer:homeServer(),selfHostOff:selfHostOff(),audioMaxMb:audioMaxMb(),audioDailyGb:audioDailyGb(),selfHostLocked:selfHostLocked(),aiostreams:aioServerView()};
}
const savedAio=():SavedAio|undefined=>{const v=(runtimeOverrides() as {aiostreams?:unknown}).aiostreams;return v&&typeof v==='object'&&!Array.isArray(v)?v as SavedAio:undefined;};
const str=(v:unknown)=>typeof v==='string'?v:'';
/**
 * The owner's AIOStreams: the Self-host tab's values when saved there (one address; WebDAV at <address>/webdav),
 * else AIOSTREAMS_WEBDAV_* and AIOSTREAMS_LOGS_*. Read by webdav.ts and aio-logs.ts, which also apply SELF_HOST_FEATURES.
 */
export function aioServer():AioServer{
 const saved=savedAio();
 // A box saved with no address (it happened on beta, 2026-12-14) used to switch WebDAV and the log off silently: the env applies.
 const savedUrl=saved?str(saved.url).replace(/\/+$/,''):'';
 if(saved&&savedUrl){const url=savedUrl;return {webdavUrl:url?url+'/webdav':'',webdavUser:str(saved.webdavUser),webdavPass:str(saved.webdavPass),logsUrl:url,logsUser:str(saved.logsUser),logsPass:str(saved.logsPass),fromEnv:false};}
 const env=(name:string)=>process.env[name]?.trim()??'';
 return {webdavUrl:env('AIOSTREAMS_WEBDAV_URL'),webdavUser:env('AIOSTREAMS_WEBDAV_USER'),webdavPass:process.env.AIOSTREAMS_WEBDAV_PASS??'',logsUrl:env('AIOSTREAMS_LOGS_URL'),logsUser:env('AIOSTREAMS_LOGS_USER'),logsPass:process.env.AIOSTREAMS_LOGS_PASS??'',fromEnv:true};
}
/** What the Self-host tab's boxes would give, without saving them: its "Test connection" tests the typed values, so a login
 *  typed but not yet saved is not reported as "not set". Empty boxes test what is in use now. Same checks as saving. */
export function aioServerDraft(value:unknown):AioServer{
 const parsed=parseAio(value);if(!parsed)return aioServer();
 const url=parsed.url;return {webdavUrl:url+'/webdav',webdavUser:parsed.webdavUser,webdavPass:parsed.webdavPass,logsUrl:url,logsUser:parsed.logsUser,logsPass:parsed.logsPass,fromEnv:false};
}
function aioServerView():AioServerView{
 const a=aioServer();
 return {url:a.logsUrl||a.webdavUrl.replace(/\/webdav\/*$/,''),webdavUser:a.webdavUser,webdavPassSet:!!a.webdavPass,logsUser:a.logsUser,logsPassSet:!!a.logsPass,fromEnv:a.fromEnv&&!!(a.webdavUrl||a.logsUrl)};
}
const LOGIN_NAME=/^[^\s:,]{1,128}$/;
/** The Self-host tab's AIOStreams box. A password left out keeps the one in use (saved, or from the environment); null forgets
 *  everything saved here, so the environment applies again. */
function parseAio(value:unknown):SavedAio|null{
 if(value===null)return null;
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Send the AIOStreams address and logins');
 const v=value as Record<string,unknown>,current=aioServer();
 const url=str(v.url).trim().replace(/\/+$/,'');
 // No address: logins alone can't be used, and an empty box means "use the environment".
 if(!url){if(str(v.webdavUser).trim()||str(v.logsUser).trim())throw Error('Enter the AIOStreams address, like http://aiostreams:3000');return null;}
 if(url){let u:URL;try{u=new URL(url);}catch{throw Error('Enter the AIOStreams address, like http://aiostreams:3000');}
  if((u.protocol!=='http:'&&u.protocol!=='https:')||u.username||u.password||u.search||u.hash||url.length>300)throw Error('Enter the AIOStreams address without a login, like http://aiostreams:3000');}
 const login=(user:unknown,pass:unknown,kept:string,what:string):[string,string]=>{
  const name=str(user).trim();if(!name)return ['',''];
  if(!LOGIN_NAME.test(name))throw Error(what+' user name: no spaces, commas or colons');
  if(pass!==undefined&&(typeof pass!=='string'||pass.length>512||/[\u0000-\u001f]/.test(pass)))throw Error(what+' password is not valid');
  const next=pass===undefined||pass===''?kept:pass;if(!next)throw Error('Enter the '+what+' password');return [name,next];
 };
 const [webdavUser,webdavPass]=login(v.webdavUser,v.webdavPass,current.webdavPass,'WebDAV');
 const [logsUser,logsPass]=login(v.logsUser,v.logsPass,current.logsPass,'Log');
 return {url,webdavUser,webdavPass,logsUser,logsPass};
}
/** The public addon sets SELF_HOST_FEATURES=false (2026-12-14). Self-host features are then off however the environment or
 *  the admin's Self-host tab is set: one wrong tick must not have a public server read viewers' Real-Debrid/AllDebrid
 *  files from its own address, or whole videos. Unset (the default) changes nothing. */
export function selfHostLocked():boolean{return process.env.SELF_HOST_FEATURES?.trim().toLowerCase()==='false';}
/** Self-host settings and environment variables that are set while selfHostLocked() makes them do nothing (for the startup log). */
export function lockedSelfHostSettings():string[]{
 if(!selfHostLocked())return [];
 const saved=runtimeOverrides(),on=(name:string)=>process.env[name]?.trim().toLowerCase()==='true';
 return [...(['homeServer','audioSync','audioOnly','voiceGender','aiShare'] as const).filter(name=>saved[name]===true),...['HOME_SERVER','AUDIO_SYNC','AUDIO_ONLY','VOICE_GENDER','AI_SHARE'].filter(on),...['AIOSTREAMS_WEBDAV_URL','AIOSTREAMS_LOGS_URL'].filter(name=>!!process.env[name]?.trim()),...(savedAio()?.url?['aiostreams']:[])];
}
const LOCKED_SETTINGS=new Set(['homeServer','audioSync','audioOnly','voiceGender','aiostreams','aiShare']);
/** Self-hosted servers only (2026-12-15): public AI subtitles made here are sent to the SubSyncer hub (AI_SHARE_URL, default
 *  https://subsyncer.wixct.cc) for review, and the hub's reviewed ones are read back for the title played (ai/share.ts).
 *  Off unless AI_SHARE=true or the admin's Self-host tab turns it on (the tab wins). A public server (SELF_HOST_FEATURES=false)
 *  never sends: it is the hub. */
export function aiShare():boolean{
 if(selfHostLocked())return false;
 const saved=runtimeOverrides().aiShare;
 return typeof saved==='boolean'?saved:process.env.AI_SHARE?.trim().toLowerCase()==='true';
}
/** Audio sync reads tens to hundreds of MB of a video with no subtitle track and runs a speech model on it, so it is
 *  for a self-hosted server with room for that. Off unless AUDIO_SYNC=true or the admin turns it on. */
/** Test switch (AUDIO_ONLY or the admin Self-host tab): every video is timed by its audio, even one with a subtitle track;
 *  timings stored from subtitle tracks, English reference subtitles and shared corrections are not used. Implies audio sync. */
/** A home server is on the same internet connection (same IP address) as the people who watch, so reading their
 *  Real-Debrid or AllDebrid files with their own key keeps the account on one IP address. A VPS or the public addon
 *  must leave this off: there the AIOStreams proxy is the only way. Off unless HOME_SERVER=true or the admin turns it on. */
export function homeServer():boolean{
 if(selfHostLocked())return false;
 const saved=runtimeOverrides().homeServer;
 return typeof saved==='boolean'?saved:process.env.HOME_SERVER?.trim().toLowerCase()==='true';
}
export function audioOnly():boolean{
 if(selfHostLocked())return false;
 const saved=runtimeOverrides().audioOnly;
 return typeof saved==='boolean'?saved:process.env.AUDIO_ONLY?.trim().toLowerCase()==='true';
}
/** Self-hosted servers only (2026-12-09): AI Arabic translation hears the video's whole audio once and tells the model
 *  whether each line's voice is low or high (video-sync/voice.ts). Reads the whole file, so off unless VOICE_GENDER=true or
 *  the admin's Self-host tab turns it on (2026-12-14; the tab wins); the public addon leaves it off. */
export function voiceGender():boolean{
 if(selfHostLocked())return false;
 const saved=runtimeOverrides().voiceGender;
 return typeof saved==='boolean'?saved:process.env.VOICE_GENDER?.trim().toLowerCase()==='true';
}
export function audioSync():boolean{
 if(selfHostLocked())return false;
 const saved=runtimeOverrides().audioSync;
 return audioOnly()||(typeof saved==='boolean'?saved:process.env.AUDIO_SYNC?.trim().toLowerCase()==='true');
}
/** Services AIOStreams lists (its service ids), as the admin's Self-host tab offers them. */
export const SELF_HOST_SERVICES:ReadonlyArray<{id:string;name:string;kind:'debrid'|'usenet'}>=[
 {id:'realdebrid',name:'Real-Debrid',kind:'debrid'},{id:'alldebrid',name:'AllDebrid',kind:'debrid'},{id:'premiumize',name:'Premiumize',kind:'debrid'},
 {id:'debridlink',name:'Debrid-Link',kind:'debrid'},{id:'torbox',name:'TorBox',kind:'debrid'},{id:'easydebrid',name:'EasyDebrid',kind:'debrid'},
 {id:'debrider',name:'Debrider',kind:'debrid'},{id:'offcloud',name:'Offcloud',kind:'debrid'},{id:'putio',name:'put.io',kind:'debrid'},
 {id:'pikpak',name:'PikPak',kind:'debrid'},{id:'seedr',name:'Seedr',kind:'debrid'},{id:'torrin',name:'Torrin',kind:'debrid'},{id:'qbittorrent',name:'qBittorrent',kind:'debrid'},
 {id:'easynews',name:'Easynews',kind:'usenet'},{id:'nzbdav',name:'NzbDAV',kind:'usenet'},{id:'altmount',name:'AltMount',kind:'usenet'},
 {id:'nntp',name:'NNTP',kind:'usenet'},{id:'stremthru_newz',name:'StremThru Newz',kind:'usenet'},
];
const knownServices=new Set(SELF_HOST_SERVICES.map(s=>s.id));
/** Services the admin unticked in the Self-host tab; every service is on until then. */
export function selfHostOff():string[]{
 const saved=runtimeOverrides().selfHostOff;
 return Array.isArray(saved)?saved.filter(id=>typeof id==='string'):[];
}
/** Whether this AIOStreams service's proxied rows may be opened (services not listed follow 'other'). */
export function selfHostServiceAllowed(id:string):boolean{return !selfHostOff().includes(knownServices.has(id)?id:'other');}
const envMb=(name:string,fallback:number)=>{const v=Number(process.env[name]);return Number.isFinite(v)&&v>0?Math.round(v/1024**2):fallback;};
const envGb=(name:string,fallback:number)=>{const v=Number(process.env[name]);return Number.isFinite(v)&&v>0?Math.max(1,Math.round(v/1024**3)):fallback;};
/** Audio sync limits: the admin's Self-host tab, else AUDIO_SYNC_MAX_BYTES / AUDIO_SYNC_DAILY_BYTES, else 768 MB and 20 GB. */
export const audioMaxMb=()=>runtimeLimit('audioMaxMb',Math.min(4096,Math.max(50,envMb('AUDIO_SYNC_MAX_BYTES',768))));
export const audioDailyGb=()=>runtimeLimit('audioDailyGb',Math.min(1000,envGb('AUDIO_SYNC_DAILY_BYTES',20)));
/** Persist only the settings sent; unsent values keep following their environment defaults. */
export function saveRuntimeSettings(input:unknown):RuntimeSettings{
 if(!input||typeof input!=='object'||Array.isArray(input))throw Error('Send valid settings');
 const values=input as Record<string,unknown>,next:Record<string,unknown>={...runtimeOverrides()};
 // Removed 2026-12-03 (SubSyncer never opens a debrid file from its own address): dropped from saved settings.
 delete next.selfHostDebrid;
 for(const [name,value]of Object.entries(values)){
  if(LOCKED_SETTINGS.has(name)&&selfHostLocked())throw Error('Self-host features are locked on this server (SELF_HOST_FEATURES=false)');
  if(name in ranges){const range=ranges[name as keyof typeof ranges];if(!Number.isInteger(value)||Number(value)<range[0]||Number(value)>range[1])throw Error(name+' must be between '+range[0]+' and '+range[1]);next[name]=value;}
  else if(name==='homeServer'){if(typeof value!=='boolean')throw Error('Choose whether this is a home server');next[name]=value;}
  else if(name==='audioSync'){if(typeof value!=='boolean')throw Error('Choose whether audio sync is enabled');next[name]=value;}
  else if(name==='aiShare'){if(typeof value!=='boolean')throw Error('Choose whether AI subtitles are shared');next[name]=value;}
  else if(name==='voiceGender'){if(typeof value!=='boolean')throw Error('Choose whether voice gender is enabled');next[name]=value;}
  else if(name==='audioOnly'){if(typeof value!=='boolean')throw Error('Choose whether to time by audio only');next[name]=value;}
  else if(name==='selfHostOff'){if(!Array.isArray(value)||value.some(id=>typeof id!=='string'||!(knownServices.has(id)||id==='other')))throw Error('Unknown self-hosted service');next[name]=[...new Set(value)];}
  else if(name==='aiostreams'){const aio=parseAio(value);if(aio)next[name]=aio;else delete next[name];}
  else if(name==='testingBypassEnabled'){if(typeof value!=='boolean')throw Error('Choose whether testing exemptions are enabled');next[name]=value;}
  else if(name==='disabledUsers'){if(!Array.isArray(value)||value.length>10000||value.some(id=>typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id)))throw Error('Invalid installation IDs');next[name]=[...new Set(value)];}
  else throw Error('Unknown setting: '+name);
 }
 const dir=adminStateDir();if(!dir)throw Error('Persistent admin storage is not configured');
 mkdirSync(dir,{recursive:true,mode:0o700});const file=join(dir,'settings.json'),temp=file+'.'+randomBytes(8).toString('hex')+'.tmp';
 writeFileSync(temp,JSON.stringify(next),{mode:0o600,flag:'wx'});renameSync(temp,file);saved={path:file,at:Date.now(),value:next as Partial<RuntimeSettings>};return runtimeSettings();
}
