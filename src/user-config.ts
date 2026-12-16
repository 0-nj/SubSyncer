import {parseThinking} from './ai-thinking.js';
import { SUBTITLE_DEFAULTS } from './subtitle-defaults.js';
import {adminUserId} from './admin-id.js';
import {runtimeOverrides,homeServer} from './runtime-settings.js';
import {statSync} from 'node:fs';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { storageIndex } from './storage-index.js';
import { geminiKeys } from './ai-models.js';
import { validateAIConfig, builtinAIConfig } from './ai-config.js';
import { normalizeCompatibleBaseUrl } from './ai-compatible.js';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, unlinkSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Config } from './config.js';
import { applyUrlConfig, decodeUrlConfig, encodeUrlConfig, type UrlConfig } from './config-url.js';
import { expandLangs } from './config.js';
import { supportedLanguage } from './languages.js';
import { arabicDialect } from './arabic-dialects.js';
import { isFetchableUrl } from './net.js';
import { withIncludedAddons } from './included-sources.js';
import { resultFormatPresets } from './label/formats.js';
import { formatProblemMessage, isAioTemplate, validAioTemplate } from './label/aio-format.js';

export const RESULT_LIMITS = [2, 4, 6, 8, 10] as const;
export const DEFAULT_RESULT_LIMIT = 6;

