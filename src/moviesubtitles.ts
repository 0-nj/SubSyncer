import { canonicalLanguage } from './languages.js';
import type { PublicSubtitle } from './public-sources.js';
import { cinemetaMeta } from './cinemeta.js';
import { nameSimilarity } from './name-similarity.js';
// Moviesubtitles.org: films only, keyless. The site has no IMDb ids: a film is found by its title and year (Cinemeta), its
// page lists every subtitle with a flag per language (ar, br = Brazilian Portuguese, es, en, fr, gr = Greek, ua …), and
// download-N.html redirects to a zip under /files/. Pages are windows-1252/latin-1 in places: read as bytes.
export const MOVIESUBTITLES_BASE='https://www.moviesubtitles.org';
export const MOVIESUBTITLES_HEADERS={'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'};
const FLAG_CODES:Record<string,string>={br:'pt-br',gr:'el',ua:'uk',cz:'cs',jp:'ja',cn:'zh',dk:'da',se:'sv',rs:'sr',ir:'fa',il:'he',kr:'ko',vn:'vi',ee:'et',si:'sl',al:'sq',ba:'bs',mk:'mk'};
const flagLanguage=(flag:string)=>canonicalLanguage(FLAG_CODES[flag]??flag);

async function page(fetcher:typeof fetch,path:string,init:RequestInit={}):Promise<string>{
 const r=await fetcher(MOVIESUBTITLES_BASE+path,{...init,headers:{...MOVIESUBTITLES_HEADERS,...init.headers},signal:AbortSignal.timeout(8000)});
 if(r.status===404)return '';if(!r.ok)throw Error('Moviesubtitles.org unavailable');
 return Buffer.from(await r.arrayBuffer()).toString('latin1');
}
/** "Shawshank Redemption, The (1994)" → title and year, with a trailing article moved back to the front. */
export function moviesubtitlesTitle(text:string):{title:string;year?:number}{
 const m=/^(.*?)\s*\((\d{4})\)\s*$/.exec(text.trim());
 const name=(m?m[1]!:text).replace(/^(.*),\s*(The|A|An)$/i,'$2 $1');
 return {title:name,...(m?{year:Number(m[2])}:{})};
}
const films=new Map<string,{at:number;id:Promise<string|null>}>();
/** The site's id for a film: the search result whose year matches and whose title is closest. */
function filmId(fetcher:typeof fetch,title:string,year?:number):Promise<string|null>{
 const key=title+'|'+(year??''),hit=films.get(key);if(hit&&Date.now()-hit.at<24*3600_000)return hit.id;
 const id=(async()=>{
  const html=await page(fetcher,'/search.php',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'q='+encodeURIComponent(title)});
  const found=[...html.matchAll(/href="\/movie-(\d+)\.html">([^<]{1,200})<\/a>/g)].map(m=>{const t=moviesubtitlesTitle(m[2]!.replace(/&amp;/g,'&'));
   return {id:m[1]!,score:nameSimilarity(title,t.title),year:t.year};})
   .filter(r=>!year||!r.year||Math.abs(r.year-year)<=1);
  found.sort((a,b)=>b.score-a.score||Number(b.year===year)-Number(a.year===year));
  return found[0]&&found[0].score>=0.8?found[0].id:null;
 })();
 id.catch(()=>films.delete(key));films.set(key,{at:Date.now(),id});
 while(films.size>2000)films.delete(films.keys().next().value!);
 return id;
}
/** Subtitle rows of a film page: id, language (from the flag) and release (in brackets after "… subtitles"). */
export function moviesubtitlesRows(html:string):Array<{id:string;language:string;release:string}>{
 const out:Array<{id:string;language:string;release:string}>=[];
 for(const m of html.matchAll(/<a href="\/subtitle-(\d+)\.html"[^>]*>\s*<div class="subtitle">[\s\S]{0,400}?<img src="images\/flags\/([a-z]{2})\.gif"[^>]*>\s*<b>([^<]{1,300})<\/b>/g)){
  const release=/\(([^()]{1,200})\)\s*$/.exec(m[3]!)?.[1]??m[3]!;
  out.push({id:m[1]!,language:flagLanguage(m[2]!),release:release.trim()});
 }
 return out;
}
/** Film subtitles in the given languages (films only; a series asks nothing). */
export async function moviesubtitlesSearch(fetcher:typeof fetch,type:string,imdb:string,languages:string[]):Promise<PublicSubtitle[]>{
 if(type!=='movie'||!/^tt\d+$/.test(imdb))return [];
 const meta=await cinemetaMeta(fetcher,'movie',imdb);if(!meta?.name)return [];
 const id=await filmId(fetcher,meta.name,meta.year);if(!id)return [];
 const wanted=new Set(languages.map(l=>canonicalLanguage(l)));
 return moviesubtitlesRows(await page(fetcher,'/movie-'+id+'.html')).filter(r=>wanted.has(r.language)).slice(0,30)
  .map(r=>({id:r.id,language:r.language,release:r.release,url:MOVIESUBTITLES_BASE+'/download-'+r.id+'.html'}));
}
