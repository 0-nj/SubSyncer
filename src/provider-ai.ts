/**
 * A source's own word that a subtitle is AI-made or machine translated: a flag (OpenSubtitles ai_translated /
 * machine_translated, or a similar field), a production type, or "(AI)", "AI translated", "ترجمة آلية" in its
 * release name or comment. Used only to leave such rows out when the install asks; SubSyncer's own AI and the
 * built-in Wyzie AI rows never pass through here.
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
