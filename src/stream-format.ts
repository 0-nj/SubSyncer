/**
 * Stream rows in the layout of the "English" AIOStreams formatter,
 * with one change: the subtitle part of the language line is SubSyncer's own Arabic answer for that file:
 *   🇸🇦 100%  the file carries an Arabic subtitle track
 *   🇸🇦 1-99% best external Arabic subtitle, scored against this file's release name (never 100)
 *   🇸🇦 ✗     neither
 * AIOStreams sends its parsed file data (streamData) to callers whose User-Agent starts with "AIO"; other
 * addons are read from their file name, behaviorHints and text.
 */
import {mapPaced} from './breathe.js';
import {parseRelease} from './parse/release.js';
import {episodeMatch} from './score/score.js';
import {canonicalLanguage,languageAliases} from './languages.js';
import type {ParsedRelease,RawSubtitle} from './types.js';

const ZWJ='‍';

export interface StreamFacts {
 filename?:string;size?:number;folderSize?:number;duration?:number;library?:boolean;type?:string;cached?:boolean;
 service?:string;addon?:string;proxied?:boolean;private?:boolean;indexer?:string;seeders?:number;age?:string;message?:string;
 resolution?:string;quality?:string;encode?:string;visualTags:string[];audioTags:string[];audioChannels:string[];
 languages:string[];subtitles:string[];subtitleTracks:string[];releaseGroup?:string;title?:string;year?:string;
 seasons?:number[];episodes?:number[];seasonPack?:boolean;upscaled?:boolean;network?:string;seadex?:boolean;seadexBest?:boolean;
 /** AIOStreams' parsed episode name and country tag (title matching). */
 episodeTitle?:string;country?:string;
 /** From the stream ranking (stream-rank.ts): score share 0–100 and the names of the expressions that chose it. */
 nSeScore?:number;rseMatched?:string[];
}
export interface TitleFacts {title?:string;year?:string|number;runtime?:number;isAnime?:boolean;originalLanguage?:string}

const SERVICES:Record<string,string>={realdebrid:'RD',alldebrid:'AD',premiumize:'PM',debridlink:'DL',torbox:'TB',stremio_nntp:'SN',nzbdav:'ND',aiostreams:'AIO',altmount:'AM',offcloud:'OC',putio:'P.IO',easynews:'EN',easydebrid:'ED',debrider:'DR',pikpak:'PKP',seedr:'SDR',stremthru_newz:'ST',torrin:'TR'};
const SHORT_NAMES=new Set(Object.values(SERVICES));
const str=(v:unknown)=>typeof v==='string'&&v.trim()?v.trim().slice(0,300):undefined;
const num=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)&&v>0?v:undefined;
const list=(v:unknown)=>Array.isArray(v)?v.filter((x):x is string=>typeof x==='string'&&!!x.trim()).slice(0,20):[];
const nums=(v:unknown)=>Array.isArray(v)?v.filter((x):x is number=>Number.isSafeInteger(x)).slice(0,50):undefined;

