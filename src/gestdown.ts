import { canonicalLanguage, displayLanguage } from './languages.js';
import type { PublicSubtitle } from './public-sources.js';
import { cinemetaMeta } from './cinemeta.js';
// Gestdown is a free API over Addic7ed (TV episodes only). Ported from SubSense's GestdownProvider (MIT, NepiRaw/Stremio-SubSense).
export const GESTDOWN_BASE='https://api.gestdown.info';
const HEADERS={Accept:'application/json','User-Agent':'SubSyncer'};
const shows=new Map<number,{at:number;id:Promise<string|null>}>();
function showId(fetcher:typeof fetch,tvdb:number):Promise<string|null>{
 const hit=shows.get(tvdb);if(hit&&Date.now()-hit.at<24*3600_000)return hit.id;
 const id=(async()=>{
  const r=await fetcher(GESTDOWN_BASE+'/shows/external/tvdb/'+tvdb,{headers:HEADERS,signal:AbortSignal.timeout(8000)});
  if(r.status===404)return null;if(!r.ok)throw Error('Gestdown unavailable');
  const show=((await r.json() as any)?.shows??[])[0];return typeof show?.id==='string'?show.id:null;
 })();
 id.catch(()=>shows.delete(tvdb));shows.set(tvdb,{at:Date.now(),id});
 while(shows.size>2000)shows.delete(shows.keys().next().value!);
 return id;
}
/** Episode subtitles in each language, by the show's TVDB id; Gestdown names languages in English ("Arabic"). */
export async function gestdownSearch(fetcher:typeof fetch,type:string,imdb:string,season:string|undefined,episode:string|undefined,languages:string[]):Promise<PublicSubtitle[]> {
 if(type!=='series'||!season||!episode||!/^tt\d+$/.test(imdb))return [];
 const tvdb=(await cinemetaMeta(fetcher,'series',imdb))?.tvdbId;if(!tvdb)return [];
 const show=await showId(fetcher,tvdb);if(!show)return [];
 const lists=await Promise.all(languages.map(async language=>{
  const url=GESTDOWN_BASE+'/subtitles/get/'+show+'/'+Number(season)+'/'+Number(episode)+'/'+encodeURIComponent(displayLanguage(language,'en'));
  let r=await fetcher(url,{headers:HEADERS,signal:AbortSignal.timeout(8000)});
  // 423: Gestdown is refreshing the show from Addic7ed; one quick retry.
  if(r.status===423){await new Promise(done=>setTimeout(done,500));r=await fetcher(url,{headers:HEADERS,signal:AbortSignal.timeout(8000)});}
  if(r.status===404||r.status===423)return [];if(!r.ok)throw Error('Gestdown unavailable');
  const rows=(await r.json() as any)?.matchingSubtitles;
  return (Array.isArray(rows)?rows:[]).flatMap((s:any):PublicSubtitle[]=>{
   const id=String(s?.subtitleId??'');if(!/^[\w-]{1,64}$/.test(id))return [];
   return [{id,language:canonicalLanguage(language),release:String(s.version??'').slice(0,500),url:GESTDOWN_BASE+'/subtitles/download/'+id}];
  }).slice(0,30);
 }));
 return lists.flat();
}
