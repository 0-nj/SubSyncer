import { canonicalLanguage } from './languages.js';
import type { PublicSubtitle } from './public-sources.js';
import { cinemetaMeta } from './cinemeta.js';
import { nameSimilarity } from './name-similarity.js';
// Subtitulamos.tv: TV series in English and Spanish (Spain and Latin America), plus some French, Catalan and Galician.
// Keyless and open source (github.com/subtitulamos/subtitulamos). /search/query?q= gives show ids; /shows/N opens its latest
// episode, whose season and episode pickers link to the others; each episode lists versions per language with a
// plain-SRT download (/subtitles/N/download). Translations still in progress (progress_NN under 100) are left out.
export const SUBTITULAMOS_BASE='https://www.subtitulamos.tv';
const HEADERS={'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'};
const LANGUAGE_NAMES:Record<string,string>={'english':'en','español (españa)':'es','español (latinoamérica)':'es','français':'fr','català':'ca','galego':'gl'};

async function get(fetcher:typeof fetch,path:string):Promise<{url:string;text:string}>{
 const r=await fetcher(SUBTITULAMOS_BASE+path,{headers:HEADERS,signal:AbortSignal.timeout(8000),redirect:'follow'});
 if(r.status===404)return {url:'',text:''};if(!r.ok)throw Error('Subtitulamos unavailable');
 return {url:r.url,text:await r.text()};
}
const shows=new Map<string,{at:number;id:Promise<number|null>}>();
function showId(fetcher:typeof fetch,name:string):Promise<number|null>{
 const hit=shows.get(name);if(hit&&Date.now()-hit.at<24*3600_000)return hit.id;
 const id=(async()=>{
  const {text}=await get(fetcher,'/search/query?q='+encodeURIComponent(name));
  let rows:Array<{show_id:number;show_name:string}>=[];try{rows=JSON.parse(text);}catch{return null;}
  const found=(Array.isArray(rows)?rows:[]).filter(r=>Number.isSafeInteger(r?.show_id)&&typeof r?.show_name==='string')
   .map(r=>({id:r.show_id,score:nameSimilarity(name,r.show_name)})).sort((a,b)=>b.score-a.score);
  return found[0]&&found[0].score>=0.8?found[0].id:null;
 })();
 id.catch(()=>shows.delete(name));shows.set(name,{at:Date.now(),id});
 while(shows.size>2000)shows.delete(shows.keys().next().value!);
 return id;
}
/** The link a picker (season-choices / episode-choices) gives for a number. */
export function pickerLink(html:string,picker:'season'|'episode',n:number):string|undefined{
 const at=html.indexOf('id="'+picker+'-choices"');if(at<0)return undefined;
 const block=html.slice(at,html.indexOf('</div>',at));
 for(const m of block.matchAll(/<a href="(\/episodes\/\d+\/[a-z0-9-]+)" class="choice[^"]*">\s*(\d+)\s*<\/a>/g))if(Number(m[2])===n)return m[1];
 return undefined;
}
/** Finished versions on an episode page: download id, language and release name. */
export function subtitulamosVersions(html:string):Array<{id:string;language:string;release:string}>{
 const out:Array<{id:string;language:string;release:string}>=[];
 for(const block of html.split('<div class="language-container').slice(1)){
  const name=/language-name"\s+data-lang-id="\d+">([^<]+)</.exec(block)?.[1]?.trim().toLowerCase();
  const language=name&&LANGUAGE_NAMES[name];if(!language)continue;
  for(const version of block.split('<div class="version-container').slice(1)){
   const id=/href="\/subtitles\/(\d+)\/download"/.exec(version)?.[1];if(!id)continue;
   const progress=/progress_(\d{1,3})\b/.exec(version);if(progress&&Number(progress[1])<100)continue;
   const release=/<p class="text tiny spaced bold">([^<]{1,200})<\/p>/.exec(version)?.[1]?.trim()??'';
   out.push({id,language:canonicalLanguage(language),release});
  }
 }
 return out;
}
/** Episode subtitles in the given languages (series only). */
export async function subtitulamosSearch(fetcher:typeof fetch,type:string,imdb:string,season:string|undefined,episode:string|undefined,languages:string[]):Promise<PublicSubtitle[]>{
 const s=Number(season),e=Number(episode);
 if(type!=='series'||!/^tt\d+$/.test(imdb)||!(s>0)||!(e>0))return [];
 const wanted=new Set(languages.map(l=>canonicalLanguage(l)));
 if(![...wanted].some(l=>Object.values(LANGUAGE_NAMES).includes(l)))return [];
 const meta=await cinemetaMeta(fetcher,'series',imdb);if(!meta?.name)return [];
 const id=await showId(fetcher,meta.name);if(id===null)return [];
 const latest=await get(fetcher,'/shows/'+id);if(!latest.text)return [];
 const seasonPath=pickerLink(latest.text,'season',s);if(!seasonPath)return [];
 const seasonPage=seasonPath&&latest.url.endsWith(seasonPath)?latest:await get(fetcher,seasonPath);
 const episodePath=pickerLink(seasonPage.text,'episode',e);if(!episodePath)return [];
 const page=seasonPage.url.endsWith(episodePath)?seasonPage:await get(fetcher,episodePath);
 const name=meta.name+' '+s+'x'+String(e).padStart(2,'0');
 return subtitulamosVersions(page.text).filter(v=>wanted.has(v.language)).slice(0,20)
  .map(v=>({id:v.id,language:v.language,release:(name+' '+v.release).trim(),url:SUBTITULAMOS_BASE+'/subtitles/'+v.id+'/download'}));
}
