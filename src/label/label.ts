import { reliableTiming, timingPercent, timingReady,partialTiming } from './timing.js';
import { displayLanguage, canonicalLanguage, languageFlag } from '../languages.js';
import { PHRASES } from './phrases.js';
import { aioTemplateHides, isAioTemplate, renderAioTemplate, type FormatData } from './aio-format.js';
import {compactSubtitleFilename,normalizeResolution} from '../subtitle-filename.js';
/** Labels: `lang` stays a language code; ranking and release details go in `label`. */
import { isCustomFormat } from './presets.js';
import type { Candidate } from '../types.js';

const LANG_NAMES: Record<string, string> = {
  eng: 'English',
  en: 'English',
  spa: 'Spanish',
  fre: 'French',
  fra: 'French',
  ger: 'German',
  deu: 'German',
  ita: 'Italian',
  por: 'Portuguese',
  rus: 'Russian',
  ar: 'Arabic',
  arabic: 'Arabic',
  ara: 'Arabic',
  urd: 'Urdu',
  hin: 'Hindi',
  jpn: 'Japanese',
  kor: 'Korean',
  chi: 'Chinese',
  zho: 'Chinese',
};

export function languageName(lang: string): string {
  const key = lang.toLowerCase().trim();
  return LANG_NAMES[key] ?? (key.charAt(0).toUpperCase() + key.slice(1));
}

/** Short note describing how well a verified candidate lines up. */
function timingNote(c: Candidate): string | undefined {
  if(c.raw.sharedSync===true&&c.raw.syncCorrected===true&&timingReady(c.verification,true))return 'sync fixed';
  const v = c.verification;
  if (!v?.ok) return undefined;
  if (c.reasons.includes('timing corrected')&&timingReady(v,true)) return 'sync fixed';
  // Within a second throughout counts as synced even when the exact offset is ambiguous.
  if (v.withinSecond===true&&timingReady(v,true)) return 'in sync';
  if (!reliableTiming(v)||(v.agreement??0)<.6) return undefined;
  if (v.differentCut || v.groupConsistent === false) return undefined;

  if (v.rate !== undefined && (Math.abs(v.rate - 1) > 0.005 ||
    (Math.abs(v.rate - 1) > 0.000001 && (v.maxMovement ?? 0) >= 0.3))) return 'drifts';
  if (v.offset !== undefined && Math.abs(v.offset) >= .3) {
    return `timing confirmed ${v.offset > 0 ? '+' : ''}${v.offset.toFixed(1)}s`;
  }
  if (timingReady(v)) return v.timingSource==='release'||v.timingSource==='identity'?'timing match':'in sync';
  return undefined;
}

/** Explain uncertainty without implying that an unchecked subtitle is broken. */
export function timingDescription(c:Candidate):string {
 const note=timingNote(c);if(note)return note;
 const v=c.verification;
 if(v?.timingAnchored&&v.differentCut)return 'timing mismatch · different cut';
 // A distinct promising alignment is partial evidence until the full checks pass.
 if(partialTiming(v))return 'partial match';
 if(c.raw.selectionRecheck===true)return 'timing unconfirmed · checks when selected';
 if(v?.timingAnchored&&v.agreement!==undefined)return 'timing unconfirmed · alignment uncertain';
 if(c.raw.timingContext==='missing-video-details')return 'timing unconfirmed · video details missing';
 if(c.raw.timingContext==='reference-timeout')return 'timing unconfirmed · reference not ready';
 if(c.raw.timingContext==='reference-unavailable')return 'timing unconfirmed · no timing reference';
 return 'timing unconfirmed';
}

