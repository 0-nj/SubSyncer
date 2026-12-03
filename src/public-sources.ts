import { yifyEnabled } from './yify.js';
import { canonicalLanguage, stremioLanguage } from './languages.js';
import type { RequestExtras } from './types.js';
import { providerSaysAi } from './provider-ai.js';
/** Community Subtitles endpoint embeds a token, so it comes from COMMUNITY_SUBTITLES_BASE; unset = skipped. */
export const communityBase=():string|undefined=>{const raw=process.env.COMMUNITY_SUBTITLES_BASE?.trim().replace(/\/+$/,'');if(!raw)return;try{return new URL(raw).protocol==='https:'?raw:undefined;}catch{return;}};
export interface PublicSubtitle {id:string;language:string;release:string;url:string;ai?:boolean;
 /** The track was taken out of the very file being played (same name, and same size or CRC): exact timing, like a hash match. */sameFile?:boolean}
/** A release file is the played file: the same name, and the same size when both sizes are known, else a CRC tag in the name. */
export function sameVideoFile(name:string,size:unknown,hints:{filename?:string;videoSize?:number}):boolean{
 if(!hints.filename||!name)return false;
 const bare=(n:string)=>n.split(/[\\/]/).pop()!.toLowerCase().replace(/\.(mkv|mp4|avi|m4v|webm)$/,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
 if(bare(name)!==bare(hints.filename))return false;
 const bytes=Number(size);
 if(hints.videoSize&&Number.isSafeInteger(bytes)&&bytes>0)return bytes===hints.videoSize;
 return /[\[(][0-9a-f]{8}[\])]/i.test(name);
}
export async function communitySearch(fetcher:typeof fetch,type:string,id:string,language:string,extras:RequestExtras={}):Promise<PublicSubtitle[]> {
 const q=new URLSearchParams({langs:stremioLanguage(language)});
 if(extras.videoHash) q.set('videoHash',extras.videoHash);
 if(extras.videoSize) q.set('videoSize',String(extras.videoSize));
 if(extras.filename) q.set('filename',extras.filename);
 const base=communityBase();if(!base)return [];
 const r=await fetcher(base+'/subtitles/'+encodeURIComponent(type)+'/'+encodeURIComponent(id)+'/'+q+'.json',{signal:AbortSignal.timeout(15000)});
 if(!r.ok) throw Error('Community unavailable'); const j:any=await r.json();
 if(!Array.isArray(j.subtitles)) throw Error('Invalid community response');
 return j.subtitles.filter((s:any)=>typeof s.url==='string' && typeof s.lang==='string' && canonicalLanguage(s.lang)===canonicalLanguage(language)).slice(0,100).map((s:any)=>({id:String(s.id),language:s.lang,release:s.releaseName??s.release??s.name??'',url:s.url,...(providerSaysAi(s)?{ai:true}:{})}));
}

/** Providers can identify YIFY inside an aggregator's own namespace. With YIFY_SOURCE=true nothing is removed. */
export function isRemovedSubtitleSource(s:{id:string;upstream?:string;source?:string;url:string}):boolean {
 if(yifyEnabled())return false;
 const tag=/(?:^|[-_: ])(?:yify|yts|yifysubtitles)(?:$|[-_: ])/i;
 if([s.upstream,s.source,s.id].some(value=>typeof value==='string' && tag.test(value)))return true;
 try{return /(^|\.)(?:yts-subs\.com|yifysubtitles\.(?:com|org))$/i.test(new URL(s.url).hostname);}catch{return true;}
}
