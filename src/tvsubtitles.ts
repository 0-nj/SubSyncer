import { canonicalLanguage } from './languages.js';
import type { PublicSubtitle } from './public-sources.js';
import { cinemetaMeta } from './cinemeta.js';
// TVsubtitles.net: TV episodes, matched by show name. Ported from SubSense's TVsubtitlesProvider (MIT, NepiRaw/Stremio-SubSense);
// the site's search moved from search1.php to search2.php since.
export const TVSUBTITLES_BASE='https://www.tvsubtitles.net';
export const TVSUBTITLES_HEADERS={'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'};
// the site's own flag codes that are not ISO 639-1
const FLAG_CODES:Record<string,string>={gr:'el',br:'pt-br',ua:'uk',cn:'zh',jp:'ja',cz:'cs'};
const flagLanguage=(flag:string)=>canonicalLanguage(FLAG_CODES[flag]??flag);
const norm=(s:string)=>s.toLowerCase().replace(/&amp;/g,'&').replace(/[^a-z0-9]+/g,' ').trim();
/** Dice coefficient over letter pairs, as SubSense matches show names. */
export function nameSimilarity(a:string,b:string):number {
 a=norm(a);b=norm(b);if(a===b)return 1;if(a.length<2||b.length<2)return 0;
 const pairs=(s:string)=>{const out=new Set<string>();for(let i=0;i<s.length-1;i++)out.add(s.slice(i,i+2));return out;};
 const x=pairs(a),y=pairs(b);let both=0;for(const p of x)if(y.has(p))both++;
 return 2*both/(x.size+y.size);
}
// 2026-11-30: the site's certificate expired on 2026-11-28 and 12,609 of 12,708 searches failed in a day; its plain
// http:// pages still answer. A bad certificate switches to http for 6 hours (no key goes there, only public subtitle
// text), then https is tried again.
let httpUntil=0;
const BAD_CERT=/CERT_|certificate|UNABLE_TO_VERIFY|SELF_SIGNED|ERR_TLS|DEPTH_ZERO/i;
/** The site's address in use now: https, or http while its certificate is bad. */
export const tvsubtitlesBase=()=>Date.now()<httpUntil?TVSUBTITLES_BASE.replace(/^https:/,'http:'):TVSUBTITLES_BASE;
/** Tests: a fresh site (https again, no pages kept). */
export const _resetTvsubtitlesTls=()=>{httpUntil=0;failures=0;restUntil=0;_resetTvsubtitlesPages();};
// 2026-12-18: every page took 7-12 s to answer, so with 8 s a page 62% of searches (6,036 of 11,249 in a day) timed out
// on the second or third page. A page may take 20 s now, and season, episode and download pages are kept (a search
// abandoned by the source budget still fills them for the next viewer of that show).
// 2026-12-21: pages still took 8-17 s and 226 of 280 failed downloads in two days were our own 15-20 s limit. The site gets
// 40 s in the background (a viewer waits 5 s at most), so the file is stored for the next pick.
export const TVSUBTITLES_TIMEOUT_MS=40_000;
/** After this many network failures in a row the site rests: searches use stored lists, and a pick goes straight to its backup. */
const REST_AFTER=4,REST_MS=3*60_000;
let failures=0,restUntil=0;
const RESET=/ECONNRESET|socket hang up|EPIPE/i,NETWORK=/ECONN|ETIMEDOUT|EPIPE|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|UND_ERR|socket hang up/i;
const described=(err:any)=>[err?.name,err?.code,err?.cause?.code,err?.message].join(' ');
/** One exchange with the site: a dropped connection is tried once more, and a site that keeps failing is left alone a while. */
export async function tvsubtitlesTried<T>(run:()=>Promise<T>):Promise<T> {
 if(Date.now()<restUntil)throw Error('TVsubtitles is resting after repeated failures');
 try{
  let out:T;
  try{out=await run();}catch(err){if(!RESET.test(described(err)))throw err;out=await run();}
  failures=0;return out;
 }catch(err:any){
  if(err?.name==='TimeoutError'||err?.name==='AbortError'||NETWORK.test(described(err))){
   if(++failures>=REST_AFTER){failures=0;restUntil=Date.now()+REST_MS;console.warn(JSON.stringify({event:'tvsubtitles_resting',until:new Date(restUntil).toISOString()}));}
  }
  throw err;
 }
}
const PAGE_TTL_MS=6*3600_000,PAGE_BUDGET_BYTES=16*1024*1024;
const pages=new Map<string,{at:number;text:Promise<string>;bytes:number}>();
let pageBytes=0;
export const _resetTvsubtitlesPages=()=>{pages.clear();pageBytes=0;};
/** A GET page, from memory when fetched in the last 6 hours. A failed fetch is not kept. */
function page(fetcher:typeof fetch,path:string):Promise<string>{
 const hit=pages.get(path);
 if(hit&&Date.now()-hit.at<PAGE_TTL_MS){pages.delete(path);pages.set(path,hit);return hit.text;}
 if(hit){pages.delete(path);pageBytes-=hit.bytes;}
 const entry={at:Date.now(),text:get(fetcher,path),bytes:0};
 pages.set(path,entry);
 entry.text.then(text=>{
  if(pages.get(path)!==entry)return;
  entry.bytes=text.length*2;pageBytes+=entry.bytes;
  for(const [key,old] of pages){if(pageBytes<=PAGE_BUDGET_BYTES)break;if(key===path)continue;pages.delete(key);pageBytes-=old.bytes;}
 },()=>{if(pages.get(path)===entry)pages.delete(path);});
 return entry.text;
}
const get=(fetcher:typeof fetch,path:string,init:RequestInit={}):Promise<string>=>tvsubtitlesTried(()=>getOnce(fetcher,path,init));
const getOnce=async(fetcher:typeof fetch,path:string,init:RequestInit={}):Promise<string>=>{
 const ask=(base:string)=>fetcher(base+path,{...init,headers:{...TVSUBTITLES_HEADERS,...init.headers},signal:AbortSignal.timeout(TVSUBTITLES_TIMEOUT_MS)});
 let r:Response;
 try{r=await ask(tvsubtitlesBase());}
 catch(err:any){
  if(Date.now()<httpUntil||!BAD_CERT.test(String(err?.code??'')+' '+String(err?.cause?.code??'')+' '+String(err?.message??'')))throw err;
  httpUntil=Date.now()+6*3600_000;
  console.warn(JSON.stringify({event:'tvsubtitles_tls_fallback',reason:String(err?.cause?.code??err?.code??err?.message??'').slice(0,60),until:new Date(httpUntil).toISOString()}));
  r=await ask(tvsubtitlesBase());
 }
 if(r.status===404)return '';if(!r.ok)throw Error('TVsubtitles unavailable');return r.text();
};
const shows=new Map<string,{at:number;id:Promise<string|null>}>();
function showId(fetcher:typeof fetch,name:string):Promise<string|null>{
 const hit=shows.get(name);if(hit&&Date.now()-hit.at<24*3600_000)return hit.id;
 const id=(async()=>{
  const html=await get(fetcher,'/search2.php',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'qs='+encodeURIComponent(name)});
  const found=[...html.matchAll(/<a href="\/tvshow-(\d+)\.html">([^<]+)<\/a>/g)].map(m=>({id:m[1]!,score:nameSimilarity(name,m[2]!.replace(/\s*\(\d{4}-\d{4}\)\s*$/,''))}));
  found.sort((a,b)=>b.score-a.score);
  return found[0]&&found[0].score>=0.5?found[0].id:null;
 })();
 id.catch(()=>shows.delete(name));shows.set(name,{at:Date.now(),id});
 while(shows.size>2000)shows.delete(shows.keys().next().value!);
 return id;
}
/** The flag links on one episode's row of a season page: subtitle-N.html, or episode-E-xx.html listing several. */
export function episodeLinks(html:string,season:number,episode:number):Array<{flag:string;href:string}> {
 const label='<td>'+season+'x'+String(episode).padStart(2,'0')+'</td>';
 const at=html.indexOf(label);if(at<0)return [];
 const row=html.slice(at,html.indexOf('</tr>',at)>=0?html.indexOf('</tr>',at):undefined);
 return [...row.matchAll(/<a href="((?:subtitle-\d+|episode-\d+-[a-z]+)\.html)"><img src="images\/flags\/([a-z]+)\.gif"/g)].map(m=>({href:m[1]!,flag:m[2]!}));
}
/** Episode subtitles in the given languages. Rows link straight to a subtitle or to a page of several. */
export async function tvsubtitlesSearch(fetcher:typeof fetch,type:string,imdb:string,season:string|undefined,episode:string|undefined,languages:string[]):Promise<PublicSubtitle[]> {
 if(type!=='series'||!season||!episode||!/^tt\d+$/.test(imdb))return [];
 const meta=await cinemetaMeta(fetcher,'series',imdb);if(!meta)return [];
 const show=await showId(fetcher,meta.name);if(!show)return [];
 const s=Number(season),e=Number(episode),wanted=new Set(languages.map(l=>canonicalLanguage(l)));
 const links=episodeLinks(await page(fetcher,'/tvshow-'+show+'-'+s+'.html'),s,e).filter(l=>wanted.has(flagLanguage(l.flag)));
 const release=meta.name+' S'+String(s).padStart(2,'0')+'E'+String(e).padStart(2,'0');
 const lists=await Promise.all(links.map(async link=>{
  const ids=link.href.startsWith('subtitle-')?[link.href.slice(9,-5)]:[...new Set([...(await page(fetcher,'/'+link.href)).matchAll(/href="\/?subtitle-(\d+)\.html"/g)].map(m=>m[1]!))].slice(0,5);
  return ids.map((id):PublicSubtitle=>({id,language:flagLanguage(link.flag),release,url:tvsubtitlesBase()+'/download-'+id+'.html'}));
 }));
 return lists.flat();
}
/** The zip behind a download-N.html page, whose script spells the file path in four pieces. */
export async function tvsubtitlesZipUrl(fetcher:typeof fetch,id:string):Promise<string> {
 if(!/^\d+$/.test(id))throw Error('Bad TVsubtitles id');
 const html=await page(fetcher,'/download-'+id+'.html');
 const parts=[1,2,3,4].map(n=>new RegExp(`var\\s+s${n}\\s*=\\s*['"]([^'"]*)['"]`).exec(html)?.[1]);
 if(parts.some(p=>p===undefined))throw Error('TVsubtitles download page changed');
 const path=parts.join('');
 if(!/^files\/[^/\\]+\.zip$/i.test(path))throw Error('TVsubtitles download page changed');
 return tvsubtitlesBase()+'/'+path.split('/').map(encodeURIComponent).join('/');
}
