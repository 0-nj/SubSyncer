import { canonicalLanguage } from './languages.js';
import type { PublicSubtitle } from './public-sources.js';
export const YIFY_BASE='https://yifysubtitles.ch';
export const YIFY_HEADERS={'User-Agent':'Mozilla/5.0 (compatible; SubSyncer/1.2)','Referer':YIFY_BASE+'/'};
/** YIFY is opt-in per server (YIFY_SOURCE=true); it was removed in 1.5 and stays off by default. */
export const yifyEnabled=()=>process.env.YIFY_SOURCE?.trim().toLowerCase()==='true';
/**
 * Testing switches. ONLY_SOURCES (comma list) turns every other source off; DISABLED_SOURCES turns the
 * named ones off. Names: yify, upstream, subtitlecat, community, gestdown, tvsubtitles, animetosho, tsukihime, aninzb, thesubtitledb, subdl, subsource, opensubtitles,
 * wyzie (built-in regular rows, no Charlie), wyzie-byok, wyzie-ai, ai (install's own), shared.
 */
const sourceList=(raw:string|undefined)=>{raw=raw?.trim().toLowerCase();return raw?new Set(raw.split(',').map(s=>s.trim()).filter(Boolean)):null;};
export const onlySources=()=>sourceList(process.env.ONLY_SOURCES);
export const disabledSources=()=>sourceList(process.env.DISABLED_SOURCES);
export const sourceAllowed=(name:string)=>{const only=onlySources();return (!only||only.has(name))&&!disabledSources()?.has(name);};
function unescapeHtml(s:string):string {
 return s.replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#39;|&apos;/g,"'").replace(/&nbsp;/g,' ').replace(/&#(?:x([a-f\d]+)|(\d+));/gi,(_,hex,dec)=>String.fromCodePoint(Math.min(parseInt(hex??dec,hex?16:10)||0,0x10ffff)));
}
/** Rows of a /movie-imdb/<id> page: language cell, then a link whose text lists the releases. */
export function yifyRows(html:string,language:string):PublicSubtitle[] {
 const results:PublicSubtitle[]=[],seen=new Set<string>();
 for(const row of html.matchAll(/<tr\b[^>]*data-id="(\d+)"[^>]*>([\s\S]*?)<\/tr>/gi)) {
  const lang=/<span class="sub-lang">([^<]+)<\/span>/i.exec(row[2]!)?.[1];
  const link=/<a href="\/subtitles\/([a-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(row[2]!);
  if(!lang || !link || seen.has(link[1]!) || canonicalLanguage(unescapeHtml(lang))!==canonicalLanguage(language)) continue;
  seen.add(link[1]!);
  const releases=unescapeHtml(link[2]!.replace(/<span[^>]*>[\s\S]*?<\/span>/gi,'').replace(/<br\s*\/?>/gi,'\n').replace(/<[^<>]*>/g,'')).split('\n').map(s=>s.trim()).filter(Boolean);
  results.push({id:link[1]!,language:canonicalLanguage(language),release:releases.join(' / ').slice(0,500),url:YIFY_BASE+'/subtitle/'+link[1]+'.zip'});
  if(results.length===40) break;
 }
 return results;
}
/** YIFY lists movies only, by IMDb id. */
export async function yifySearch(fetcher:typeof fetch,type:string,imdb:string,language:string):Promise<PublicSubtitle[]> {
 if(type!=='movie' || !/^tt\d+$/.test(imdb)) return [];
 const r=await fetcher(YIFY_BASE+'/movie-imdb/'+imdb,{headers:YIFY_HEADERS,signal:AbortSignal.timeout(12000)});
 if(r.status===404) return [];
 if(!r.ok) throw Error('YIFY unavailable');
 return yifyRows(await r.text(),language);
}
/** Drop every source ONLY_SOURCES does not name, or DISABLED_SOURCES names, from one request's configuration. */
export function restrictSources<C extends import('./config.js').Config>(c:C):C {
 if(!onlySources()&&!disabledSources())return c;
 return {...c,upstreamBases:sourceAllowed('upstream')?c.upstreamBases:[],subtitlecat:c.subtitlecat&&sourceAllowed('subtitlecat'),
  communityToken:sourceAllowed('community')?c.communityToken:undefined,subdlApiKey:sourceAllowed('subdl')?c.subdlApiKey:undefined,
  subsourceApiKey:sourceAllowed('subsource')?c.subsourceApiKey:undefined,wyzieApiKey:sourceAllowed('wyzie-byok')?c.wyzieApiKey:undefined,
  opensubtitlesApiKey:sourceAllowed('opensubtitles')?c.opensubtitlesApiKey:undefined,ai:sourceAllowed('ai')?c.ai:undefined};
}
