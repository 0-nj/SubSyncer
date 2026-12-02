import { createHash } from 'node:crypto';
import { canonicalLanguage } from './languages.js';
import type { PublicSubtitle } from './public-sources.js';
export const SUBTITLECAT_BASE='https://www.subtitlecat.com';
export const SUBTITLECAT_HEADERS={'User-Agent':'Mozilla/5.0 (compatible; SubSyncer/1.2)','Referer':SUBTITLECAT_BASE+'/'};
interface Identity {title:string;year?:number;season?:number;episode?:number}
function unescapeHtml(s:string):string {
 return s.replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#39;|&apos;/g,"'").replace(/&nbsp;/g,' ').replace(/&#(?:x([a-f\d]+)|(\d+));/gi,(_,hex,dec)=>String.fromCodePoint(Math.min(parseInt(hex??dec,hex?16:10)||0,0x10ffff)));
}
function normalized(s:string):string {return s.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();}
function sourceUrl(raw:string,extension:'html'|'srt'):URL|null {
 try {
  const u=new URL(unescapeHtml(raw),SUBTITLECAT_BASE+'/');
  if(u.origin!==SUBTITLECAT_BASE || u.username || u.password || u.search || u.hash || !new RegExp('^/subs/\\d+/[^/]+\\.'+extension+'$','i').test(u.pathname)) return null;
  const filename=decodeURIComponent(u.pathname.split('/').at(-1)!);if(/[\/\\\x00-\x1f]/.test(filename)) return null;
  return u;
 }catch{return null;}
}
export function subtitleCatCandidates(html:string,identity:Identity):Array<{url:string;release:string}> {
 const matches:Array<{url:string;release:string}>=[],seen=new Set<string>();
 const titleWords=normalized(identity.title).split(' ').filter(w=>!['the','a','an'].includes(w));
 if(!titleWords.length) return [];
 for(const a of html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
  const url=sourceUrl(a[1]!,'html');if(!url || seen.has(url.href)) continue;
  const release=unescapeHtml(a[2]!.replace(/<[^<>]*>/g,' ')).replace(/\s+/g,' ').trim();
  const words=new Set(normalized(release).split(' '));if(!titleWords.every(w=>words.has(w))) continue;
  if(identity.season!==undefined && identity.episode!==undefined) {
   const episode=/\bS(\d{1,3})[ ._-]*E(\d{1,4})(?!\d)/i.exec(release);
   if(!episode || Number(episode[1])!==identity.season || Number(episode[2])!==identity.episode) continue;
  }else if(identity.year!==undefined && !words.has(String(identity.year))) continue;
  seen.add(url.href);matches.push({url:url.href,release});if(matches.length===6) break;
 }
 return matches;
}
export function subtitleCatFiles(html:string,language:string,release:string):PublicSubtitle[] {
 const results:PublicSubtitle[]=[],seen=new Set<string>();
 for(const a of html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["']/gi)) {
  const url=sourceUrl(a[1]!,'srt');if(!url || seen.has(url.href)) continue;
  const pathname=decodeURIComponent(url.pathname);
  // Detail pages can also link to other episodes. Never label those links as
  // the searched episode just because they appeared on its page.
  const expected=/\bS(\d{1,3})[ ._-]*E(\d{1,4})(?!\d)/i.exec(release);
  if(expected){
   const actual=/\bS(\d{1,3})[ ._-]*E(\d{1,4})(?!\d)/i.exec(pathname);
   if(!actual || Number(actual[1])!==Number(expected[1]) || Number(actual[2])!==Number(expected[2]))continue;
  }
  const code=/-pt-br\.srt$/i.test(pathname)?'pt':/-zh-(?:cn|tw)\.srt$/i.test(pathname)?'zh':/-([a-z]{2,3}|arabic)\.srt$/i.exec(pathname)?.[1];
  if(!code || canonicalLanguage(code)!==canonicalLanguage(language)) continue;
  seen.add(url.href);results.push({id:createHash('sha256').update(url.href).digest('hex').slice(0,20),language:canonicalLanguage(language),release,url:url.href});
 }
 return results;
}
/** Read already generated translations only; do not invoke translation forms. */
export class SubtitleCatSource {
 private metadata=new Map<string,{expires:number;value:Identity|null}>();
 constructor(private fetcher:typeof fetch) {}
 private async identity(type:string,imdb:string):Promise<Identity|null> {
  const key=type+':'+imdb,hit=this.metadata.get(key);if(hit && hit.expires>Date.now()) return hit.value;
  let value:Identity|null=null;
  try {
   const r=await this.fetcher('https://v3-cinemeta.strem.io/meta/'+type+'/'+imdb+'.json',{signal:AbortSignal.timeout(5000)});
   if(r.ok) {const j:any=await r.json(),m=j.meta;const title=typeof m?.name==='string'?m.name.trim():'';
    const year=Number(/\b((?:19|20)\d{2})\b/.exec(String(m?.releaseInfo??m?.year??''))?.[1]);
    if(title && title.length<=250 && (type==='series' || year)) value={title,...(year?{year}:{})};
   }
  }catch { /* A missing identity must never broaden a subtitle search. */ }
  this.metadata.set(key,{value,expires:Date.now()+(value?6*3600000:60000)});
  while(this.metadata.size>500)this.metadata.delete(this.metadata.keys().next().value!);
  return value;
 }
 private results=new Map<string,{expires:number;value:Promise<PublicSubtitle[]>}>();
 /** Results are kept 10 minutes and a running search is shared, so a warm-up from the stream request is reused. */
 search(type:string,id:string,language:string):Promise<PublicSubtitle[]> {
  const key=type+':'+id+':'+language,hit=this.results.get(key);if(hit&&hit.expires>Date.now())return hit.value;
  const value=this.lookup(type,id,language);this.results.set(key,{value,expires:Date.now()+600000});
  value.catch(()=>{if(this.results.get(key)?.value===value)this.results.delete(key);});
  while(this.results.size>500)this.results.delete(this.results.keys().next().value!);
  return value;
 }
 private async lookup(type:string,id:string,language:string):Promise<PublicSubtitle[]> {
  const match=/^(tt\d+)(?::(\d+):(\d+))?$/.exec(id);
  if(!match || !['movie','series'].includes(type) || (type==='series' && (!match[2] || !match[3]))) return [];
  const meta=await this.identity(type,match[1]!);if(!meta) throw Error('Subtitle Cat title lookup unavailable');
  const identity:Identity={...meta,...(type==='series'?{season:Number(match[2]),episode:Number(match[3])}:{})};
  const query=type==='series'?`${meta.title} S${String(identity.season).padStart(2,'0')}E${String(identity.episode).padStart(2,'0')}`:`${meta.title} ${meta.year}`;
  const search=await this.fetcher(SUBTITLECAT_BASE+'/index.php?'+new URLSearchParams({search:query}),{headers:SUBTITLECAT_HEADERS,signal:AbortSignal.timeout(15000)});
  if(!search.ok) throw Error('Subtitle Cat search unavailable');
  const candidates=subtitleCatCandidates(await search.text(),identity),results:PublicSubtitle[]=[];
  for(let i=0;i<candidates.length;i+=3) results.push(...(await Promise.all(candidates.slice(i,i+3).map(async candidate=>{
   try {const r=await this.fetcher(candidate.url,{headers:SUBTITLECAT_HEADERS,signal:AbortSignal.timeout(8000)});return r.ok?subtitleCatFiles(await r.text(),language,candidate.release):[];}catch{return [];}
  }))).flat());
  return [...new Map(results.map(s=>[s.url,s])).values()].slice(0,40);
 }
}