function fromName(name:string):Pick<StreamFacts,'resolution'|'quality'|'encode'|'visualTags'|'audioTags'|'audioChannels'|'upscaled'> {
 const n=' '+name.replace(/[._]/g,' ')+' ';
 const res=/\b(2160|1440|1080|720|576|480|360)p\b/i.exec(n)?.[1]??(/\b(?:4k|uhd)\b/i.test(n)?'2160':undefined);
 const quality=/\bremux\b/i.test(n)?'BluRay REMUX':/\b(?:blu-?ray|bdrip|brrip|bd(?:25|50)?)\b/i.test(n)?'BluRay':/\bweb-?dl\b/i.test(n)?'WEB-DL':/\bweb-?rip\b/i.test(n)?'WEBRip':/\bweb\b/i.test(n)?'WEB-DL':/\bhc\b.*\bhd-?rip\b/i.test(n)?'HC HD-Rip':/\bhd-?rip\b/i.test(n)?'HDRip':/\bdvd-?rip\b/i.test(n)?'DVDRip':/\bhdtv\b/i.test(n)?'HDTV':/\b(?:hd)?cam(?:rip)?\b/i.test(n)?'CAM':/\b(?:hd)?ts\b|\btelesync\b/i.test(n)?'TS':undefined;
 const encode=/\bav1\b/i.test(n)?'AV1':/\b(?:hevc|[hx] ?265)\b/i.test(n)?'HEVC':/\b(?:avc|[hx] ?264)\b/i.test(n)?'AVC':/\bxvid\b/i.test(n)?'XviD':/\bdivx\b/i.test(n)?'DivX':undefined;
 const visual:string[]=[];
 if(/\bhdr10(?:\+|plus)/i.test(n))visual.push('HDR10+');else if(/\bhdr10\b/i.test(n))visual.push('HDR10');else if(/\bhdr\b/i.test(n))visual.push('HDR');
 if(/\b(?:dv|dovi|dolby ?vision)\b/i.test(n))visual.push('DV');
 if(/\bhlg\b/i.test(n))visual.push('HLG');
 if(/\b10 ?bit\b/i.test(n))visual.push('10bit');
 if(/\bimax\b/i.test(n))visual.push('IMAX');
 if(/\b3d\b/i.test(n))visual.push('3D');
 const audio:string[]=[];
 if(/\batmos\b/i.test(n))audio.push('Atmos');
 if(/\btrue-?hd\b/i.test(n))audio.push('TrueHD');
 if(/\bdts[ -]?x\b/i.test(n))audio.push('DTS:X');else if(/\bdts[ -]?hd[ -]?ma\b/i.test(n))audio.push('DTS-HD MA');else if(/\bdts[ -]?hd\b/i.test(n))audio.push('DTS-HD');else if(/\bdts\b/i.test(n))audio.push('DTS');
 if(/\b(?:ddp|dd\+|e-?ac-?3|eac3)/i.test(n))audio.push('DD+');else if(/\b(?:dd|ac-?3)(?:\b|[0-9])/i.test(n))audio.push('DD');
 if(/\bflac\b/i.test(n))audio.push('FLAC');
 if(/\bopus\b/i.test(n))audio.push('OPUS');
 if(/\baac\b/i.test(n))audio.push('AAC');
 const ch=/(?:\b|[a-z+])([257])[ .]([01])\b/i.exec(n);
 return {resolution:res?res+'p':undefined,quality,encode,visualTags:visual,audioTags:audio,audioChannels:ch?[ch[1]+'.'+ch[2]]:[],upscaled:/\bai[ -]?(?:enhanced|upscale)/i.test(n)};
}

