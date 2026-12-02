import {canonicalLanguage} from './languages.js';
interface SubtitleRow {id:string;url:string;lang:string;label?:string}
/** Filter only when that language has a measured ready result; never leave it empty. */
export function preferSyncedSubtitles<T>(rows:T[],isReady:(row:T)=>boolean,language:(row:T)=>string):T[]{
 const readyLanguages=new Set(rows.filter(isReady).map(row=>canonicalLanguage(language(row))));
 return readyLanguages.size?rows.filter(row=>!readyLanguages.has(canonicalLanguage(language(row)))||isReady(row)):rows;
}
/** Rank by measured timing rather than label text, then keep prior order within each group. AI rows always come last. */
export function orderSubtitleResults<T extends SubtitleRow>(rows:T[],ready:ReadonlySet<string>,locale:string,preferSynced=false,limits?:{maxResults:number;aiUrls:ReadonlySet<string>;machineUrls?:ReadonlySet<string>;timingTiers?:ReadonlyMap<string,number>}):T[]{
 const original=rows;
 if(preferSynced)rows=preferSyncedSubtitles(rows,row=>ready.has(row.url),row=>row.lang);
 const tier=(row:T)=>ready.has(row.url)?3:limits?.timingTiers?.get(row.url)??1;
 const isAI=(row:T)=>limits?.aiUrls.has(row.url)||limits?.machineUrls?.has(row.url)?1:0;
 let ordered=rows.map((row,index)=>({row,index})).sort((a,b)=>isAI(a.row)-isAI(b.row)||tier(b.row)-tier(a.row)||a.index-b.index);
 if(limits){
  const seen=new Set<string>();
  ordered=ordered.filter(({row})=>{if(seen.has(row.url))return false;seen.add(row.url);return true;});
  const total=limits.maxResults>0?limits.maxResults:Infinity;
  // Keep at most two supplemental AI choices inside the same total, rather
  // than allowing appended AI/fallback rows to exceed Maximum results.
  const selectedAI=new Set(ordered.filter(({row})=>limits.aiUrls.has(row.url)).slice(0,Math.min(2,total)).map(({row})=>row.url));
  let regular=0;
  ordered=ordered.filter(({row})=>limits.aiUrls.has(row.url)?selectedAI.has(row.url):regular++<total-selectedAI.size);
 }
 if(ordered.length===original.length&&ordered.every((item,index)=>item.row===original[index]))return rows;
 return ordered.map(({row},index)=>{
  let rank=String(index+1).padStart(String(ordered.length).length,'0');if(locale==='ar')rank=rank.replace(/\d/g,n=>'٠١٢٣٤٥٦٧٨٩'[Number(n)]!);
  const number=(value:string)=>value.replace(/^((?:🤖|✍🏻)\s*)?[0-9٠-٩]+\.(?=\s)/,(_match,prefix:string|undefined)=>(prefix??'')+rank+'.');
  return {...row,id:number(row.id),...(row.label?{label:number(row.label)}:{})};
 });
}

const AR_DIGITS='٠١٢٣٤٥٦٧٨٩';
/** Digits in the install's choice. Latin: every ٠-٩. Arabic: standalone numbers only (rank, %, seconds), so file names (2160p, x264, S01E02) keep theirs. */
export function convertDigits(text:string,digits:'arabic'|'latin'):string{
 return digits==='latin'?text.replace(/[\u0660-\u0669]/g,d=>String(d.charCodeAt(0)-0x660))
  :text.replace(/(?<![\p{L}\p{N}._-])\d+(?:[.,]\d+)?(?![\p{L}\p{N}_-]|[.,]\p{L})/gu,n=>n.replace(/\d/g,d=>AR_DIGITS[Number(d)]!));
}
/** A list row's label (and its id when the id is that label) in the install's digits; unset keeps the description language's own. */
export function labelDigits<T extends SubtitleRow>(row:T,digits?:'arabic'|'latin'):T{
 if(!digits||!row.label)return row;
 const label=convertDigits(row.label,digits);
 return label===row.label?row:{...row,label,...(row.id===row.label?{id:label}:{})};
}
