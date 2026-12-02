import type { Config } from './config.js';
import { providerLanguages, canonicalLanguage, stremioLanguage, subdlLanguage } from './languages.js';
import { parseTimeline } from './verify/cues.js';
import { randomBytes } from 'node:crypto';
import type { SubtitleCatSource } from './subtitlecat.js';
import { INCLUDED_OPENSUBTITLES } from './included-sources.js';
import { checkKeyedSource } from './keyed-sources.js';
export interface SourceValidation {id:string;name:string;valid:boolean;message:string;required?:boolean;transient?:boolean}
/** The provider couldn't be reached or answered with a server error / rate limit: says nothing about the key. */
class Unreachable extends Error {}
/** Only an explicit credential rejection proves that a key is wrong. */
function rejectsKey(value:unknown):boolean {
 if(!value||typeof value!=='object')return false;
 const data=value as Record<string,unknown>;
 return [data.error,data.message,data.code].some(v=>typeof v==='string'&&/\b(?:(?:invalid|wrong|expired|revoked)[\s_-]+(?:api[\s_-]*)?key|(?:api[\s_-]*)?key[\s_-]+(?:is[\s_-]+)?(?:not[\s_-]+valid|invalid|wrong|expired|revoked)|not[\s_-]*authori[sz]ed|unauthori[sz]ed)\b/i.test(v));
}
/** A successful HTTP response alone never establishes credential validity. */
export async function validateSources(c:Config,fetcher:typeof fetch,osAuth:()=>Promise<{headers:Record<string,string>;base:string}>,text:(url:string,language:string,headers?:Record<string,string>)=>Promise<string>,_subtitlecat?:SubtitleCatSource):Promise<SourceValidation[]> {
 const language=providerLanguages(c.langPref)[0]??'ar';
 const jobs:Array<{id:string;name:string;required?:boolean;run:()=>Promise<void>}>=[];
 const json=async(url:string,headers:Record<string,string>={})=>{
  let r:Response;try{r=await fetcher(url,{headers:{...headers,'Cache-Control':'no-cache'},signal:AbortSignal.timeout(15000)});}catch{throw new Unreachable('Provider unreachable');}
  if(r.status===401)throw Error('Authentication failed');
  let data:any;try{data=await r.json();}catch{throw new Unreachable('Unexpected provider response');}
  if(!r.ok){
   if([400,403].includes(r.status)&&rejectsKey(data))throw Error('Authentication failed');
   throw new Unreachable('Provider unavailable');
  }
  return data;
 };
 const timed=async(url:string,headers?:Record<string,string>)=>{if(parseTimeline(await text(url,language,headers)).length===0) throw Error('No timed subtitle');};
 if(c.subdlApiKey) jobs.push({id:'subdl',name:'SubDL',run:async()=>{
  const r=await json('https://api.subdl.com/api/v1/subtitles?'+new URLSearchParams({api_key:c.subdlApiKey!,imdb_id:'tt0111161',type:'movie',languages:subdlLanguage(language),subs_per_page:'30'}));
  if(r?.status!==true || !Array.isArray(r.subtitles) || !Array.isArray(r.results)) {
   if(rejectsKey(r))throw Error('Key rejected');
   throw new Unreachable('Could not verify SubDL access');
  }
 }});
 if(c.subsourceApiKey) jobs.push({id:'subsource',name:'SubSource',run:async()=>{
  const r=await json('https://api.subsource.net/api/v1/movies/search?searchType=imdb&imdb=tt0111161',{'X-API-Key':c.subsourceApiKey!});
  if(r.success===false || r.status===false || r.error || !Array.isArray(r.data)) throw Error('Key rejected');
 }});
 if(c.opensubtitlesApiKey) jobs.push({id:'opensubtitles',name:'OpenSubtitles',run:async()=>{
  // The search CDN can serve a cached 200 even for an invalid API key.
  // Force a fresh origin request so the API gateway actually authenticates it.
  const auth=await osAuth();const q=new URLSearchParams({imdb_id:'111161',languages:language,subsyncar_validation:randomBytes(12).toString('hex')});
  const r=await json(auth.base+'/subtitles?'+q,auth.headers);
  if(r.status===false || r.error || !Array.isArray(r.data)) throw Error('Key rejected');
 }});
 if(c.wyzieApiKey) jobs.push({id:'wyzie',name:'Wyzie',run:async()=>{
  const r=await json('https://sub.wyzie.io/sources?key='+encodeURIComponent(c.wyzieApiKey!));
  if(r.key?.valid!==true || !Array.isArray(r.available) || !r.available.length) throw Error('Key rejected or no available sources');
 }});
 // Language-specific sources (keyed-sources.ts): a 401/403 is a wrong key; any other failure says nothing about it.
 const keyed=(id:'titlovi'|'subsro'|'jimaku'|'altyazidb',name:string)=>jobs.push({id,name,run:async()=>{
  let ok:boolean;try{ok=await checkKeyedSource(fetcher,id,c);}catch(error){if(id==='titlovi'&&error instanceof Error&&/refused|HTTP 40[13]/.test(error.message))throw Error('Login refused');throw new Unreachable('Could not verify '+name+' access');}
  if(!ok)throw Error('Key rejected');
 }});
 if(c.titloviUsername&&c.titloviPassword)keyed('titlovi','Titlovi.com');
 if(c.subsroApiKey)keyed('subsro','Subs.ro');
 if(c.jimakuApiKey)keyed('jimaku','Jimaku');
 if(c.altyazidbApiKey)keyed('altyazidb','AltyaziDB');
 // Included sources work during playback; setup validates only user-configured access.
 c.upstreamBases.forEach((base,i)=>{
  if(base.replace(/\/manifest\.json$/, '').replace(/\/+$/, '')===INCLUDED_OPENSUBTITLES)return;
  jobs.push({id:'addon-'+(i+1),name:'Subtitle addon '+(i+1),run:async()=>{
  const manifest=await json(base+'/manifest.json');
  if(!Array.isArray(manifest.resources) || !manifest.resources.some((r:any)=>r==='subtitles' || r?.name==='subtitles')) throw Error('Not a subtitle addon');
  // A token-bearing addon can return an ordinary manifest for invalid credentials.
  // Require a downloadable subtitle in the chosen language on a known movie or episode.
  for(const [type,id] of [['movie','tt0111161'],['series','tt0944947:1:1']]) {
   if(Array.isArray(manifest.types) && !manifest.types.includes(type)) continue;
   const r=await json(base+'/subtitles/'+type+'/'+id+'/langs='+stremioLanguage(language)+'.json');
   const list=Array.isArray(r.subtitles)?r.subtitles:[];
   for(const s of list.filter((s:any)=>typeof s.lang==='string' && canonicalLanguage(s.lang)===language && typeof s.url==='string').slice(0,2)) {
    try {await timed(s.url);return;}catch { /* Try another valid track. */ }
   }
  }
  throw Error('No playable sample');
 }});});
 // At most four remote checks at once, including large lists of custom addons.
 const results:SourceValidation[]=[];
 for(let i=0;i<jobs.length;i+=4) results.push(...await Promise.all(jobs.slice(i,i+4).map(async job=>{
  try {await job.run();return {id:job.id,name:job.name,valid:true,required:job.required!==false,message:'Validated'};}
  catch(error) {if(error instanceof Unreachable)return {id:job.id,name:job.name,valid:false,transient:true,required:job.required!==false,message:'Could not reach '+job.name+' right now. Try again in a moment.'};
   return {id:job.id,name:job.name,valid:false,required:job.required!==false,message:job.id.startsWith('addon-')?'Could not verify a playable subtitle in your selected language. Check the source or retry later.':'Could not validate credentials or source access. Check your key, login, quota and provider availability.'};}
 })));
 return results;
}