/** Every field the formatter reads, from AIOStreams' streamData when present, else from the stream itself. */
export async function streamFacts(raw:any):Promise<StreamFacts> {
 const data=raw?.streamData&&typeof raw.streamData==='object'?raw.streamData:undefined,file=data?.parsedFile&&typeof data.parsedFile==='object'?data.parsedFile:undefined;
 const hints=raw?.behaviorHints??{};
 const text=[str(raw?.name),str(raw?.title),typeof raw?.description==='string'?raw.description.slice(0,2000):undefined].filter(Boolean).join('\n');
 let filename=str(data?.filename)??str(hints.filename);
 if(!filename)try{const last=decodeURIComponent(new URL(raw.url).pathname.split('/').at(-1)??'');if(/\.(?:mkv|mp4|m4v|webm|avi|ts)$/i.test(last))filename=last;}catch{}
 const service=str(data?.service?.id)?.toLowerCase();
 const tracks=Array.isArray(file?.subtitleTracks)?file.subtitleTracks.flatMap((t:any)=>[str(t?.lang),str(t?.title)].filter((x):x is string=>!!x)).slice(0,40):[];
 if(file){
  return {filename,size:num(data.size)??num(hints.videoSize),folderSize:num(data.folderSize),duration:num(data.duration),library:data.library===true,type:str(data.type),
   cached:typeof data.service?.cached==='boolean'?data.service.cached:undefined,service:service?SERVICES[service]:undefined,addon:str(data.addon),proxied:data.proxied===true,
   private:data.torrent?.private===true,indexer:str(data.indexer),seeders:num(data.torrent?.seeders),age:typeof data.age==='number'?formatAge(data.age):undefined,message:str(data.message),
   resolution:str(file.resolution),quality:str(file.quality),encode:str(file.encode),visualTags:list(file.visualTags),audioTags:list(file.audioTags),audioChannels:list(file.audioChannels),
   languages:list(file.languages),subtitles:list(file.subtitles),subtitleTracks:tracks,releaseGroup:str(file.releaseGroup),title:str(file.title),year:file.year!=null?String(file.year).slice(0,8):undefined,
   seasons:nums(file.seasons),episodes:nums(file.episodes),seasonPack:file.seasonPack===true,upscaled:file.upscaled===true,network:str(file.network),episodeTitle:str(file.episodeTitle),country:str(file.country),seadex:data.seadex?.isSeadex===true,seadexBest:data.seadex?.isBest===true};
 }
 // Not AIOStreams: the file name (else the stream text) and the usual debrid tags in the addon's name.
 // Torrentio-style rows put the release name on the first line of title/description.
 const release=filename??String(raw?.description??raw?.title??'').split(/\r?\n/).map(l=>l.trim().replace(/^[📁📄🎬]\s*/u,'')).find(l=>/[._ ](?:\d{3,4}p|s\d{1,2}e\d{1,3}|(?:19|20)\d{2})(?:[._ \-]|$)/i.test(l))?.slice(0,300);
 const parsed=await parseRelease(release??'');
 const tags=fromName((release??'')+' '+text);
 const sized=/💾\s*([\d.]+)\s*(TB|GB|MB)\b/iu.exec(text);
 const tag=/\[?\b(RD|AD|PM|DL|TB|OC|ED|PKP|DR|P\.IO|SDR|EN)\b[+⚡]?\]?/.exec(str(raw?.name)??'');
 const p2p=!raw?.url&&raw?.infoHash;
 const languages=[...new Set([...text.matchAll(/🇬🇧|🇺🇸|🇸🇦|🇯🇵|🇫🇷|🇪🇸|🇩🇪|🇮🇹|🇹🇷|🇮🇳|🇰🇷|🇨🇳|🇷🇺|🇵🇹|🇧🇷/gu)].map(m=>FLAG_LANG[m[0]]!))];
 const seeders=/👤\s*(\d+)/u.exec(text)?.[1];
 return {filename:filename??release,size:num(hints.videoSize)??(sized?Math.round(Number(sized[1])*{TB:1e12,GB:1e9,MB:1e6}[sized[2]!.toUpperCase() as 'TB'|'GB'|'MB']):undefined),type:p2p?'p2p':tag?'debrid':raw?.url?'http':undefined,
  cached:tag?/⚡|\+\]|\+$|\[\w+\+\]/u.test(raw.name)?true:/download|⏳/i.test(raw.name)?false:undefined:undefined,
  service:tag&&SHORT_NAMES.has(tag[1]!)?tag[1]:undefined,addon:addonFromName(str(raw?.name)),seeders:seeders?Number(seeders):undefined,...tags,
  languages,subtitles:[],subtitleTracks:[],releaseGroup:parsed.group?parsed.group.toUpperCase()===parsed.group?parsed.group:originalCase(release??text,parsed.group):undefined,
  title:parsed.title,year:parsed.year?String(parsed.year):undefined,
  seasons:parsed.season!==undefined?[parsed.season]:undefined,// a range (E01-E05) lists every episode in it, as AIOStreams' episodes do
  episodes:parsed.episode!==undefined?Array.from({length:parsed.episodeEnd&&parsed.episodeEnd>parsed.episode&&parsed.episodeEnd-parsed.episode<200?parsed.episodeEnd-parsed.episode+1:1},(_,k)=>parsed.episode!+k):undefined,
  seasonPack:parsed.season!==undefined&&parsed.episode===undefined};
}
const FLAG_LANG:Record<string,string>={'🇬🇧':'English','🇺🇸':'English','🇸🇦':'Arabic','🇯🇵':'Japanese','🇫🇷':'French','🇪🇸':'Spanish','🇩🇪':'German','🇮🇹':'Italian','🇹🇷':'Turkish','🇮🇳':'Hindi','🇰🇷':'Korean','🇨🇳':'Chinese','🇷🇺':'Russian','🇵🇹':'Portuguese','🇧🇷':'Portuguese'};
/** "[TB⚡] Comet 4K" / "Torrentio\n4k DV" → the addon's name. */
function addonFromName(name?:string){const n=name?.split(/\r?\n/)[0]!.replace(/\[[^\]]*\]/g,' ').replace(/\b(?:\d{3,4}p|4k|uhd|hdr\w*|dv|sdr|cached|download)\b/gi,' ').replace(/[^\p{L}\p{N} .+-]/gu,' ').replace(/\s+/g,' ').trim();return n&&n.length<=24&&/\p{L}{3}/u.test(n)?n:undefined;}
function originalCase(text:string,group:string){const i=text.toLowerCase().lastIndexOf(group);return i<0?group:text.slice(i,i+group.length);}
function formatAge(hours:number){return hours<24?Math.round(hours)+'h':Math.round(hours/24)+'d';}

