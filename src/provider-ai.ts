import type {RawSubtitle} from './types.js';
/**
 * A source's own word that a subtitle is AI-made or machine translated: a flag (OpenSubtitles ai_translated /
 * machine_translated, or a similar field), a production type, or "(AI)", "AI translated", "ترجمة آلية" in its
 * release name or comment. Used only to leave such rows out when the install asks (hiddenAsAi below).
 */
const FLAGS=['ai_translated','machine_translated','aiTranslated','machineTranslated','isAI','is_ai','isAi','ai','isMachineTranslated','auto_translated','autoTranslated'];
const TYPES=['productionType','production_type','releaseType','release_type','translationType','translation_type','subtitleType','subtitle_type','origin'];
const TEXT=['release','release_name','releaseName','releaseInfo','name','label','title','comment','comments','commentary','author','uploader','file_name','fileName'];
const TYPE_AI=/(?:^|[^a-z])(?:ai|a\.i\.|machine|auto(?:matic)?[ -]?translat\w*|mtl?)(?:[^a-z]|$)/i;
const TEXT_AI=/[([{]\s*(?:ai|a\.i\.|mtl?|machine(?:[ -]translat\w*)?)\s*[)\]}]|(?:^|[^a-z])ai[ -]?(?:translat|generat|made|subs?(?:[^a-z]|$))|machine[ -]?translat|auto[ -]?translat|google[ -]?translat|(?:^|[^a-z])(?:deepl|chat ?gpt)(?:[^a-z]|$)|ذكاء\s*اصطناعي|ترجمة\s*(?:آلية|الية|جوجل|قوقل)|مترجم(?:ة)?\s*(?:آليا|آليًا|اليا)/i;
export function providerSaysAi(row:unknown):boolean {
 if(!row||typeof row!=='object')return false;
 const r=row as Record<string,unknown>,a=(r.attributes&&typeof r.attributes==='object'?r.attributes:r) as Record<string,unknown>;
 for(const k of FLAGS){const v=a[k];if(v===true||v===1||v==='true'||v==='1')return true;}
 for(const k of TYPES){const v=a[k];if(typeof v==='string'&&v.length<=60&&TYPE_AI.test(v))return true;}
 const text=TEXT.flatMap(k=>{const v=a[k];return typeof v==='string'?[v]:Array.isArray(v)?v.filter((x):x is string=>typeof x==='string'):[];}).join('\n').slice(0,4000);
 return TEXT_AI.test(text);
}

/** Subtitle Cat machine translates everything it lists, also when another addon or Wyzie passes its files on. */
const AI_SITE=/(?:^|[^a-z])subtitle[ _.-]?cat(?:[^a-z]|$)/i;
/**
 * "Hide AI subtitles" (hideProviderAi): every AI-made row goes, whoever lists it: Subtitle Cat, a source's or addon's own
 * mark, SubSyncer's shared AI files and Wyzie AI. Only an install with its own AI key keeps its own translations.
 */
export function hiddenAsAi(row:RawSubtitle,config:{hideProviderAi?:boolean;ai?:{builtin?:boolean}}):boolean {
 if(config.hideProviderAi!==true)return false;
 if(row.id.startsWith('own-ai:')&&row.origin==='builtin')return !config.ai||config.ai.builtin===true;
 return row.providerAi===true||row.machineTranslated===true||row.sharedAi===true||row.wyzieAiCached===true||providerSaysAi(row)||
  [row.id,row.upstream,row.source,row.url].some(v=>typeof v==='string'&&AI_SITE.test(v));
}
