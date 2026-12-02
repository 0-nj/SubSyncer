import { canonicalLanguage } from './languages.js';
import type { PublicSubtitle } from './public-sources.js';
import { cinemetaMeta } from './cinemeta.js';
// AltyaziDB (altyazidb.com): Turkish (and some English) subtitles for films and series, keyless. Its IMDb lookup page sits
// behind a bot check, so a title is found with the site search (DLE: index.php?do=search&story=) and confirmed by the IMDb
// id its page carries. Each subtitle row has data-sub-id / data-lang / data-season / data-ep / data-package-versions and a
// signed, expiring download token (data-secure: base64 JSON {id,t,e}); the file comes from a POST to
// /engine/ajax/altyazi_indir.php as a zip. Tokens expire, so the page is read again when a file is downloaded.
export const ALTYAZIDB_BASE='https://altyazidb.com';
const HEADERS={'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'};
const PAGE_BYTES=4_000_000;

async function page(fetcher:typeof fetch,url:string):Promise<string>{
 const r=await fetcher(url,{headers:HEADERS,signal:AbortSignal.timeout(10000)});
 if(r.status===404)return '';if(!r.ok)throw Error('AltyaziDB unavailable');
 const text=await r.text();return text.length>PAGE_BYTES?text.slice(0,PAGE_BYTES):text;
}
const pages=new Map<string,{at:number;url:Promise<string|null>}>();
/** The title's page: a search hit of the right kind (film / dizi) whose page names this IMDb id. */
function titlePage(fetcher:typeof fetch,type:string,imdb:string,name:string):Promise<string|null>{
 const key=type+':'+imdb,hit=pages.get(key);if(hit&&Date.now()-hit.at<24*3600_000)return hit.url;
 const url=(async()=>{
  const kind=type==='series'?'dizi':'film';
  const html=await page(fetcher,ALTYAZIDB_BASE+'/index.php?do=search&subaction=search&story='+encodeURIComponent(name));
  const links=[...new Set([...html.matchAll(new RegExp(`href="(${ALTYAZIDB_BASE.replace(/\./g,'\\.')}/${kind}/\\d+-[a-z0-9-]+\\.html)"`,'g'))].map(m=>m[1]!))].slice(0,4);
  for(const link of links){const body=await page(fetcher,link).catch(()=>'');if(body.includes(imdb))return link;}
  return null;
 })();
 url.catch(()=>pages.delete(key));pages.set(key,{at:Date.now(),url});
 while(pages.size>2000)pages.delete(pages.keys().next().value!);
 return url;
}
export interface AltyaziRow {id:string;language:string;season:number;episodes:number[];release:string;secure?:string}
/** Subtitle rows of a title page (pending uploads left out). */
export function altyazidbRows(html:string):AltyaziRow[]{
 const out:AltyaziRow[]=[];
 for(const m of html.matchAll(/<div id="altyazi-hata-sub-(\d+)" class="[^"]*sub-item-row[^"]*"([^>]{0,4000})>/g)){
  const attr=(name:string)=>new RegExp(`data-${name}="([^"]*)"`).exec(m[2]!)?.[1]??'';
  if(attr('pending')==='1')continue;
  const language=canonicalLanguage(attr('lang'));if(!language)continue;
  const episodes=attr('ep').split(/[,\s]+/).map(Number).filter(n=>Number.isInteger(n)&&n>0);
  out.push({id:m[1]!,language,season:Number(attr('season'))||0,episodes,release:attr('package-versions').split('|').map(s=>s.trim()).filter(Boolean).join(' / ').slice(0,500)});
 }
 // each row's signed download token sits in its action column, after the row's opening tag
 for(const row of out){
  const at=html.indexOf('id="altyazi-hata-sub-'+row.id+'"');const token=/data-secure="([A-Za-z0-9+/=]{20,600})"/.exec(html.slice(at,at+20000))?.[1];
  if(token)row.secure=token;
 }
 return out;
}
/** Subtitles in the given languages: a film's rows, or the requested episode's (a season pack row is left out). */
export async function altyazidbSearch(fetcher:typeof fetch,type:string,imdb:string,season:string|undefined,episode:string|undefined,languages:string[]):Promise<PublicSubtitle[]>{
 if(!/^tt\d+$/.test(imdb)||(type!=='movie'&&type!=='series'))return [];
 const wanted=new Set(languages.map(l=>canonicalLanguage(l)));
 if(!wanted.has('tr')&&!wanted.has('en'))return [];
 const meta=await cinemetaMeta(fetcher,type,imdb);if(!meta?.name)return [];
 const url=await titlePage(fetcher,type,imdb,meta.name);if(!url)return [];
 const s=Number(season),e=Number(episode);
 return altyazidbRows(await page(fetcher,url)).filter(r=>wanted.has(r.language)&&(type==='movie'||r.season===s&&r.episodes.length===1&&r.episodes[0]===e)).slice(0,30)
  .map(r=>({id:r.id,language:r.language,release:r.release||meta.name,url:url+'#sub-'+r.id}));
}
/** The zip for one row: the title page is read again for a fresh token, then the site's download form is posted. */
export async function altyazidbDownload(fetcher:typeof fetch,url:string):Promise<Response>{
 const m=/^(https:\/\/altyazidb\.com\/(?:film|dizi)\/\d+-[a-z0-9-]+\.html)#sub-(\d+)$/.exec(url);if(!m)throw Error('Bad AltyaziDB link');
 const row=altyazidbRows(await page(fetcher,m[1]!)).find(r=>r.id===m[2]);if(!row?.secure)throw Error('AltyaziDB subtitle unavailable');
 let data:{id?:unknown;t?:unknown;e?:unknown};try{data=JSON.parse(Buffer.from(row.secure,'base64').toString('utf8'));}catch{throw Error('AltyaziDB token unreadable');}
 if(String(data.id)!==m[2]||typeof data.t!=='string')throw Error('AltyaziDB token unreadable');
 const body=new URLSearchParams({sub_id:m[2]!,token:data.t,expire:String(data.e??''),secure_req:'1'}).toString();
 const r=await fetcher(ALTYAZIDB_BASE+'/engine/ajax/altyazi_indir.php',{method:'POST',headers:{...HEADERS,'Content-Type':'application/x-www-form-urlencoded',Referer:m[1]!},body,signal:AbortSignal.timeout(15000)});
 if(!r.ok)throw Error('AltyaziDB download failed');
 return r;
}