/** An Arabic subtitle track inside the file: AIOStreams' track list or subtitle languages, else the file name / stream text. */
/** A subtitle track in the install's language inside the file; Arabic keeps its own (wider) rules below. */
export function hasEmbeddedLanguage(facts:StreamFacts,raw:any,language='ar'):boolean {
 const code=canonicalLanguage(language);
 if(code==='ar')return hasEmbeddedArabic(facts,raw);
 const aliases=languageAliases(code).filter(a=>/^[a-z][a-z ()_-]*$/.test(a)),wanted=new Set(aliases);
 if([...facts.subtitleTracks,...facts.subtitles].some(t=>wanted.has(t.trim().toLowerCase())||canonicalLanguage(t)===code))return true;
 const text=[facts.filename,str(raw?.name),typeof raw?.description==='string'?raw.description.slice(0,2000):''].filter(Boolean).join('\n');
 const names=aliases.map(a=>a.replace(/[()]/g,'').replace(/[ _-]+/g,'[ ._-]?')).filter(Boolean).join('|');
 return !!names&&new RegExp(`(?:^|[^a-z])(?:${names})[ ._-]?(?:subs?|subtitles?|softsubs?)(?:[^a-z]|$)|(?:^|[^a-z])(?:subs?|subtitles?)[ ._:-]{0,3}(?:${names})(?:[^a-z]|$)`,'i').test(text);
}
export function hasEmbeddedArabic(facts:StreamFacts,raw:any):boolean {
 if(facts.subtitleTracks.some(t=>/^(?:ar|ara|arabic)$/i.test(t)||/\barabic\b|عرب/i.test(t)))return true;
 if(facts.subtitles.some(s=>/^arabic$/i.test(s)))return true;
 const text=[facts.filename,str(raw?.name),typeof raw?.description==='string'?raw.description.slice(0,2000):''].filter(Boolean).join('\n');
 return /(?:^|[^a-z])(?:ar|ara|arabic)[ ._-]?(?:subs?|subtitles?|softsubs?|hardsubs?)(?:[^a-z]|$)|(?:^|[^a-z])(?:subs?|subtitles?)[ ._:-]{0,3}(?:ar|ara|arabic)(?:[^a-z]|$)|sᴜʙ\s*\(ᴀʀ|مترجم|ترجمة\s*عربية/i.test(text);
}

const words=(s:string)=>s.toLowerCase().replace(/\.(?:mkv|mp4|m4v|webm|avi|ts|srt|ass|ssa|sub|vtt|zip|rar)$/i,'').replace(/[^a-z0-9]+/g,'');
const releaseOf=(s:RawSubtitle)=>[s.releaseName,s.fileName,s.title].find((x):x is string=>typeof x==='string'&&x.trim().length>0)??'';

export interface ArabicSubtitle {names:string[];parsed:ParsedRelease}
/** Human-made subtitles in the install's language, parsed once per stream list. */
export async function arabicSubtitles(subs:RawSubtitle[],langPref:string[]):Promise<ArabicSubtitle[]> {
 const wanted=new Set(langPref.map(canonicalLanguage));
 const human=subs.filter(s=>!s.machineTranslated&&s.providerAi!==true&&wanted.has(canonicalLanguage(s.lang??''))).slice(0,300);
 return mapPaced('stream_names',human,async s=>{const names=[s.releaseName,s.fileName,s.title,s.label].filter((x):x is string=>typeof x==='string'&&x.trim().length>0).flatMap(x=>x.split(/\s*\/\s*|\n/)).map(x=>x.trim()).filter(Boolean).slice(0,12);
  return {names,parsed:await parseRelease(releaseOf(s))};});
}

/**
 * An untouched web download: WEB-DL/WEBDL, or a bare scene "WEB" tag, and not a WEBRip or an x264/x265 re-encode.
 * Every group's WEB-DL of one service's episode is that service's own video, so it has the same timing.
 */
export function isWebDl(name:string|undefined):boolean {
 if(!name)return false;
 const n=' '+name.replace(/_/g,' ')+' ';
 if(/\bweb[ .-]?rip\b/i.test(n)||/\bx[ .-]?26[45]\b/i.test(n))return false;
 return /\bweb[ .-]?dl\b/i.test(n)||/(?:^|[ .\-\[(])web(?=[ .\-\])])/i.test(n);
}
const NETWORK_SERVICES:Array<[RegExp,string]>=[[/\bnetflix\b/i,'netflix'],[/\b(?:amazon|prime ?video)\b/i,'amazon'],[/\bdisney/i,'disney'],[/\bapple ?tv/i,'apple'],
 [/\b(?:hbo|max)\b/i,'hbo'],[/\bhulu\b/i,'hulu'],[/\bpeacock\b/i,'peacock'],[/\bparamount/i,'paramount'],[/\bcrunchyroll\b/i,'crunchyroll']];
/** AIOStreams' network name ("Apple TV", "Netflix") as the parser's service id. */
export function networkService(network:string|undefined):string|undefined{return network?NETWORK_SERVICES.find(([re])=>re.test(network))?.[1]:undefined;}

/**
 * 1-99: the best external subtitle for this file. Same release name is 99; otherwise a subtitle exists for the title (15)
 * and each shared release detail adds to it (group weighs most), each conflicting one takes away.
 * WEB-DL on both sides: the same service is at least 90 whatever the group; a service unknown on either side at least 75.
 * `service` is the stream's own service when its file name does not say (AIOStreams' network).
 */
export async function matchPercent(filename:string|undefined,subs:ArabicSubtitle[],opts:{service?:string}={}):Promise<number|undefined> {
 if(!subs.length)return undefined;
 const target=filename?await parseRelease(filename):undefined,name=filename?words(filename):'';
 const service=target?.streamingService??opts.service,webDl=isWebDl(filename);
 let best=0;
 for(const s of subs){
  if(target&&episodeMatch(s.parsed,target)==='mismatch')continue;
  if(name.length>=10&&s.names.some(n=>words(n)===name)){best=99;break;}
  let p=15;const q=s.parsed;
  if(target){
   if(target.group&&q.group)p+=target.group===q.group?45:-5;
   if(target.source&&q.source)p+=target.source===q.source?15:-10;
   if(target.resolution&&q.resolution)p+=target.resolution===q.resolution?7:-3;
   if(target.videoCodec&&q.videoCodec)p+=target.videoCodec===q.videoCodec?4:-2;
   if(service&&q.streamingService)p+=service===q.streamingService?6:-4;
   if(target.edition&&q.edition)p+=target.edition===q.edition?6:-15;
   // Nearly the same name (one is the other plus a tag) only with the same release group: "The.Batman.2022" alone is no match.
   if(name.length>=10&&target.group&&target.group===q.group&&s.names.some(n=>{const w=words(n);return w.length>=name.length*0.7&&(w.includes(name)||name.includes(w));}))p=Math.max(p,95);
   // Two WEB-DLs of one service share the service's timing; a different service may cut differently; editions must agree.
   const editionsAgree=!target.edition||!q.edition||target.edition===q.edition;
   if(webDl&&editionsAgree&&s.names.some(isWebDl)){
    if(service&&q.streamingService){if(service===q.streamingService)p=Math.max(p,90);}
    else p=Math.max(p,75);
   }
  }
  best=Math.max(best,Math.min(98,Math.max(1,p)));
 }
 return best||undefined;
}

/** A file size exact enough to tell one file from another: AIOStreams' size or the addon's videoSize, never "💾 60 GB". */
export function exactSize(raw:any):number|undefined {
 const v=raw?.streamData?.size??raw?.behaviorHints?.videoSize;
 return typeof v==='number'&&Number.isSafeInteger(v)&&v>=50_000_000?v:undefined;
}
/**
 * Rows with the same exact byte size are one file listed twice (another group's name, another addon): every one of
 * them takes the best answer among them, and an Arabic track seen on one is in all of them.
 */
export function shareBySize<T extends {size?:number;embedded:boolean;percent?:number}>(rows:T[]):T[] {
 const bySize=new Map<number,{embedded:boolean;percent?:number}>();
 for(const r of rows){if(!r.size)continue;const b=bySize.get(r.size)??{embedded:false};b.embedded||=r.embedded;if(r.percent&&(!b.percent||r.percent>b.percent))b.percent=r.percent;bySize.set(r.size,b);}
 for(const r of rows){const b=r.size?bySize.get(r.size):undefined;if(!b)continue;r.embedded=b.embedded;if(b.embedded)r.percent=undefined;else if(b.percent&&(!r.percent||b.percent>r.percent))r.percent=b.percent;}
 return rows;
}

/** `flag`: the install's language (🇸🇦 Arabic, 🇫🇷 French …). */
export function subtitleBadge(embedded:boolean,percent:number|undefined,digits:Digits|undefined,flag:string):string {
 if(embedded)return flag+' '+dg('100',digits)+'%';
 return percent?flag+' '+dg(String(Math.min(99,Math.max(1,Math.round(percent)))),digits)+'%':flag+' ✗';
}
/** ١٢٣٤ when the install chose Arabic digits; otherwise (also when unset) 1234. */
export type Digits='arabic'|'latin'|undefined;
const dg=(text:string,digits:Digits)=>digits==='arabic'?text.replace(/[0-9]/g,d=>'٠١٢٣٤٥٦٧٨٩'[Number(d)]!):text;

// ---- the English.json layout ---------------------------------------------------------------------------------------
const titleCase=(v:string)=>v.split(' ').map(w=>w.toLowerCase()).map(w=>w.charAt(0).toUpperCase()+w.slice(1)).join(' ');
const seg=new Intl.Segmenter();
const truncate=(v:string,n:number)=>{const g=[...seg.segment(v)];return g.length<=n?v:g.slice(0,n).map(s=>s.segment).join('').replace(/\s+$/,'')+'…';};
function sbytes(bytes:number){
 const sizes=['B','KB','MB','GB','TB'],i=Math.min(4,Math.floor(Math.log(bytes)/Math.log(1000))),raw=bytes/Math.pow(1000,i),int=Math.floor(raw);
 if(int>=100)return Math.round(raw)+' '+sizes[i];
 if(int>=10){const v=parseFloat(raw.toFixed(1));return (v%1===0?v.toFixed(0):v.toFixed(1))+' '+sizes[i];}
 return parseFloat(raw.toFixed(2))+' '+sizes[i];
}
/** Minutes below 1000, else milliseconds (AIOStreams' rule); shown as H:MM. */
function hm(duration:number){const ms=duration<1000?duration*60000:duration,m=Math.floor(ms/60000);return Math.floor(m/60)+':'+String(m%60).padStart(2,'0');}
const SMALL:Record<string,string>={A:'ᴀ',B:'ʙ',C:'ᴄ',D:'ᴅ',E:'ᴇ',F:'ғ',G:'ɢ',H:'ʜ',I:'ɪ',J:'ᴊ',K:'ᴋ',L:'ʟ',M:'ᴍ',N:'ɴ',O:'ᴏ',P:'ᴘ',Q:'ǫ',R:'ʀ',S:'ꜱ',T:'ᴛ',U:'ᴜ',V:'ᴠ',W:'ᴡ',X:'x',Y:'ʏ',Z:'ᴢ'};
const smallcaps=(v:string)=>v.split('').map(c=>SMALL[c.toUpperCase()]??c).join('');
const CODES:Record<string,string>={english:'EN',arabic:'AR',japanese:'JA',french:'FR',spanish:'ES',german:'DE',italian:'IT',turkish:'TR',hindi:'HI',korean:'KO',chinese:'ZH',russian:'RU',portuguese:'PT',multi:'MULTI','dual audio':'DUAL AUDIO',dubbed:'DUBBED'};
const sortNatural=(v:string[])=>[...v].sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}));
const pad=(n:number)=>String(n).padStart(2,'0');
const range=(p:string,v?:number[])=>v?.length?p+pad(v[0]!)+(v.length>1?'-'+pad(v.at(-1)!):''):undefined;

