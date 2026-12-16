import type {UserConfig} from './user-config.js';
import {INCLUDED_OPENSUBTITLES} from './included-sources.js';
import {resultFormatPresets} from './label/formats.js';
import {homeServer} from './runtime-settings.js';

/**
 * What an install is set up with, for support: which sources and services are connected and the main choices.
 * Never a key, password, token or full link: only "connected" flags and host names.
 */
export interface SupportSettings {
 language:string;resultLocale:string;resultFormat:string;maxResults?:number;
 sources:string[];addons:string[];
 sync:string[];streamAddons:string[];streamWrapper:boolean;
 ai:{enabled:boolean;provider?:string;model?:string;dialect?:string;showCard?:boolean;thinking?:string};
 secondaryLanguage?:string;dual?:string;digits?:string;options:string[];homeServer:boolean;
}
const host=(url:string)=>{try{return new URL(url).hostname.slice(0,80);}catch{return 'invalid link';}};
const set=(v:unknown)=>typeof v==='string'?v.trim().length>0:Array.isArray(v)?v.length>0:false;

export function supportSettings(c:UserConfig):SupportSettings {
 const sources:string[]=([['SubDL',c.subdlApiKey],['SubSource',c.subsourceApiKey],['Wyzie',c.wyzieApiKey],['OpenSubtitles API',c.opensubtitlesApiKey],['Titlovi',c.titloviUsername&&c.titloviPassword],['Subs.ro',c.subsroApiKey],['Jimaku',c.jimakuApiKey],['AltyaziDB',c.altyazidbApiKey]] as const).filter(([,v])=>set(v)).map(([n])=>n);
 if(c.opensubtitlesUsername&&c.opensubtitlesPassword)sources.push('OpenSubtitles login');
 const format=c.resultFormat==='full'?'full description':!c.resultFormat?'default':resultFormatPresets.find(p=>p.format===c.resultFormat)?.id??'custom';
 const options=([['hide hearing impaired',c.filterHearingImpaired],['styled subtitles as SRT',c.convertAss],['hide provider AI',c.hideProviderAi],['prefer synced',c.preferSynced],['own stream sort',c.streamOwnSort],['own stream format',c.streamOwnFormat]] as const).filter(([,v])=>v===true).map(([n])=>n);
 return {
  language:c.language,resultLocale:c.resultLocale,resultFormat:format,maxResults:c.maxResults,
  sources,addons:(c.upstreams??[]).filter(u=>!u.startsWith(INCLUDED_OPENSUBTITLES)).map(host).slice(0,12),
  sync:([['TorBox',c.torboxApiKey],['Premiumize',c.premiumizeApiKey],['Real-Debrid',c.realdebridApiKey],['AllDebrid',c.alldebridApiKey]] as const).filter(([,v])=>set(v)).map(([n])=>n),
  streamAddons:(c.streamAddons??[]).map(host).slice(0,8),streamWrapper:c.streamWrapper===true,
  ai:c.aiEnabled?{enabled:true,provider:c.aiProvider,model:typeof c.aiModel==='string'?c.aiModel.slice(0,80):undefined,...(c.aiArabicDialect?{dialect:c.aiArabicDialect}:{}),...(c.aiShowCard?{showCard:true}:{}),...(c.aiThinking?{thinking:c.aiThinking}:{})}:{enabled:false},
  ...(c.secondaryLanguage?{secondaryLanguage:c.secondaryLanguage}:{}),...(c.dualLanguage?{dual:c.dualLanguage}:{}),...(c.digits?{digits:c.digits}:{}),options,homeServer:homeServer(),
 };
}
