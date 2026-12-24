import {parseAISubtitles,timingHash,type AICue} from './subtitles.js';
import {untranslatedCues} from './provider.js';

/** Shared-catalog guard: a failing translation still reaches its owner but stays private (no spam, credits or misaligned cues).
 *  Only ad lines count. Story lines that name an app, a website, an e-mail or a phone number are dialogue and stay public
 *  (2026-12-15: 352 of 466 rejected files were dialogue: «أفغانستان» held «انستا», «سنابل» held «سناب», TikTok jokes,
 *  phone numbers read out in the plot). An ad is a subtitle credit, or a call to action next to a contact channel. */
const URL_PATTERN=/(?:https?:\/\/|www\.|\bt\.me\/)|\b[a-z0-9][a-z0-9-]{1,62}\.(?:com|net|org|io|me|tv|xyz|info|co|ly|gg|app|site|online|top|ru|cc|link|to|ws|biz|club|live|store|shop|vip|pro|watch|stream|movie|movies|cam|win|bid|icu|cyou|lol|fun)\b/i;
const EMAIL_PATTERN=/[^\s@]+@[^\s@]+\.[a-z]{2,}/i;
const HANDLE_PATTERN=/(?:^|[\s(\[«"'،,:/])@[\p{L}\p{N}_.]{3,}/u;
// Nine or more digits in one run, allowing common phone separators.
const PHONE_PATTERN=/(?:\+|\b00)?\d(?:[\s().-]{0,2}\d){8,}/;
/** Whole Arabic words only, with an optional و/ف/ب/ل and ال in front: «انستا» must not match inside «أفغانستان». */
const arabicWords=(words:string)=>new RegExp('(?<!\\p{L})[وفبل]?(?:ال)?(?:'+words+')(?!\\p{L})','u');
const PLATFORM_PATTERN=/\b(?:telegram|whatsapp|whats app|instagram|snapchat|tiktok|tik tok|discord|patreon|paypal|onlyfans|facebook|youtube|twitter)\b/i;
const ARABIC_PLATFORM=arabicWords('تيليجرام|تيليغرام|تليجرام|تلجرام|تلغرام|تيلجرام|تلقرام|واتساب|واتس اب|واتس آب|واتس|انستغرام|انستجرام|إنستغرام|إنستجرام|انستقرام|انستا|سناب شات|سناب|تيك توك|تيكتوك|ديسكورد|فيسبوك|فيس بوك|يوتيوب|تويتر');
/** A verb that reads as a call ("انضموا", "تابعوا") told as something done: after "who", "when", "had" and the like. */
const NARRATED_VERB=/(?<!\p{L})(?:الذين|اللذين|اللاتي|اللواتي|التي|الذي|من|قد|لقد|وقد|عندما|حين|حينما|لما|ثم|كانوا|هم)\s+[وف]?(?:انضموا|انضم|تابعوا|اشتركوا|اشترك|تواصلوا|تواصل|زاروا)(?!\p{L})/gu;
const CALL_PATTERN=/\b(?:subscribe|follow us|join us|join our|our channel|our group|our page|visit us)\b/i;
const ARABIC_CALL=arabicWords('تابعونا|تابعنا|تابعوا|اشتركوا|اشتركي|اشترك|انضموا|انضمم|انضم|للتواصل|تواصلوا|تواصل معنا|قناتنا|قناتي|جروبنا|مجموعتنا|صفحتنا|ادعمونا|زوروا|زورونا');
/** Subtitle credits: site names, «ترجمة: …» / «الترجمة والمراجعة بواسطة …», fansub invitations. */
const CREDIT_PATTERN=/addic7ed|opensubtitles|subscene|\bsubdl\b|subsource|podnapisi|\byify\b|\byts\.|titlovi|\b(?:subtitles?|subs|translat(?:ed|ion)|synced?|sync|timing|corrected|ripped|encoded|captions?)\s+(?:by|from)\b|ترجمات مجانية|ترجمة حصرية|مترجم من قبل|تمت الترجمة|(?:ال)?(?:ترجمة|تعريب|تدقيق|مراجعة|توقيت|تعديل التوقيت|ضبط التوقيت)(?:\s*و\s*(?:ال)?(?:ترجمة|تعريب|تدقيق|مراجعة|توقيت))*\s*(?:بواسطة|من قبل|من طرف)|^[\s\-–]*(?:ال)?(?:ترجمة|تعريب|تدقيق|مراجعة|توقيت)(?:\s*و\s*(?:ال)?(?:ترجمة|تعريب|تدقيق|مراجعة|توقيت))*\s*:/imu;
/** Lines at each end of a file where a bare @handle is a credit, not dialogue. */
const EDGE_CUES=3;
const toAsciiDigits=(text:string)=>text.replace(/[٠-٩]/g,d=>String(d.charCodeAt(0)-0x0660)).replace(/[۰-۹]/g,d=>String(d.charCodeAt(0)-0x06f0));
/** Minimum share of Arabic-script letters among all letters in an Arabic result. */
export const MIN_ARABIC_SHARE=0.8;
/** Most lines a shared result may still have in another language (a failed leftover repair): 2%. */
export const MAX_UNTRANSLATED_SHARE=0.02;

export type PublicRejection='credit'|'promotion'|'handle'|'not_arabic'|'timing_mismatch'|'language'|'untranslated';
export function publicRejection(srt:string,source:AICue[],targetLanguage:string):PublicRejection|undefined{
 if(targetLanguage!=='ar')return 'language';
 let cues:AICue[];
 try{cues=parseAISubtitles(srt);}catch{return 'timing_mismatch';}
 if(cues.length!==source.length||timingHash(cues)!==timingHash(source))return 'timing_mismatch';
 let arabic=0,letters=0;
 for(const [index,cue] of cues.entries()){
  const text=toAsciiDigits(cue.text.replace(/[‎‏؜]/g,''));
  const rejected=adLine(text,index,cues.length);if(rejected)return rejected;
  for(const ch of text){if(/\p{Script=Arabic}/u.test(ch)&&/\p{L}/u.test(ch)){arabic++;letters++;}else if(/\p{L}/u.test(ch))letters++;}
 }
 if(!letters||arabic/letters<MIN_ARABIC_SHARE)return 'not_arabic';
 // Lines the model left in English (or another script): the owner still gets the file, the shared catalog does not.
 if(untranslatedCues(cues,cues.map(cue=>cue.text),{targetLanguage}).length>cues.length*MAX_UNTRANSLATED_SHARE)return 'untranslated';
 return undefined;
}
/** Why one line is an ad, if it is one. */
function adLine(text:string,index:number,total:number):PublicRejection|undefined{
 if(CREDIT_PATTERN.test(text))return 'credit';
 const contact=URL_PATTERN.test(text)||EMAIL_PATTERN.test(text)||HANDLE_PATTERN.test(text)||PHONE_PATTERN.test(text);
 // "الذين انضموا إلى مجموعات على فيسبوك" tells what people did: the same letters as "join!" but no call (prod 2026-12-24).
 const called=CALL_PATTERN.test(text)||ARABIC_CALL.test(contact?text:text.replace(NARRATED_VERB,' '));
 if(called&&(contact||PLATFORM_PATTERN.test(text)||ARABIC_PLATFORM.test(text)))return 'promotion';
 if((index<EDGE_CUES||index>=total-EDGE_CUES)&&HANDLE_PATTERN.test(text))return 'handle';
 return undefined;
}