/** Display-only indicators; never use label text to authorize timing repair. */
function timingDisplay(description:string,locale:string,guess=false):string {
 const green=['in sync','sync fixed','drift fixed','timing match'].includes(description);
 // Timed from a TorBox file guessed for an app that named none: orange, and says so.
 if(green&&guess)return '🟠 '+localize(description,locale)+(locale==='ar'?' (ملف TorBox مُخمَّن)':' ('+phrase('TorBox file guessed',locale)+')');
 const indicator=description.startsWith('timing mismatch')?'🔴':green?'🟢':'🟡';
 // Shown as plain "unconfirmed" (2026-12-05); the description itself keeps its full name.
 return indicator+' '+localize(description.replace(/^timing unconfirmed/,'unconfirmed'),locale);
}
/** Filename match colour: 0–35 red, 36–60 yellow, 61–79 orange, 80–100 green. */
export function matchDot(n:number):string{return n<=35?'🔴':n<=60?'🟡':n<80?'🟠':'🟢';}
/** "🟢 92% match" for rows timed by filename only; undefined when timing was measured (presets show no timing percent). */
function filenameMatchText(c:Candidate,locale:string):string|undefined{
 const percent=resultPercent(c);if(!percent.filename)return undefined;
 const n=Number(/^(\d{1,3})%/.exec(percent.text)?.[1]);if(!Number.isFinite(n))return undefined;
 const text=locale==='en'?n+'% match':locale==='ar'?localize(n+'% ',locale)+'تطابق':localize(n+'% filename match',locale);
 return matchDot(n)+' '+text;
}

/** Row text, e.g. `English · Erai-raws · exact file match` or `English · SDH · +2.5s`. */
export function buildLabel(c: Candidate, index: number, total: number, locale: string = 'en'): string {
  // Our own phrases are localized; release groups and provider names are shown as they are.
  const own = (text: string) => localize(text, locale);
  const parts: string[] = [locale === 'en' ? languageName(c.raw.lang) : displayLanguage(c.raw.lang, locale)];

  const reasons = c.reasons.filter((r) => r !== 'SDH');
  if (reasons.length > 0) parts.push(own(reasons.slice(0, 2).join(' ')));
  else if (c.parsed.group) parts.push(c.parsed.group);
  else if (c.parsed.source) parts.push(c.parsed.source.toUpperCase());

  if (c.parsed.sdh) parts.push(own('SDH'));
  if (c.raw.machineTranslated === true) parts.push(own('machine translated'));

  const note = timingNote(c);
  if (note) parts.push(timingDisplay(note,locale,c.raw.videoGuess===true));

  // A short rank prefix keeps the intended order obvious even if a client
  // re-sorts the list on its own.
  const width = String(total).length;
  const rank = String(index + 1).padStart(width, '0');
  const source = c.raw.upstream ?? c.raw.source;
  if (source) parts.push(String(source));
  return `${own(rank)}. ${parts.join(' · ')}`;
}