export function formatName(f:StreamFacts,digits?:Digits):string {
 let out=f.cached===true?'⚡':f.cached===false?ZWJ+'⏳'+ZWJ+'​':'';
 out+=f.resolution?dg(f.resolution.replaceAll('2160p','4K ').replaceAll('1440p','2K ').replaceAll('p','P '),digits)+ZWJ:ZWJ+' ';
 if(f.type)out+=ZWJ+f.type.replaceAll('debrid','').replaceAll('p2p','⁽ᵖ²ᵖ⁾').replaceAll('http','⁽ʷᵉᵇ⁾').replaceAll('usenet','⁽ⁿᶻᵇ⁾')+ZWJ+ZWJ+ZWJ+' ';
 out+=f.quality?(f.resolution?'· ':'')+titleCase(f.quality).replaceAll('Bluray Remux','Remux').replaceAll('Web-dl','Web'+ZWJ+'DL').replaceAll('Hc Hd-rip','HC HDrip').replaceAll('Hdrip','HDrip')+' ':ZWJ+ZWJ;
 // · 87%  the ranking score as a share of the best stream's (shown above 5, as the formatter does)
 if(f.nSeScore!==undefined&&f.nSeScore>5)out=out.trimEnd()+' · '+dg(String(f.nSeScore),digits)+'%';
 return out.trimEnd()||'SubSyncer';
}

