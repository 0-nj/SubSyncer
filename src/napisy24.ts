import { canonicalLanguage } from './languages.js';
import type { PublicSubtitle } from './public-sources.js';
import { cinemetaMeta } from './cinemeta.js';
// Napisy24.pl: Polish subtitles, keyless. Adapted from the Napisy24 provider of Stremio Community Subtitles
// (MIT, skoruppa/stremio-community-subtitles; notice in assets/providers/LICENSE-CommunitySubtitles.txt).
// A film is listed by its IMDb id. That list stops at 25 rows, which a series passes within its first season, so an
// episode is searched as "Title 5x03". Its rows carry the show's IMDb id or the episode's own, so the show is told by
// its exact name, and by a year not before it began (another show of that name).
export const NAPISY24_BASE='https://napisy24.pl';
/** The download page answers only with the site itself as referer. */
export const NAPISY24_HEADERS={'User-Agent':'SubSyncer',Referer:NAPISY24_BASE+'/'};
/** {y:u}, {c:$0000ff}: MicroDVD style codes left in converted files; players print them as text. */
export const withoutStyleCodes=(text:string)=>text.replace(/\{[ycfsp]:[^{}\n]{1,40}\}/gi,'');
const decode=(s:string)=>s.replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#0?39;|&apos;/g,"'").replace(/&amp;/g,'&').trim();
/** The answer is a run of <subtitle> elements without a root, with stray <br>: read tag by tag. */
const plain=(s:string)=>s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu,'');
export interface Napisy24Show {name:string;year?:number;season:number;episode:number}
export function napisy24Rows(xml:string,imdb:string,show?:Napisy24Show):PublicSubtitle[]{
 const out:PublicSubtitle[]=[],seen=new Set<string>();
 for(const [,item] of xml.matchAll(/<subtitle>([\s\S]*?)<\/subtitle>/gi)){
  const tag=(name:string)=>decode(new RegExp('<'+name+'>([\\s\\S]*?)</'+name+'>','i').exec(item!)?.[1]??'');
  const id=tag('id');
  // a film split over several discs would come as one disc only
  if(!/^\d+$/.test(id)||seen.has(id)||tag('language').toLowerCase()!=='pl'||Number(tag('cd')||1)>1)continue;
  if(show){
   const named=/^(.*?)\s+(\d{1,2})x(\d{1,4})$/.exec(tag('title'));if(!named)continue;
   if(Number(tag('season')||named[2])!==show.season||Number(tag('episode')||named[3])!==show.episode)continue;
   if(tag('imdb')!==imdb&&(plain(named[1]!)!==plain(show.name)||(show.year!==undefined&&Number(tag('year'))>0&&Number(tag('year'))<show.year-1)))continue;
  }else if(tag('imdb')!==imdb)continue;
  seen.add(id);
  // "720p.WEB.H264-SLOT;1080p.WEB.H264-SLOT": the releases it fits
  const release=[tag('title'),tag('release').split(';').map(s=>s.trim()).filter(Boolean).join(' / ')].filter(Boolean).join(' ').slice(0,500);
  out.push({id,language:'pl',release,url:NAPISY24_BASE+'/run/pages/download.php?napisId='+id+'&typ=sr'});
 }
 return out.slice(0,40);
}
export async function napisy24Search(fetcher:typeof fetch,type:string,imdb:string,season:string|undefined,episode:string|undefined,languages:string[]):Promise<PublicSubtitle[]>{
 if(!/^tt\d+$/.test(imdb)||!languages.some(l=>canonicalLanguage(l)==='pl'))return [];
 const s=Number(season),e=Number(episode),series=type==='series';
 if(series&&!(s>0&&e>0))return [];
 const q=new URLSearchParams();let show:Napisy24Show|undefined;
 if(series){
  const meta=await cinemetaMeta(fetcher,'series',imdb);if(!meta?.name)return [];
  show={name:meta.name,...(meta.year?{year:meta.year}:{}),season:s,episode:e};
  q.set('title',meta.name+' '+s+'x'+String(e).padStart(2,'0'));
 }
 else q.set('imdb',imdb);
 const r=await fetcher(NAPISY24_BASE+'/libs/webapi.php?'+q,{headers:NAPISY24_HEADERS,signal:AbortSignal.timeout(8000)});
 if(!r.ok)throw Error('Napisy24 unavailable');
 return napisy24Rows(await r.text(),imdb,show);
}