/** Rank prefix for `label`, a free-text Stremio field that is not mapped through a language dictionary. */
function rankPrefix(index:number,total:number,locale:string):string {
  const rank=String(index+1).padStart(String(Math.max(total,index+1)).length,'0');
  return (locale==='ar'?rank.replace(/\d/g,n=>'٠١٢٣٤٥٦٧٨٩'[Number(n)]!):rank)+'.';
}
function qualityParts(release:string,source?:string,resolution?:string):string[] {
  const parsedResolution=normalizeResolution(resolution||/\b(\d{3,4}p|4k|uhd)\b/i.exec(release)?.[1]);
  const quality=parsedResolution==='unknown'?undefined:parsedResolution;
  const format=/WEB[ ._-]*DL/i.test(release)?'WEB-DL':/WEB[ ._-]*RIP/i.test(release)?'WEBRip':/blu[ ._-]?ray/i.test(release)?'BLURAY':source?.toUpperCase();
  return [format,quality].filter(Boolean) as string[];
}
function arabicQuality(value:string):string {
  if(normalizeResolution(value)!=='unknown')return normalizeResolution(value);
  const map:Record<string,string>={'WEB-DL':'ويب ديل','WEBRip':'ويب ريب','WEB':'ويب','BLURAY':'بلوراي','HDTV':'اتش دي تي في','DVD':'دي في دي','1080p':'فل اتش دي','720p':'اتش دي','2160p':'فور كي','4K':'فور كي','480p':'اس دي'};
  return map[value]||'نسخة غير معروفة';
}
/** `language` is the AI target (the install's subtitle language), not always Arabic. */
export function buildAIResultLabel(provider:string,release:string,locale:string,index:number,total:number,notes:string[]=[],format?:string,language='ar'):string {
  const name=provider==='gemini'?'Gemini':'OpenRouter';
  if(format){
    const label=formatResultLabel({raw:{id:'ai',lang:language,url:'',title:release,fileName:release,source:name,machineTranslated:true},parsed:{sdh:false,dub:false,parser:'none',confidence:0},releaseText:release,score:0,reasons:[]},index,total,locale,format);
    // The user's own template is shown exactly as written; only SubSyncer presets add the provider.
    return isCustomFormat(format)||/[🤖]/u.test(label)||label.toLowerCase().includes(name.toLowerCase())?label:label+' · '+name+' AI';
  }
  const rank=rankPrefix(index,total,locale);
  if(locale==='ar') {
    return [rank+' '+displayLanguage(language,'ar'),name,'ترجمة آلية',timingDisplay('timing unconfirmed',locale),...notes.map(note=>localize(note,locale))].join(' · ');
  }
  const title=/^tt\d+(?::\d+:\d+)?$/.test(release)?localize('unknown release',locale):release;
  return [rank+' AI',name,title,timingDisplay('timing unconfirmed',locale),...notes.map(note=>localize(note,locale))].filter(Boolean).join(' . ');
}
/** Wyzie's cache state remains visible even in compact result formats. */
export function buildWyzieAIResultLabel(cached:boolean,locale:string,timing='timing unconfirmed',index?:number,total=1,format?:string):string {
 if(!cached&&isCustomFormat(format))return formatResultLabel({raw:{id:'wyzie-ai',lang:'ar',url:'',title:'Wyzie AI',source:'Wyzie AI',machineTranslated:true},parsed:{sdh:false,dub:false,parser:'none',confidence:0},releaseText:'Wyzie AI',score:0,reasons:[]},index??0,Math.max(total,(index??0)+1),locale,format!);
 const name=(index===undefined?'':rankPrefix(index,total,locale)+' ')+'Wyzie AI';
 return [name,cached?(locale==='ar'?'محفوظة':capital(phrase('cached',locale))):(locale==='ar'?'إنشاء':phrase('Generate',locale)),...(!cached?[locale==='ar'?'٢٥ رصيدًا':'25 '+phrase('credits',locale)]:[]),timingDisplay(timing,locale)].join(' · ');
}
/** Keep filename affinity explicitly separate from measured timing agreement. */
function resultPercent(c:Candidate):{text:string;filename:boolean} {
 const timing=timingPercent(c.verification);
 if(timingReady(c.verification,true)&&timing!=='?%')return {text:timing,filename:false};
 if(Number.isFinite(c.filenameMatch))return {text:Math.round(Math.max(0,Math.min(100,c.filenameMatch!)))+'% filename match',filename:true};
 return {text:'?%',filename:false};
}
export function buildRowLabel(c:Candidate,index:number,total:number,locale:string='en',format?:string):string {
  const percent=resultPercent(c);
  if(c.raw.wyzieAiCached===true&&!format)return buildWyzieAIResultLabel(true,locale,timingDescription(c),index,total)+((m=>m?' · '+m:'')(filenameMatchText(c,locale)));
  if(format)return formatResultLabel(c,index,total,locale,format);
  const notes:string[]=[];
  const provider=c.raw.sharedAi===true&&['gemini','openrouter'].includes(String(c.raw.aiProvider))?String(c.raw.aiProvider):undefined;
  if(provider)notes.push('cached');
  else if(c.raw.machineTranslated===true)notes.push('machine translated');

  if(c.parsed.sdh)notes.push('SDH');
  if(c.reasons.includes('timing corrected')&&timingReady(c.verification,true))notes.push(timingDisplay(c.verification?.rate!==undefined&&Math.abs(c.verification.rate-1)>.005?'drift fixed':'sync fixed',locale,c.raw.videoGuess===true));
  // A filename match only appears on unconfirmed rows, so it replaces the "🟡 unconfirmed" label there (2026-12-05).
  else if(!(filenameMatchText(c,locale)&&timingDescription(c).startsWith('timing unconfirmed')))notes.push(timingDisplay(timingDescription(c),locale,c.raw.videoGuess===true));
  if(c.reasons.includes('timing corrected')&&timingReady(c.verification,true)&&c.verification?.offset!==undefined&&Math.abs(c.verification.offset)>=.1)notes.push(`${c.verification.offset>0?'+':''}${c.verification.offset.toFixed(1)}s`);
  if(c.verification?.timingSource==='embedded'&&(c.reasons.includes('timing corrected')||timingNote(c)==='in sync'))notes.push(c.verification.speechTiming===true?'synced by audio':'video timing reference');
  const match=filenameMatchText(c,locale);
  if(c.raw.sharedSync===true)return [rankPrefix(index,total,locale)+' SubSyncer Sync',...(c.raw.syncResolution==='unknown'?[locale==='ar'?'غير معروف':phrase('Unknown',locale)]:qualityParts(c.releaseText,c.parsed.source,c.parsed.resolution).map(q=>locale==='ar'?arabicQuality(q):q)),...notes.map(note=>localize(note,locale)),...(match?[match]:[])].join(' · ');
  if(provider){const release=String(c.raw.releaseName||c.raw.title||c.releaseText||'unknown release');return [rankPrefix(index,total,locale)+' SubSyncer AI',locale==='ar'?'ترجمة آلية':provider==='gemini'?'Gemini':'OpenRouter',locale==='ar'?undefined:release==='unknown release'?localize(release,locale):release,...notes.map(note=>localize(note,locale)),match].filter(Boolean).join(' · ');}
  const quality=qualityParts(c.releaseText,c.parsed.source,c.parsed.resolution);
  if(locale==='ar')return [rankPrefix(index,total,locale)+' '+displayLanguage(c.raw.lang,'ar'),...notes.map(note=>localize(note,locale)),...(match?[match]:[])].join(' · ');
  const names=[c.raw.title,c.releaseText!==c.raw.id?c.parsed.title:undefined,c.raw.releaseName];
  const title=names.find(n=>typeof n==='string'&&n.trim()&&!/^(tt\d+(?::\d+:\d+)?|[\w-]+:\d+|[a-f0-9]{20,64})$/i.test(n.trim()))||localize('unknown release',locale);
  return [rankPrefix(index,total,locale)+' '+title,...quality,...notes.map(note=>localize(note,locale)),...(match?[match]:[])].join(' . ');
}