export function formatDescription(f:StreamFacts,meta:TitleFacts,badge:string,addonName:string,digits?:Digits):string {
 const lines:string[]=[];
 // ✎ title (year) | S01 · E05
 const title=f.title?truncate(titleCase(f.title),30):meta.title?truncate(meta.title,30):'';
 const year=!f.episodes?.length&&!f.seasons?.length?(f.year?' ('+dg(f.year,digits)+')':meta.year?' ('+dg(String(meta.year),digits)+')':''):'';
 const se=[range('S',f.seasons),range('E',f.episodes)].filter(Boolean);
 lines.push('✎  '+(f.library?'☁︎  ':'')+title+(f.library?' ':'')+year+(se.length?'  |  '+dg(se.join(' · '),digits):''));
 // ▣ encode · visual tags
 const visual=f.visualTags.filter(t=>!['upscaled','ai','imax'].includes(t.toLowerCase())),ai=f.upscaled===true||/AI-Enhanced|Ai Upscale/.test(f.filename??'');
 let video=(f.encode||visual.length||ai?'▣  ':'')+(f.encode??'')+(f.encode&&(visual.length||ai)?' · ':'');
 video+=sortNatural(visual).join(' · ').replaceAll('HDR · HDR','HDR').replaceAll(' · IMAX','').replaceAll('10bit','10B');
 if(ai)video+=(visual.length?' · ':'')+'AI✦';
 lines.push(video);
 // ♬ audio tags · channels
 lines.push((f.audioTags.length||f.audioChannels.length?'♬  ':'')+[...f.audioTags].sort().join(' · ').replaceAll('DD · DD','DD').replaceAll('DTS · DTS','DTS')+(f.audioTags.length&&f.audioChannels.length?' · ':'')+dg(f.audioChannels.join(' · '),digits));
 // ◈ size · ⏱ runtime · seeders / age
 const download=/download/i.test(f.message??'');
 if(!download){
  let size=f.size?(f.seasonPack?'❖  ':'◈  ')+dg(sbytes(f.size),digits):f.folderSize?dg(sbytes(f.folderSize),digits):'';
  const runtime=f.duration??meta.runtime;if(runtime)size+=' · ⏱︎ '+dg(hm(runtime),digits);
  if(f.seeders&&(f.type==='p2p'||(f.type==='debrid'&&f.cached===false)))size+=' · '+dg(String(f.seeders),digits)+'𐦂𖨆𐀪𖠋 ';
  if(f.type==='usenet'&&f.age)size+=' · '+dg(f.age,digits);
  lines.push(size);
  // ⛉ [TB] addon · private · group · indexer
  const addon=f.addon&&!['DrunkenSlug','altHUB','AnimeTosho','NinjaCentral','Nzb.life','NZBFinder','NZBgeek','NzbPlanet','NZBatlas','Nzbnest','Usenet Crawler'].includes(f.addon)?f.addon+' ':!f.addon?addonName+' ':'';
  lines.push((f.proxied?'⛊  ':'⛉  ')+(f.service?'['+f.service+'] ':'')+addon+(f.private?' · ꄗ ':'')+(f.releaseGroup?' · '+truncate(f.releaseGroup,20):'')+(f.indexer&&f.type?.includes('usenet')?' · '+truncate(f.indexer.replaceAll('usenet-crawler','UC').replaceAll('Usenet Crawler','UC'),13):''));
 }
 // ⛿ audio language · 🇸🇦 subtitle answer (the one change to the formatter)
 const langs=f.languages.map(l=>l.toLowerCase());
 let language:string;
 if(langs.length)language='  '+(meta.isAnime&&langs.includes('japanese')?'ᴊᴀ':langs.includes('arabic')?(langs.includes('english')?'ᴀʀ | ᴇɴ':'ᴀʀ'):langs.includes('english')?'ᴇɴ':smallcaps(CODES[langs[0]!]??langs[0]!.toUpperCase()).replaceAll('ᴅᴜᴀʟ ᴀᴜᴅɪᴏ','ᴅᴜᴏ').replaceAll('ᴅᴜʙʙᴇᴅ','ᴅᴜʙ'))+' ';
 else language='  '+(meta.originalLanguage?smallcaps(meta.originalLanguage.slice(0,2)):'(?) ');
 let last='⛿'+language+' · '+badge;
 if(/(?:^|[^a-z])BW(?:[^a-z]|$)/.test(f.filename??''))last+=' · ◐ ʙʟᴀᴄᴋ & ᴡʜɪᴛᴇ';
 if(f.seadexBest)last+=' · ʙᴇsᴛ';else if(f.seadex)last+=' · ᴀʟᴛ ʙᴇsᴛ';
 // · ᴛ1…ᴛ4  the release tier the ranking expressions gave it (the formatter's rseMatched names)
 for(const [tier,mark] of [['T1','ᴛ1'],['T2','ᴛ2'],['T3','ᴛ3'],['T4','ᴛ4']] as const){
  const names=['',...['Remux','Bluray','Blu-ray','Web','WEB','WEB-DL','WEBDL','WEBRip'].map(x=>x+' ')].map(x=>x+tier);
  if(f.rseMatched?.some(n=>names.includes(n)))last+=' · '+dg(mark,digits);
 }
 if(f.network)last+=' · '+smallcaps(f.network.toUpperCase());
 lines.push(last);
 return lines.filter(l=>l.trim()!=='').join('\n');
}
