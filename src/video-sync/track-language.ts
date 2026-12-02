import {canonicalLanguage} from '../languages.js';

export const embeddedLanguage=(language:string|undefined)=>canonicalLanguage((language||'und').replace(/_/g,'-').split('-')[0]!);

/** Explicit tags outrank unknown tags; never assume an untagged track is English. */
export function embeddedLanguageRank(language:string|undefined,originalLanguage?:string):number {
 const code=embeddedLanguage(language);
 if(code==='en')return 0;
 if(originalLanguage&&code===embeddedLanguage(originalLanguage))return 1;
 return ['', 'und', 'unknown', 'zxx'].includes(code)?3:2;
}
/** Full dialogue outranks accessibility variants within each language tier. */
export function embeddedTrackRank(language:string|undefined,originalLanguage?:string,name?:string):number {
 return embeddedLanguageRank(language,originalLanguage)*2+Number(/\b(?:sdh|cc|hearing[ -]?impaired|closed[ -]?captions?)\b/i.test(name||''));
}