/** One phrase in the description language; English when the language has none. */
export function phrase(text:string,locale:string):string{return PHRASES[locale]?.[text]??text;}
const capital=(text:string)=>text.charAt(0).toUpperCase()+text.slice(1);
const OWN_PHRASES=new Set(['Unknown','Generate','credits','TorBox file guessed','video file says','Example Movie']);
const phrasePatterns=new Map<string,RegExp>();
function localize(text:string,locale:string):string {
 if(locale==='en') return text;
 if(locale!=='ar'){
  const table=PHRASES[locale];if(!table)return text;
  // One pass, longest phrase first, so a translated phrase is never translated again.
  let pattern=phrasePatterns.get(locale);
  if(!pattern){pattern=new RegExp(Object.keys(table).filter(k=>!OWN_PHRASES.has(k)).sort((a,b)=>b.length-a.length).map(k=>k==='cached'?'\\bcached\\b':k.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|'),'g');phrasePatterns.set(locale,pattern);}
  return text.replace(pattern,m=>table[m]??m);
 }
 text=text.split('filename match').join('تطابق اسم الملف');
 const timingTranslations:Record<string,string>={'timing mismatch':'التوقيت غير مطابق','different cut':'نسخة مونتاج مختلفة','partial match':'تطابق جزئي','checks when selected':'يُفحص عند الاختيار','alignment uncertain':'تطابق التوقيت غير مؤكد','video details missing':'بيانات الفيديو غير متوفرة','reference not ready':'مرجع التوقيت غير جاهز','no timing reference':'لا يوجد مرجع للتوقيت'};
 for(const [en,ar] of Object.entries(timingTranslations))text=text.split(en).join(ar);
 text=text.replace(/\bcached\b/g,'محفوظة');
 const translations:Record<string,string>={ 'timing match':'تطابق التوقيت','video timing reference':'التوقيت من الفيديو','synced by audio':'مزامنة بالصوت','machine translated':'ترجمة آلية','timing confirmed':'توقيت مؤكد','timing unconfirmed':'توقيت غير مؤكد','timing corrected':'تم تصحيح التوقيت','ads removed':'تمت إزالة الإعلانات','HI tags removed':'تمت إزالة وصف الأصوات','encoding fixed':'تم إصلاح الترميز','caps fixed':'تم إصلاح الأحرف','OCR fixed':'تم إصلاح النص','overlaps merged':'تم دمج التداخلات','exact file match':'تطابق الملف تمامًا','exact match':'تطابق تام','episode match':'تطابق الحلقة','arc match':'تطابق الجزء','in sync':'توقيت مؤكد','drifts':'انحراف في التوقيت','drift fixed':'تم إصلاح الانحراف','sync fixed':'تمت المزامنة','unknown release':'نسخة غير معروفة','SDH':'وصف الأصوات','unconfirmed':'غير مؤكد'};
 for(const [a,b] of Object.entries(translations)) text=text.split(a).join(b);
 return text.replace(/([+-]?\d+\.\d+)s\b/g,'$1 ث').replace(/\d/g,n=>'٠١٢٣٤٥٦٧٨٩'[Number(n)]!);
}

/** Mark machine translations (🤖) only when a preset format hides the provider (user templates are never marked); human rows are never marked,
 *  so a template without emojis stays exactly as written. Shared by setup previews. */
export function decorateFormatterOrigin(format:string,label:string,language:string,ai:boolean,hasSource=true):string {
 if(!ai)return label;
 if((format.includes('{source}')&&hasSource)||/\b(?:subdl|subsource|opensubtitles|wyzie|openrouter|gemini|subtitlecat)\b/i.test(format))return label;
 if(/🤖/u.test(label))return label;
 const marker='🤖';
 if(format.includes('{language}')&&label.includes(language))return label.replace(language,language+' ('+marker+')');
 if(/العربية|Arabic/.test(format))return label.replace(/العربية|Arabic/,word=>word+' ('+marker+')');
 return marker+' '+label;
}

/** Values for {subtitle.*}. filenameMatch is kept even when a measured timing percent exists,
 *  so rules such as {subtitle.filenameMatch::<66[...]} work on every row that has a release name. */
function formatterData(c:Candidate,fields:Record<string,string>,percent:{text:string;filename:boolean}):FormatData {
 const number=Number(/^(\d{1,3})%/.exec(percent.text)?.[1]);
 const nameMatch=Number.isFinite(c.filenameMatch)?Math.round(Math.max(0,Math.min(100,c.filenameMatch!))):undefined;
 const source=c.raw.upstream||c.raw.source?fields.source:undefined;
 return {rank:fields.rank,total:fields.total,language:fields.language,languageCode:canonicalLanguage(c.raw.lang),languageEmoji:languageFlag(c.raw.lang),
  title:c.raw.title||c.parsed.title?fields.title:undefined,filename:fields.filename||undefined,source,provider:source,
  quality:fields.quality||undefined,resolution:c.parsed.resolution||undefined,sync:fields.syncLabel,synced:timingReady(c.verification,true),
  percent:!percent.filename&&Number.isFinite(number)?number:undefined,percentText:percent.text==='?%'?undefined:fields.percentText,
  filenameMatch:nameMatch,ai:c.raw.machineTranslated===true||c.raw.sharedAi===true||c.raw.wyzieAiCached===true||c.raw.providerAi===true,
  hearingImpaired:c.parsed.sdh===true||c.raw.hearingImpaired===true,hashMatch:c.raw.moviehash===true||typeof c.raw.moviehash==='string',audioSync:c.verification?.speechTiming===true&&timingReady(c.verification,true)};
}
/** True when a formatter template asks to leave this row out ({tools.hideResult}). */
export function formatterHidesResult(c:Candidate,index:number,total:number,locale:string,format:string|undefined):boolean {
 if(!format||!isAioTemplate(format)||!format.includes('hideResult'))return false;
 return aioTemplateHides(format,formatterData(c,resultFields(c,index,total,locale),resultPercent(c)));
}
function resultFields(c:Candidate,index:number,total:number,locale:string):Record<string,string> {
 const percent=resultPercent(c);
 return {total:String(total),
  rank:rankPrefix(index,total,locale).replace(/\.$/,''),
  language:displayLanguage(c.raw.lang,locale),
  title:String(c.raw.title||c.parsed.title||localize('unknown release',locale)),
  filename:String(c.raw.displayFilename||compactSubtitleFilename(String(c.raw.fileName||c.raw.releaseName||c.releaseText||''))),
  source:String(c.raw.upstream||c.raw.source||localize('unknown release',locale)),
  quality:c.raw.sharedSync===true&&c.raw.syncResolution==='unknown'?(locale==='ar'?'غير معروف':phrase('Unknown',locale)):qualityParts(c.releaseText,c.parsed.source,c.parsed.resolution).map(value=>locale==='ar'?arabicQuality(value):value).join(' '),
  // Built-in formats: the filename match replaces "🟡 unconfirmed" (custom templates still get it through syncLabel).
  sync:filenameMatchText(c,locale)&&timingDescription(c).startsWith('timing unconfirmed')?'':timingDisplay(timingDescription(c),locale,c.raw.videoGuess===true),
  syncLabel:timingDisplay(timingDescription(c),locale,c.raw.videoGuess===true),
  // Presets' {percent}: filename match only ("🟢 92% match"); timing percent only through custom {subtitle.percent}/{subtitle.percentText}.
  percent:filenameMatchText(c,locale)??(percent.text==='?%'?localize('?%',locale):''),
  percentText:percent.filename?(filenameMatchText(c,locale)?.replace(/^\S+ /,'')??localize('?%',locale)):localize(percent.text==='?%'?'?%':percent.text+' timing match',locale),
 };
}
export function formatResultLabel(c:Candidate,index:number,total:number,locale:string,format:string,includeOrigin=true):string {
 // Only SubSyncer's presets mark AI rows; a template the user wrote decides everything shown (2026-12-06).
 if(isCustomFormat(format))includeOrigin=false;
 const percent=resultPercent(c);
 const fields=resultFields(c,index,total,locale);
 // AIOStreams-style templates ({subtitle.language::upper}, conditions, groups): the author decides everything shown.
 if(isAioTemplate(format)){
  const data=formatterData(c,fields,percent);
  const label=renderAioTemplate(format,data)||fields.language!;
  // A template that never mentions AI or the source still marks machine translations, as the old formats do.
  return includeOrigin&&!/subtitle\.(?:ai|source|provider)\b/i.test(format)?decorateFormatterOrigin('',label,fields.language!,data.ai===true,false):label;
 }
 // Split the template before inserting values: periods, pipes and middle dots
 // inside release names are content, not formatter separators.
 const parts=format.split(/(\s*[·|]\s*|\s+\.\s+)/);
 const field=/\{(rank|language|title|filename|source|quality|sync|percent)\}/g;
 const output:string[]=[];
 for(let i=0;i<parts.length;i+=2){
  // Older saved presets call this section "timing match". Filename fallback
  // supplies its own description, so do not call it timing or repeat the label.
  const part=percent.filename?parts[i]!.replace(/(?:timing match|تطابق التوقيت)\s*(?=\{percent\})/gi,''):parts[i]!;
  const tokens=[...part.matchAll(field)].map(match=>match[1]);
  // Also omit the descriptive prefix in "timing match {percent}" when no
  // measured percentage exists, keeping direct field previews unchanged.
  if(parts.length>1&&tokens.length===1&&tokens[0]==='percent'&&fields.percent===localize('?%',locale))continue;
  const rendered=part.replace(field,(_,key:string)=>key==='percent'&&parts.length>1&&fields[key]===localize('?%',locale)?'':fields[key]!).trim();
  if(!rendered)continue;
  if(output.length)output.push(parts[i-1]!);
  output.push(rendered);
 }
 const label=output.join('');
 return includeOrigin?decorateFormatterOrigin(format,label,fields.language!,c.raw.machineTranslated===true||c.raw.sharedAi===true||c.raw.wyzieAiCached===true,!!(c.raw.upstream||c.raw.source)):label;
}