export interface UserConfig extends UrlConfig {
 preferSynced?:boolean;resultFormat?:string;/** Drop subtitles marked SDH and strip [sounds]/speaker names (off by default). */filterHearingImpaired?:boolean;/** Styled (ASS) subtitles sent as SRT (off by default). */convertAss?:boolean;/** Second subtitle language with its own result list; unset = primary language only. */secondaryLanguage?:string;/** Dual subtitles: the language being learned (shown on top), off when unset. */dualLanguage?:string;dualLayout?:'top'|'stacked';arabicPunctuation?:boolean;arabicDiacritics?:boolean;arabicNumerals?:boolean;
 torboxApiKey?:string;premiumizeApiKey?:string;
 /** Home servers only (homeServer()): read with the viewer's own key, from the viewer's own IP address. */
 realdebridApiKey?:string;alldebridApiKey?:string;streamAddons?:string[];streamWrapper?:boolean;streamOwnSort?:boolean;streamOwnFormat?:boolean;digits?:'arabic'|'latin';hideProviderAi?:boolean;
 aiEnabled?:boolean; aiProvider?:'gemini'|'openrouter'|'compatible'; aiApiKey?:string; aiGeminiKeys?:string[]; aiOpenRouterKey?:string; /** OpenAI-compatible provider: its base URL and key. */ aiBaseUrl?:string; aiCompatibleKey?:string; aiModel?:string; aiSourceLanguage?:string; aiSharePublic?:boolean; /** Arabic installs: AI dialect country code; unset = Fusha. */aiArabicDialect?:string; /** Arabic installs: AI reads the episode first (show card); off by default. */aiShowCard?:boolean; /** AI thinking level (ai-thinking.ts); unset = off. */aiThinking?:import('./ai-thinking.js').ThinkingLevel;
 communityToken?: 'shared'; subtitlecat?: boolean;
 language: string; resultLocale: string; subdlApiKey?:string; subsourceApiKey?:string;
 wyzieApiKey?:string; titloviUsername?:string; titloviPassword?:string; subsroApiKey?:string; jimakuApiKey?:string; altyazidbApiKey?:string; opensubtitlesApiKey?:string; opensubtitlesUsername?:string; opensubtitlesPassword?:string;
}
export function validateUserConfig(raw:unknown): UserConfig {
 if(!raw || typeof raw!=='object' || Array.isArray(raw)) throw Error('Invalid configuration');
 const r=raw as Record<string,unknown>;
 const upstreams=Array.isArray(r.upstreams)?r.upstreams:[];
 if(upstreams.length>12) throw Error('Use at most 12 addon manifests');
 const safe=decodeUrlConfig(encodeUrlConfig({upstreams: upstreams.length?upstreams:['https://placeholder.invalid'], ...Object.fromEntries(['maxResults','autoShift','removeHearingImpaired','removeCredits','fixUppercase','fixOcr','fixOverlaps','demoteForced','dropMismatches','verify','relabel'].map(k=>[k,r[k]]))}));
 if(!safe || (upstreams.length && safe.upstreams.length!==upstreams.length)) throw Error('Use public HTTP or HTTPS manifest URLs');
 safe.upstreams=withIncludedAddons(upstreams.length?safe.upstreams:[]);
 if(r.maxResults!==undefined && !RESULT_LIMITS.includes(r.maxResults as typeof RESULT_LIMITS[number])) throw Error('Maximum results must be 2, 4, 6, 8 or 10');
 safe.maxResults=safe.maxResults??DEFAULT_RESULT_LIMIT;
 // One subtitle language per install (Arabic when none is saved); the AI translates into it.
 if(r.language!==undefined&&r.language!==''&&!supportedLanguage(r.language)) throw Error('Invalid subtitle language');
 const language=supportedLanguage(r.language)??'ar';
 // Result descriptions: English, or the install's own subtitle language.
 const c:UserConfig={...safe,...SUBTITLE_DEFAULTS,language,resultLocale:language!=='en'&&(r.resultLocale===language||r.resultLocale===undefined&&language==='ar')?language:'en'};
 if(r.communityToken!==undefined && r.communityToken!=='' && r.communityToken!=='shared') throw Error('Invalid community token');
 if(r.subtitlecat!==undefined && typeof r.subtitlecat!=='boolean') throw Error('Invalid Subtitle Cat setting');
 c.communityToken='shared';
 c.subtitlecat=true;
 for(const key of ['subdlApiKey','subsourceApiKey','wyzieApiKey','opensubtitlesApiKey','opensubtitlesUsername','opensubtitlesPassword','torboxApiKey','premiumizeApiKey','titloviUsername','titloviPassword','subsroApiKey','jimakuApiKey','altyazidbApiKey'] as const) {
  if(r[key]!==undefined && typeof r[key]!=='string') throw Error('Invalid credential');
  if(typeof r[key]==='string' && r[key]) {if((r[key] as string).length>512 || /[\r\n\x00]/.test(r[key] as string)) throw Error('Invalid credential'); const value=(r[key] as string).trim();if(value) c[key]=value;}
 }
 // Real-Debrid and AllDebrid keys are kept only on a home server (one IP address); anywhere else they are dropped.
 for(const key of ['realdebridApiKey','alldebridApiKey'] as const){
  if(r[key]!==undefined && typeof r[key]!=='string') throw Error('Invalid credential');
  const value=typeof r[key]==='string'?(r[key] as string).trim():'';
  if(value&&(value.length>512||/[\r\n\x00]/.test(value)))throw Error('Invalid credential');
  if(value&&homeServer())c[key]=value;
 }
 if(!!c.titloviUsername!==!!c.titloviPassword) throw Error('Enter both Titlovi.com username and password');
 if(c.opensubtitlesApiKey || c.opensubtitlesUsername || c.opensubtitlesPassword) {
  if(!c.opensubtitlesApiKey) throw Error('OpenSubtitles login also requires an API key');
  if(!c.opensubtitlesUsername || !c.opensubtitlesPassword) throw Error('Enter both OpenSubtitles username and password');
 }
 const streams=r.streamAddons ?? [];
 if(!Array.isArray(streams)||streams.length>3||streams.some(u=>typeof u!=='string'||u.length>6000||!isFetchableUrl(u)||!u.endsWith('/manifest.json')))throw Error('Use at most 3 public streaming addon manifest URLs');
 c.streamAddons=[...new Set(streams as string[])];
 if(r.streamWrapper!==undefined&&typeof r.streamWrapper!=='boolean')throw Error('Invalid stream wrapper setting');
 c.streamWrapper=r.streamWrapper===true;
 if(c.streamWrapper&&!c.streamAddons.length)throw Error('Add a streaming addon manifest to show streams through SubSyncer');
 for(const key of ['streamOwnSort','streamOwnFormat','hideProviderAi','filterHearingImpaired','convertAss'] as const){if(r[key]!==undefined&&typeof r[key]!=='boolean')throw Error('Invalid setting');if(r[key]===true)c[key]=true;}
 // Secondary language: another supported language than the primary; empty = none.
 if(r.secondaryLanguage!==undefined&&r.secondaryLanguage!==''){const second=supportedLanguage(r.secondaryLanguage);if(!second)throw Error('Invalid secondary language');if(second===language)throw Error('Pick a secondary language other than the primary language');c.secondaryLanguage=second;}
 // Dual subtitles: another supported language than the install's own; the layout only matters with a language.
 if(r.dualLanguage!==undefined&&r.dualLanguage!==''){const dual=supportedLanguage(r.dualLanguage);if(!dual)throw Error('Invalid dual subtitle language');if(dual===language)throw Error('Pick a dual subtitle language other than the subtitle language');c.dualLanguage=dual;}
 if(r.dualLayout!==undefined&&r.dualLayout!=='top'&&r.dualLayout!=='stacked')throw Error('Invalid dual subtitle layout');
 if(c.dualLanguage)c.dualLayout=r.dualLayout==='stacked'?'stacked':'top';
 if(r.digits!==undefined&&r.digits!=='arabic'&&r.digits!=='latin')throw Error('Invalid numbers setting');
 if(r.digits==='latin'||r.digits==='arabic')c.digits=r.digits;
 if(r.aiGeminiKeys!==undefined)c.aiGeminiKeys=geminiKeys(r.aiGeminiKeys);
 if(r.aiOpenRouterKey!==undefined){if(typeof r.aiOpenRouterKey!=='string'||r.aiOpenRouterKey.length>512||/[\r\n\x00]/.test(r.aiOpenRouterKey))throw Error('Invalid AI credential');c.aiOpenRouterKey=r.aiOpenRouterKey.trim();}
 if(r.aiCompatibleKey!==undefined){if(typeof r.aiCompatibleKey!=='string'||r.aiCompatibleKey.length>512||/[\r\n\x00]/.test(r.aiCompatibleKey))throw Error('Invalid AI credential');c.aiCompatibleKey=r.aiCompatibleKey.trim();}
 // The link is kept while another provider is picked, so switching back finds it; a broken one is only refused when in use.
 if(typeof r.aiBaseUrl==='string'&&r.aiBaseUrl.trim()){try{c.aiBaseUrl=normalizeCompatibleBaseUrl(r.aiBaseUrl);}catch(error){if(r.aiEnabled===true&&r.aiProvider==='compatible')throw error;}}
 for(const key of ['arabicPunctuation','arabicDiacritics','arabicNumerals'] as const){if(r[key]!==undefined&&typeof r[key]!=='boolean')throw Error('Invalid formatting setting');if(r[key]!==undefined)c[key]=r[key] as boolean;}
 c.arabicPunctuation=true;c.arabicDiacritics=true;c.arabicNumerals=true;
 if(r.resultFormat==='full')c.resultFormat='full';// Full description, chosen on purpose
 else if(typeof r.resultFormat==='string'&&isAioTemplate(r.resultFormat)){
  // AIOStreams-style template: up to 1,000 characters, known variables only, braces that close.
  const format=r.resultFormat.trim();
  if(!validAioTemplate(format))throw Error(formatProblemMessage(format)??'Use a valid formatter template (subtitle.* variables, at most 1,000 characters)');
  c.resultFormat=format;
 }
 else if(r.resultFormat!==undefined){
  if(typeof r.resultFormat!=='string'||r.resultFormat.length>300||/[\r\n\x00-\x1f\x7f]/.test(r.resultFormat))throw Error('Use a result format of at most 300 characters on one line');
  const format=r.resultFormat.trim();
  if(format && (/[{}]/.test(format.replace(/\{(?:rank|language|title|filename|source|quality|sync|percent)\}/g,'')) || !/\{(?:rank|language|title|filename|source|quality|sync|percent)\}/.test(format)))throw Error(formatProblemMessage(format)??'Use supported result format fields');
  if(format)c.resultFormat=format;
 }
 if(r.preferSynced!==undefined&&typeof r.preferSynced!=='boolean')throw Error('Invalid synced subtitles setting');
 c.preferSynced=r.preferSynced===true;
 const ai=validateAIConfig({...r,arabicPunctuation:true,arabicDiacritics:true,arabicNumerals:true},language);
 if(ai?.provider==='gemini')c.aiGeminiKeys=ai.apiKeys??[ai.apiKey];
 if(ai?.provider==='openrouter')c.aiOpenRouterKey=ai.apiKey;
 if(ai?.provider==='compatible'){c.aiCompatibleKey=ai.apiKey;c.aiBaseUrl=ai.baseUrl;}
 if(ai?.dialect)c.aiArabicDialect=ai.dialect;
 const thinking=parseThinking(r.aiThinking);if(thinking)c.aiThinking=thinking;
 if(r.aiShowCard!==undefined&&typeof r.aiShowCard!=='boolean')throw Error('Invalid AI setting');
 if(language==='ar'&&r.aiShowCard===true)c.aiShowCard=true;
 else if(!ai&&language==='ar'&&arabicDialect(r.aiArabicDialect))c.aiArabicDialect=arabicDialect(r.aiArabicDialect)!.code;
 if(ai) Object.assign(c,{aiEnabled:true,aiProvider:ai.provider,aiApiKey:ai.apiKey,aiModel:ai.model,aiSourceLanguage:ai.sourceLanguage,aiSharePublic:ai.sharePublic});
 else {
  c.aiEnabled=false;
  if(r.aiProvider==='gemini'||r.aiProvider==='openrouter'||r.aiProvider==='compatible')c.aiProvider=r.aiProvider;
  if(typeof r.aiModel==='string'&&r.aiModel.length<=160&&/^[\w./:-]*$/.test(r.aiModel))c.aiModel=r.aiModel;
 }
 return c;
}
/** Placeholder the setup API returns instead of a stored credential. Sending it back keeps the stored value. */
export const SECRET_MASK='__subsyncer_saved_secret__';
const SECRET_FIELDS=['subdlApiKey','subsourceApiKey','wyzieApiKey','titloviUsername','titloviPassword','subsroApiKey','jimakuApiKey','altyazidbApiKey','opensubtitlesApiKey','opensubtitlesUsername','opensubtitlesPassword','torboxApiKey','premiumizeApiKey','realdebridApiKey','alldebridApiKey','aiApiKey','aiOpenRouterKey','aiCompatibleKey'] as const;
const SECRET_LISTS=['aiGeminiKeys'] as const,URL_LISTS=['upstreams','streamAddons'] as const;
/** Addon URLs often carry credentials in their path or query; only a bare /manifest.json is safe to show. */
const privateUrl=(value:string)=>{try{const u=new URL(value);return !/^\/?(?:manifest\.json)?$/.test(u.pathname)||!!u.search||!!u.hash||!!u.username;}catch{return true;}};
const maskedUrl=(value:string,index:number)=>{try{return new URL(value).origin+'/'+SECRET_MASK+index+'/manifest.json';}catch{return SECRET_MASK+index;}};
/** The saved configuration with every credential replaced by a placeholder. */
export function maskUserConfig(c:UserConfig):UserConfig&{savedSecrets:string[]} {
 const out:Record<string,unknown>={...c},saved:string[]=[];
 for(const key of SECRET_FIELDS)if(typeof c[key]==='string'&&c[key]){out[key]=SECRET_MASK;saved.push(key);}
 for(const key of SECRET_LISTS){const list=c[key];if(Array.isArray(list)&&list.length){out[key]=list.map((_,i)=>SECRET_MASK+i);saved.push(key);}}
 for(const key of URL_LISTS){const list=c[key];if(Array.isArray(list))out[key]=list.map((u,i)=>privateUrl(u)?maskedUrl(u,i):u);}
 return {...out,savedSecrets:saved} as UserConfig&{savedSecrets:string[]};
}
/** Replace placeholders in a submitted configuration with the stored values; a placeholder without a stored value is an error. */
export function unmaskUserConfig(raw:Record<string,unknown>,previous:UserConfig|null):Record<string,unknown> {
 const out={...raw},stored=(previous??{}) as unknown as Record<string,unknown>,missing=()=>{throw Error('A saved credential is no longer available. Enter it again.');};
 const listItem=(key:string,value:unknown)=>{
  if(typeof value!=='string'||!value.includes(SECRET_MASK))return value;
  const index=Number(/__subsyncer_saved_secret__(\d+)/.exec(value)?.[1]),list=stored[key];
  const original=Array.isArray(list)&&Number.isInteger(index)?list[index]:undefined;if(typeof original!=='string')return missing();
  if(URL_LISTS.includes(key as typeof URL_LISTS[number])){try{if(new URL(value).origin!==new URL(original).origin)return missing();}catch{return missing();}}
  return original;
 };
 for(const key of SECRET_FIELDS){
  // A saved key placeholder on the OpenAI-compatible provider only ever stands for the saved compatible key: another
  // provider's key is never sent to a link the user just typed.
  if(out[key]===SECRET_MASK&&key==='aiApiKey'&&out.aiProvider==='compatible')out[key]=typeof stored.aiCompatibleKey==='string'&&stored.aiCompatibleKey?stored.aiCompatibleKey:stored.aiProvider==='compatible'&&typeof stored.aiApiKey==='string'?stored.aiApiKey:missing();
  else if(out[key]===SECRET_MASK)out[key]=typeof stored[key]==='string'?stored[key]:key==='aiApiKey'&&typeof stored.aiOpenRouterKey==='string'?stored.aiOpenRouterKey:missing();
  // The setup page's active AI key field mirrors an indexed Gemini key placeholder.
  else if(key==='aiApiKey'&&typeof out[key]==='string'&&(out[key] as string).startsWith(SECRET_MASK))out[key]=listItem('aiGeminiKeys',out[key]);
 }
 for(const key of [...SECRET_LISTS,...URL_LISTS])if(Array.isArray(out[key]))out[key]=(out[key] as unknown[]).map(v=>listItem(key,v));
 return out;
}
/** No saved format (new installs, and old ones on the former Full-description default) = Compact in the description
 *  language; 'full' = Full description picked on purpose; any other saved format stays as it is. */
