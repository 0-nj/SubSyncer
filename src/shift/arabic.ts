import {persianLetters} from '../ai/arabic-qa.js';
import {isAssContent} from './timestamps.js';
/** `display:false` keeps the logical order: for stored text that is formatted again when served. */
export interface ArabicOptions {punctuation?:boolean;diacritics?:boolean;/** AI Arabic. With `diacritics`: keep the one mark on a word-final ت or ك that tells who is spoken to or speaking (لكَ/لكِ, أنتَ/أنتِ, فعلتُ). */genderMarks?:boolean;numerals?:boolean;display?:boolean;/** ٠-٩ written as 0-9 (the install chose 1234). */latinDigits?:boolean}
const ARABIC=/[\u0621-\u064a\u066e-\u06d3\u06fa-\u06ff]/;
const MARKS=/[\u200e\u200f\u202a-\u202e]/g;
const MIRROR:Record<string,string>={'(':')',')':'(','[':']',']':'[','\u00ab':'\u00bb','\u00bb':'\u00ab'};
// Neutral characters a bidi-unaware release stores on the wrong edge of an RTL line; ♪ ♫ too (song lines, as in
// AMS Localization's END_PUNCT, MIT). Braces are not: they open and close ASS tags, split off before this.
const EDGE_CHAR=/[\s\-\u2013\u2014()[\]\u00ab\u00bb"'.!?\u061f\u060c,\u061b;\u2026:\u266a\u266b]/;
// For display order: ؟ and ؛ are right-to-left letters to the layout, so they stay where they are.
const DISPLAY_EDGE_CHAR=/[\s\-\u2013\u2014()[\]\u00ab\u00bb"'.!?\u060c,;\u2026:\u266a\u266b]/;
/** Leading neutral run, body, trailing neutral run: one scan from each end, linear in the line. */
function edges(text:string,edge=EDGE_CHAR):[string,string,string]{
 let a=0,b=text.length;
 while(a<b&&edge.test(text[a]!))a++;
 while(b>a&&edge.test(text[b-1]!))b--;
 return [text.slice(0,a),text.slice(a,b),text.slice(b)];
}
/** Lines longer than any subtitle line are left as they are; formatting rules are per-line regexes. */
const MAX_FORMAT_LINE=2000;
const flipEdge=(run:string)=>[...run].reverse().map(ch=>MIRROR[ch]??ch).join('');
const dialogueText=(line:string)=>line.replace(/<[^<>]*>|\{[^{}]*\}/g,'').replace(MARKS,'').trim();
const balanced=(text:string)=>{let depth=0;for(const ch of text){if(ch==='(')depth++;else if(ch===')'&&--depth<0)return false;}return depth===0;};
/** Visual-order releases write "text -" instead of "- text"; require several such lines to be sure. */
function visualOrder(content:string):boolean {
 let reversed=0,normal=0;
 for(const line of content.split('\n')){
  if(line.length>MAX_FORMAT_LINE)continue;
  const text=dialogueText(line);if(!ARABIC.test(text))continue;
  if(/^[-\u2013\u2014]\s/.test(text))normal++;else if(/\s[-\u2013\u2014]$/.test(text))reversed++;
 }
 return reversed>=2&&reversed>normal;
}

/** A full stop ending an Arabic line (not an ellipsis): AI Arabic subtitles end without one (AMS rule). */
export function dropFinalStop(text:string):string{return text.split('\n').map(line=>ARABIC.test(line)&&!line.includes('-->')?line.replace(/(?<![.\u2026])\.(\s*(?:<\/[a-z]+>)*\s*)$/i,'$1'):line).join('\n');}
/** Strip diacritics except a fatha, damma or kasra on a word-final ت or ك (the AI writes them only where gender or
 *  person is otherwise ambiguous: لكَ / لكِ, أنتَ / أنتِ, قلتُ / قلتِ). */
export function keepGenderMarks(text:string):string{
 // ت takes fatha, damma or kasra (قلتَ / قلتُ / قلتِ); ك only fatha or kasra (لكَ / لكِ — a damma there is a slip)
 return text.replace(/(\u062a[\u064e\u064f\u0650]|\u0643[\u064e\u0650])(?![\u0621-\u064a\u064b-\u065f\u0670])|[\u064b-\u065f\u0670]/g,(_all,kept:string|undefined)=>kept??'');
}
/** Latin letters, digits and the joiners of a code (AK-47, S01_E01, x264.mkv). */
const LATIN_TOKEN=/[A-Za-z0-9._-]/;
/** Western digits to Eastern Arabic, except a number that belongs to Latin text: glued to it (MP4, AK-47, S01E01,
 *  RTX-4090) or next to a Latin word (Windows 11, Boeing 747, Error 404). Linear: one pass per digit run. */
export function easternDigits(text:string):string{
 return text.replace(/[0-9]+/g,(run,start:number)=>{
  const end=start+run.length;
  let a=start,b=end;
  while(a>0&&LATIN_TOKEN.test(text[a-1]!))a--;
  while(b<text.length&&LATIN_TOKEN.test(text[b]!))b++;
  if(/[A-Za-z]/.test(text.slice(a,b)))return run;
  let l=start-1,r=end;
  while(l>=0&&/[ \t]/.test(text[l]!))l--;
  while(r<text.length&&/[ \t]/.test(text[r]!))r++;
  if(/[A-Za-z]/.test(text[l]??'')||/[A-Za-z]/.test(text[r]??''))return run;
  return run.replace(/[0-9]/g,d=>'٠١٢٣٤٥٦٧٨٩'[Number(d)]!);
 });
}
/** Format dialogue only: ASS fields, timecodes, markup and Latin-only lines survive. */
export function formatArabic(content:string,options:ArabicOptions={}):string {
 const swapEdges=!!options.punctuation&&visualOrder(content);
 function dialogue(line:string):string {
  if(line.length>MAX_FORMAT_LINE||!ARABIC.test(line))return line;
  let text=line;
  if(options.genderMarks)text=persianLetters(dropFinalStop(text));
  if(options.diacritics)text=options.genderMarks?keepGenderMarks(text):text.replace(/[\u064b-\u065f\u0670]/g,'');
  // Keep numbers inside HTML/ASS styling instructions untouched.
  return text.split(/(<[^<>]*>|\{[^{}]*\})/g).map((part,i)=>{
   if(i%2 || !ARABIC.test(part))return part;
   if(options.numerals)part=easternDigits(part);
   else if(options.latinDigits)part=part.replace(/[\u0660-\u0669\u06f0-\u06f9]/g,d=>String(d.charCodeAt(0)%16));
   if(options.punctuation){
    part=part.replace(MARKS,'');
    // Read the line back into logical order first. A dash-last line is already in
    // display order (that is also what this function writes, so running it twice is safe).
    // Other lines of a display-order file mix both layouts: swap them only when that repairs their brackets.
    {
     const [lead,body,trail]=edges(part),swapped=flipEdge(trail)+body+flipEdge(lead);
     if(/\s[-\u2013\u2014]\s*$/.test(part)&&!/^\s*[-\u2013\u2014]/.test(part)||swapEdges&&!balanced(part)&&balanced(swapped))part=swapped;
    }
    // Some releases store terminal punctuation at the logical beginning.
    // Move that punctuation; never reverse Arabic letters or paired brackets.
    part=part.replace(/^(\s*(?:[-–—]\s*)?)([.!?؟،,؛;…]+)\s*(.+)$/u,(_all,prefix,punctuation,body)=>prefix+body.trimEnd()+punctuation);
    part=part.replace(/([\u0621-\u064a\u066e-\u06d3\u06fa-\u06ff][\u064b-\u065f]*[)\]»”"']*)\s*([,?;])/g,(_all,letter,mark)=>letter+({',':'،','?':'؟',';':'؛'} as Record<string,string>)[mark]);
    // Stremio lays every line out left to right and draws U+200F as a box, so write the
    // line in the order Arabic subtitle files use: end punctuation first, a leading dash last.
    // Applied once, when the file is served: reversing a reversed line flips its brackets back.
    if(options.display!==false){const [lead,body,trail]=edges(part,DISPLAY_EDGE_CHAR);if(body)part=flipEdge(trail)+body+flipEdge(lead);}
   }
   return part;
  }).join('');
 }
 // CRLF files: format the line without its carriage return, then restore it,
 // so edge rules and the closing RTL mark stay before the line break.
 const lines=(format:(line:string)=>string)=>content.split('\n').map(line=>{const cr=line.endsWith('\r');return format(cr?line.slice(0,-1):line)+(cr?'\r':'');}).join('\n');
 if(isAssContent(content))return lines(line=>{
  const m=/^(\s*Dialogue:(?:[^,]*,){9})(.*)$/.exec(line);
  return m?m[1]+m[2]!.split(/(\\[Nn])/).map(part=>/^\\[Nn]$/.test(part)?part:dialogue(part)).join(''):line;
 });
 return lines(line=>/-->|^\s*\d+\s*$/.test(line)?line:dialogue(line));
}
