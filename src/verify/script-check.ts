/** Wrong-alphabet check: a file labelled with one language but written in another alphabet (an Amharic file sent as Arabic,
 *  an untranslated English file sent as Arabic) is unusable for that language, whatever its timing. */
import {canonicalLanguage} from '../languages.js';

const LATIN=['Latin'];
/** Alphabets a language's subtitles are written in. Languages not listed are never checked. Indic languages also accept
 *  Latin (romanised subtitles are common and still the right language). */
const SCRIPTS:Record<string,string[]>={
 ar:['Arabic'],fa:['Arabic'],ur:['Arabic'],ps:['Arabic'],ckb:['Arabic'],ug:['Arabic'],sd:['Arabic'],
 ku:['Arabic','Latin'],pa:['Gurmukhi','Arabic','Latin'],
 he:['Hebrew'],yi:['Hebrew'],
 ru:['Cyrillic'],uk:['Cyrillic'],bg:['Cyrillic'],mk:['Cyrillic'],be:['Cyrillic'],ky:['Cyrillic'],mn:['Cyrillic'],tg:['Cyrillic'],
 kk:['Cyrillic','Latin'],uz:['Latin','Cyrillic'],sr:['Cyrillic','Latin'],
 el:['Greek'],ka:['Georgian'],hy:['Armenian'],am:['Ethiopic'],ti:['Ethiopic'],
 th:['Thai'],lo:['Lao'],km:['Khmer'],my:['Myanmar'],si:['Sinhala'],
 ko:['Hangul','Han'],ja:['Han','Hiragana','Katakana'],zh:['Han'],'zh-tw':['Han'],
 hi:['Devanagari','Latin'],mr:['Devanagari','Latin'],ne:['Devanagari','Latin'],bn:['Bengali','Latin'],
 ta:['Tamil','Latin'],te:['Telugu','Latin'],kn:['Kannada','Latin'],ml:['Malayalam','Latin'],gu:['Gujarati','Latin'],
 ...Object.fromEntries(['en','fr','es','pt','pt-br','de','it','nl','id','ms','tr','vi','pl','ro','cs','sk','hu','sv','da','no','nb','nn',
  'fi','et','lv','lt','sl','hr','bs','sq','is','ga','cy','eu','ca','gl','tl','sw','ha','af','az','mt','eo','lb','yo','ig','zu','xh','so']
  .map(code=>[code,LATIN])),
};
const SCRIPT_RE=new Map<string,RegExp>();
function scriptRe(script:string):RegExp{let re=SCRIPT_RE.get(script);if(!re){re=new RegExp('\\p{Script='+script+'}','gu');SCRIPT_RE.set(script,re);}return re;}

/** Fewer letters than this say too little (a signs-only track, a few names). */
export const MIN_LETTERS=100;
/** Share of letters that must be in the language's own alphabets. Real files with English songs, signs and credits stay far
 *  above it; a file in another alphabet sits near 0. */
export const MIN_SHARE=0.2;

/** Spoken text only: no cue numbers, timings, ASS headers/styles or markup, which are Latin whatever the language. */
export function cueText(content:string):string{
 const dialogue=content.match(/^Dialogue:[^\n]*/gm);
 if(dialogue)return dialogue.map(line=>line.split(',').slice(9).join(',')).join('\n').replace(/\{[^}]*\}/g,'').replace(/\\[Nnh]/g,' ');
 return content.split('\n').filter(line=>!line.includes('-->')&&!/^\s*\d+\s*$/.test(line)&&!/^(?:WEBVTT|NOTE|STYLE|REGION)\b/.test(line))
  .join('\n').replace(/<[^>]*>/g,'').replace(/\{[^}]*\}/g,'');
}

/** Share of letters in the language's alphabets, or undefined when the language is not checked or the text is too short. */
export function scriptShare(content:string,language:string):number|undefined{
 const code=canonicalLanguage(language),scripts=SCRIPTS[code]??SCRIPTS[code.split('-')[0]!];
 if(!scripts)return undefined;
 const text=cueText(content).slice(0,400_000);
 const letters=text.match(/\p{L}/gu)?.length??0;
 if(letters<MIN_LETTERS)return undefined;
 const own=scripts.reduce((n,script)=>n+(text.match(scriptRe(script))?.length??0),0);
 return Math.min(1,own/letters);
}

export function wrongScript(content:string,language:string|undefined):boolean{
 if(!language)return false;
 const share=scriptShare(content,language);
 return share!==undefined&&share<MIN_SHARE;
}

/** Files found in the wrong alphabet, by link and language, so the next search drops them before any download. */
const KNOWN_MS=24*3600_000,MAX_KNOWN=5000;
const known=new Map<string,number>();
const knownKey=(url:string,language:string)=>canonicalLanguage(language)+'|'+url;
export function rememberWrongLanguage(url:string,language:string):void{
 known.delete(knownKey(url,language));known.set(knownKey(url,language),Date.now()+KNOWN_MS);
 while(known.size>MAX_KNOWN)known.delete(known.keys().next().value!);
}
export function knownWrongLanguage(url:string,language:string):boolean{
 const key=knownKey(url,language),expires=known.get(key);
 if(expires===undefined)return false;
 if(expires>Date.now())return true;
 known.delete(key);return false;
}
export function clearWrongLanguageMemory():void{known.clear();}