const resultFormatOf=(c:UserConfig)=>c.resultFormat==='full'?undefined:c.resultFormat||resultFormatPresets.find(p=>p.id===(c.resultLocale==='ar'?'arabic-compact':'compact'))!.format;
/** AI output follows the install's digit choice. */
const withDigits=(ai:Config['ai'],digits:UserConfig['digits'])=>ai&&digits==='latin'?{...ai,arabic:{...ai.arabic,numerals:false,latinDigits:true}}:ai;
/** The install's subtitle language: saved installs before the language choice are Arabic. */
export const installLanguage=(c:Pick<UserConfig,'language'>)=>supportedLanguage(c.language)??'ar';
/** A saved AI setting that is no longer allowed here (a local AI link after "Home server" was turned off) turns AI off
 *  for the install instead of breaking every request; saving setup again shows the reason. */
function savedAIConfig(c:UserConfig){try{return validateAIConfig({...c,arabicPunctuation:true,arabicDiacritics:true,arabicNumerals:true} as unknown as Record<string,unknown>,installLanguage(c));}catch{return undefined;}}
export function applyUserConfig(base:Config,c:UserConfig):Config {
 return {...applyUrlConfig(base,{...c,upstreams:withIncludedAddons(c.upstreams)}),...SUBTITLE_DEFAULTS,ai:withDigits(savedAIConfig(c)??builtinAIConfig(installLanguage(c)),c.digits),langPref:expandLangs([installLanguage(c)]),dropOtherLangs:true,resultLocale:c.resultLocale,
  maxResults:RESULT_LIMITS.includes(c.maxResults as typeof RESULT_LIMITS[number])?c.maxResults!:DEFAULT_RESULT_LIMIT,
  // The "show synced subtitles when available" filter was removed from setup; saved choices no longer hide results.
  preferSynced:false,resultFormat:resultFormatOf(c),arabic:{punctuation:true,diacritics:true,...(c.digits==='latin'?{numerals:false,latinDigits:true}:{numerals:true})},digits:c.digits,hideProviderAi:c.hideProviderAi===true,removeHearingImpaired:c.filterHearingImpaired===true,convertAss:c.convertAss===true,...(c.secondaryLanguage&&supportedLanguage(c.secondaryLanguage)&&supportedLanguage(c.secondaryLanguage)!==installLanguage(c)?{secondaryLanguage:supportedLanguage(c.secondaryLanguage)}:{}),...(c.dualLanguage&&supportedLanguage(c.dualLanguage)&&supportedLanguage(c.dualLanguage)!==installLanguage(c)?{dualLanguage:supportedLanguage(c.dualLanguage),dualLayout:c.dualLayout==='stacked'?'stacked' as const:'top' as const}:{}),torboxApiKey:c.torboxApiKey,premiumizeApiKey:c.premiumizeApiKey,...(homeServer()?{realdebridApiKey:c.realdebridApiKey,alldebridApiKey:c.alldebridApiKey}:{}),streamAddons:c.streamAddons??[],streamWrapper:c.streamWrapper===true,streamOwnSort:c.streamOwnSort===true,streamOwnFormat:c.streamOwnFormat===true,
  communityToken:'shared',subtitlecat:true,subdlApiKey:c.subdlApiKey,subsourceApiKey:c.subsourceApiKey,wyzieApiKey:c.wyzieApiKey,titloviUsername:c.titloviUsername,titloviPassword:c.titloviPassword,subsroApiKey:c.subsroApiKey,jimakuApiKey:c.jimakuApiKey,altyazidbApiKey:c.altyazidbApiKey,
  opensubtitlesApiKey:c.opensubtitlesApiKey,opensubtitlesUsername:c.opensubtitlesUsername,opensubtitlesPassword:c.opensubtitlesPassword};
}
export const INSTALL_CAP=10000;
const DAY=86400000,NEVER_USED_MS=30*DAY,IDLE_MS=365*DAY;
const usageKey=(token:string)=>createHash('sha256').update('install-usage:'+token).digest('hex');
/** Opaque install tokens; AES-GCM encrypted credentials survive container restarts. */
export class UserConfigStore {
 private key:Buffer; private dir:string; private usage?:DatabaseSync; private touched=new Map<string,string>(); private warnedAt=0;
 /** Usage tracking lives beside the configured CONFIG_DIR (never inside it); other directories opt in with `usageDir`. */
 constructor(dir:string,usageDir:string|undefined=process.env.CONFIG_DIR&&resolve(process.env.CONFIG_DIR)===resolve(dir)?join(dir,'..','install-usage'):undefined) {
  this.dir=dir; mkdirSync(dir,{recursive:true,mode:0o700});
  const file=join(dir,'encryption.key');
  if(!existsSync(file)) writeFileSync(file,randomBytes(32),{mode:0o600,flag:'wx'});
  this.key=readFileSync(file); if(this.key.length!==32) throw Error('Invalid configuration encryption key');
  if(usageDir)try{this.usage=storageIndex(usageDir,'installs');this.usage.exec('CREATE TABLE IF NOT EXISTS installs (id TEXT PRIMARY KEY, created INTEGER NOT NULL, last_used INTEGER)');}catch{this.usage=undefined;}
 }
 private tokens(){return readdirSync(this.dir).filter(f=>/^[\w-]{32}\.json$/.test(f)).map(f=>f.slice(0,-5));}
 count(){return this.tokens().length;}
 capacity(){const used=this.count();return {used,cap:INSTALL_CAP,warning:used>=INSTALL_CAP*0.9};}
 save(c:UserConfig,existingToken?:string):string {
  if(existingToken&&!this.get(existingToken))throw Error('Configuration not found');
  if(!existingToken){const used=this.count();if(used>=INSTALL_CAP) throw Error('Configuration storage is full');
   if(used>=INSTALL_CAP*0.9&&Date.now()-this.warnedAt>3600000){this.warnedAt=Date.now();console.warn(JSON.stringify({event:'install_capacity_warning',used,cap:INSTALL_CAP}));}}
  const token=existingToken??randomBytes(24).toString('base64url'); const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',this.key,iv);
  const encrypted=Buffer.concat([cipher.update(JSON.stringify(c),'utf8'),cipher.final()]);
  const target=join(this.dir,token+'.json');
  writeFileSync(target+'.tmp',Buffer.concat([iv,cipher.getAuthTag(),encrypted]),{mode:0o600});renameSync(target+'.tmp',target);
  if(!existingToken)try{this.usage?.prepare('INSERT OR IGNORE INTO installs (id, created, last_used) VALUES (?, ?, NULL)').run(usageKey(token),Date.now());}catch{}
  return token;
 }
 /** Record use at most once per UTC hour per installation (hourly so "active in 24 hours" is right). */
 touch(token:string,now=Date.now()){
  if(!this.usage||!/^[A-Za-z0-9_-]{32}$/.test(token))return;const day=new Date(now).toISOString().slice(0,13);if(this.touched.get(token)===day)return;
  this.touched.delete(token);this.touched.set(token,day);while(this.touched.size>20000)this.touched.delete(this.touched.keys().next().value!);
  try{this.usage.prepare('INSERT INTO installs (id, created, last_used) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET last_used = excluded.last_used').run(usageKey(token),now,now);}catch{}
 }
 /** Remove installs unused within 30 days of creation or for 365 days (older installs start at the first sweep). */
 expireUnused(now=Date.now()):string[] {
  if(!this.usage)return [];const removed:string[]=[];
  const get=this.usage.prepare('SELECT created, last_used FROM installs WHERE id = ?'),insert=this.usage.prepare('INSERT OR IGNORE INTO installs (id, created, last_used) VALUES (?, ?, ?)');
  for(const token of this.tokens()){
   const id=usageKey(token),row=get.get(id) as {created:number;last_used:number|null}|undefined;
   if(!row){insert.run(id,now,now);continue;}
   if(row.last_used===null?now-row.created>NEVER_USED_MS:now-row.last_used>IDLE_MS){if(this.delete(token))removed.push(token);}
  }
  return removed;
 }
 /** Install counts for the admin overview: saved installs, used in the last day / 7 / 30 days, new in the last day / 7 days.
  *  Installs saved before usage tracking got their created time at the first expiry sweep. Null without the usage store. */
 usageStats(now=Date.now()):{installs:number;active24h:number;active7d:number;active30d:number;new24h:number;new7d:number;neverUsed:number}|null {
  if(!this.usage)return null;
  try{
   const row=this.usage.prepare(`SELECT COUNT(*) AS installs,
     SUM(last_used >= ?) AS active24h, SUM(last_used >= ?) AS active7d, SUM(last_used >= ?) AS active30d,
     SUM(created >= ?) AS new24h, SUM(created >= ?) AS new7d, SUM(last_used IS NULL) AS neverUsed FROM installs`)
    .get(now-DAY,now-7*DAY,now-30*DAY,now-DAY,now-7*DAY) as Record<string,number|null>;
   const n=(k:string)=>Number(row[k]??0);
   return{installs:n('installs'),active24h:n('active24h'),active7d:n('active7d'),active30d:n('active30d'),new24h:n('new24h'),new7d:n('new7d'),neverUsed:n('neverUsed')};
  }catch{return null;}
 }
 adminUsers(){return this.tokens().map(token=>{
  const config=this.read(token),id=adminUserId(token),createdAt=statSync(join(this.dir,token+'.json')).birthtimeMs;
  return{id,createdAt,disabled:(runtimeOverrides().disabledUsers??[]).includes(id),providers:config?Object.entries({SubDL:!!config.subdlApiKey,SubSource:!!config.subsourceApiKey,Wyzie:!!config.wyzieApiKey,OpenSubtitles:!!config.opensubtitlesApiKey,TorBox:!!config.torboxApiKey,Premiumize:!!config.premiumizeApiKey,'Real-Debrid':!!config.realdebridApiKey,AllDebrid:!!config.alldebridApiKey,Titlovi:!!config.titloviUsername,'Subs.ro':!!config.subsroApiKey,Jimaku:!!config.jimakuApiKey,AltyaziDB:!!config.altyazidbApiKey,AI:!!config.aiEnabled}).filter(([,enabled])=>enabled).map(([name])=>name):[]};
 });}
 adminCredentials(){const values:string[]=[];for(const token of this.tokens()){const config=this.read(token);if(!config)continue;for(const [name,value]of Object.entries(config))if(/key|password|token|upstreams|streamAddons/i.test(name)){if(typeof value==='string')values.push(value);else if(Array.isArray(value))values.push(...value.filter((v):v is string=>typeof v==='string'));}}return values.filter(v=>v.length>=4);}
 /** Cheap existence check that skips decryption (disabled installs count as missing). */
 exists(token:string):boolean {if(!/^[A-Za-z0-9_-]{32}$/.test(token))return false;if((runtimeOverrides().disabledUsers??[]).includes(adminUserId(token)))return false;return existsSync(join(this.dir,token+'.json'));}
 get(token:string):UserConfig|null {if((runtimeOverrides().disabledUsers??[]).includes(adminUserId(token)))return null;return this.read(token);}
 private read(token:string):UserConfig|null {
  if(!/^[A-Za-z0-9_-]{32}$/.test(token)) return null;
  try {const b=readFileSync(join(this.dir,token+'.json')); const d=createDecipheriv('aes-256-gcm',this.key,b.subarray(0,12));d.setAuthTag(b.subarray(12,28));return JSON.parse(Buffer.concat([d.update(b.subarray(28)),d.final()]).toString());}catch{return null;}
 }
 delete(token:string):boolean {if(!/^[A-Za-z0-9_-]{32}$/.test(token)) return false;try{unlinkSync(join(this.dir,token+'.json'));}catch{return false;}try{this.usage?.prepare('DELETE FROM installs WHERE id = ?').run(usageKey(token));}catch{}this.touched.delete(token);return true;}
}
