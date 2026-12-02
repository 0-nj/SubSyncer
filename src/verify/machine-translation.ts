/**
 * Arabic machine translation uploaded as an ordinary subtitle.
 *
 * Providers do not flag these, so the text itself is the only evidence. Each
 * pattern is a word-for-word rendering of an English idiom or interjection
 * that Arabic translators do not write ("holy shit" -> "القرف المقدس",
 * "fucking" -> "سخيف" used as an intensifier, "uh-huh" -> "ط ط ط").
 * One or two such lines happen in human work; three or more do not.
 */
const ARABIC=/[ء-ي]/;
const MARKUP=/<[^<>]*>|\{[^{}]*\}|[‎‏‪-‮]/g;
const EDGES=/^[\s\-–—.!?؟…,،"'()]+|[\s\-–—.!?؟…,،"'()]+$/g;
// Word edges: JavaScript's \b does not treat Arabic letters as word characters.
const W='(?<![\\u0621-\\u064a])',E='(?![\\u0621-\\u064a])';
const CALQUES=[
 '^القرف$',                                        // "Shit!" on its own
 `^(?:أوه|اوه|آه|اه)\\s+القرف$`,`^القرف\\s+(?:أوه|اوه)$`, // "Oh, shit" / "Shit! Oh"
 `${W}القرف المقدس`,                               // "holy shit"
 `${W}(?:أعطي|يعطي|تعطي|نعطي)\\s+(?:ال)?قرف`,       // "give a shit"
 `${W}القرف (?:العميق|المروحة)`,                   // "deep shit", "shit hits the fan"
 '^سخيف$',                                         // "Fucking..." on its own
 `${W}(?:مجرد|تمزح|من|أنت|انت)\\s+سخيف${E}`,        // "just fucking", "kidding fucking", "you fucking"
 `${W}ط ط(?: ط)?${E}`,                              // "uh-huh"
 `${W}اه أوه${E}`,                                  // "uh-oh"
 '^مم(?: مم)+$',                                   // "mm-mm"
].map(source=>new RegExp(source));
export const MACHINE_TRANSLATION_MIN_HITS=3;

/** Dialogue lines that read as word-for-word machine translation. */
export function machineTranslationHits(body:string):string[]{
 const hits:string[]=[];
 for(const raw of body.split('\n')){
  if(raw.length>2000||raw.includes('-->'))continue;
  const line=raw.replace(MARKUP,'').trim().replace(EDGES,'');
  if(ARABIC.test(line)&&CALQUES.some(p=>p.test(line)))hits.push(line);
 }
 return hits;
}
export function looksMachineTranslated(body:string):boolean{
 return machineTranslationHits(body).length>=MACHINE_TRANSLATION_MIN_HITS;
}
