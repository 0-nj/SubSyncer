import {parseAISubtitles,timingHash,type AICue} from './subtitles.js';
import {untranslatedCues} from './provider.js';

/** Shared-catalog guard: a failing translation still reaches its owner but stays private (no spam, contacts or misaligned cues). */
const URL_PATTERN=/(?:https?:\/\/|www\.|\bt\.me\/)|\b[a-z0-9][a-z0-9-]{1,62}\.(?:com|net|org|io|me|tv|xyz|info|co|ly|gg|app|site|online|top|ru|cc|link|to|ws|biz|club|live|store|shop|vip|pro|watch|stream|movie|movies|cam|win|bid|icu|cyou|lol|fun)\b/i;
const EMAIL_PATTERN=/[^\s@]+@[^\s@]+\.[a-z]{2,}/i;
const HANDLE_PATTERN=/(?:^|[\s(\[«"'،,:])@[\p{L}\p{N}_.]{3,}/u;
// Nine or more digits in one run, allowing common phone separators.
const PHONE_PATTERN=/(?:\+|\b00)?\d(?:[\s().-]{0,2}\d){8,}/;
const PROMO_PATTERN=/\b(?:telegram|whatsapp|whats app|instagram|snapchat|tiktok|tik tok|discord|patreon|paypal|subscribe|onlyfans|follow us|join us|our channel|our group)\b|تيليجرام|تيليغرام|تليجرام|تلجرام|تلغرام|تيلجرام|واتساب|واتس اب|واتس آب|الواتس|انستغرام|انستجرام|إنستغرام|إنستجرام|انستا|سناب شات|سناب|تيك توك|تيكتوك|ديسكورد|اشترك|اشتركوا|اشتركي|تابعونا|تابعنا|قناتنا|قناتي|جروبنا|مجموعتنا|للتواصل/iu;
const toAsciiDigits=(text:string)=>text.replace(/[٠-٩]/g,d=>String(d.charCodeAt(0)-0x0660)).replace(/[۰-۹]/g,d=>String(d.charCodeAt(0)-0x06f0));
/** Minimum share of Arabic-script letters among all letters in an Arabic result. */
export const MIN_ARABIC_SHARE=0.8;
/** Most lines a shared result may still have in another language (a failed leftover repair): 2%. */
export const MAX_UNTRANSLATED_SHARE=0.02;

export type PublicRejection='promotion'|'url'|'email'|'handle'|'phone'|'not_arabic'|'timing_mismatch'|'language'|'untranslated';
export function publicRejection(srt:string,source:AICue[],targetLanguage:string):PublicRejection|undefined{
 if(targetLanguage!=='ar')return 'language';
 let cues:AICue[];
 try{cues=parseAISubtitles(srt);}catch{return 'timing_mismatch';}
 if(cues.length!==source.length||timingHash(cues)!==timingHash(source))return 'timing_mismatch';
 let arabic=0,letters=0;
 for(const cue of cues){
  const text=toAsciiDigits(cue.text.replace(/[‎‏؜]/g,''));
  if(PROMO_PATTERN.test(text))return 'promotion';
  if(EMAIL_PATTERN.test(text))return 'email';
  if(URL_PATTERN.test(text))return 'url';
  if(HANDLE_PATTERN.test(text))return 'handle';
  if(PHONE_PATTERN.test(text))return 'phone';
  for(const ch of text){if(/\p{Script=Arabic}/u.test(ch)&&/\p{L}/u.test(ch)){arabic++;letters++;}else if(/\p{L}/u.test(ch))letters++;}
 }
 if(!letters||arabic/letters<MIN_ARABIC_SHARE)return 'not_arabic';
 // Lines the model left in English (or another script): the owner still gets the file, the shared catalog does not.
 if(untranslatedCues(cues,cues.map(cue=>cue.text),{targetLanguage}).length>cues.length*MAX_UNTRANSLATED_SHARE)return 'untranslated';
 return undefined;
}
