import {parseCues} from '../shift/overlap.js';
import {stripHearingImpaired,isAllCaps,fixOcrErrors} from '../shift/cleanup.js';
import {repairMojibakeRuns} from '../shift/encoding.js';
import {aiMarkerLine} from '../shift/ai-markers.js';
import {looksLikeAd,looksLikeCredit} from '../shift/ads.js';

/**
 * How well an English subtitle is written, by rules alone: OCR damage, sloppy typing, a few grammar errors no native
 * writer makes, shouting, broken or partial files.
 * It is not a fluency check. A wrong or clumsy sentence spelled and punctuated normally ("it'll be all three of us")
 * is invisible to it; such files lose points only because amateur files usually carry the other marks too.
 */
export interface SourceQuality {/** 0 (unusable) to 100 (nothing found). */score:number;cues:number;/** Points lost per signal, rounded; only the ones that cost something. */issues:Record<string,number>}

/** Nothing worth replacing. */
export const CLEAN_SOURCE=90;
/** Points a lower-ranked file must lead by: rates of small marks differ this much between equally good files. */
export const QUALITY_MARGIN=10;
/** The lead needed when the timing of the files is not known to be equal: only a broken file gives way. */
export const UNVERIFIED_MARGIN=30;

/** The whole scorer works on at most this much of a file; longer ones are karaoke or junk and judged by their start. */
const MAX_CUES=4000,MAX_TEXT=600;
const TERMINAL=/[.!?…♪:;"”')\]—–-]\s*$/;
const COMMON=new Set('the you i to a and it of that is in we what me my this for on your he have be do not no are was know so with can all just but there here go get up like out if they at about her him she right want one how will come see them his think who yeah oh don\'t i\'m it\'s that\'s'.split(' '));
/** A capital I inside a word ("wiII", "HeIp", "AIways") or a digit for a letter ("l0ve", "th1s"). */
const OCR_WORD=/\b[a-z]+I+[a-z]*\b|\b[A-Z]I[a-z]{3,}\b|\b[a-z]{1,15}[01][a-z]{1,15}\b|(?:^|\s)\|(?:\s|'|$)|\b\w+\|\w*/;
const MOJIBAKE=/�|[\u0080-\u009f]|â€/;
const FOREIGN_SCRIPT=/[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
const MACHINE=/\b(?:(?:machine|auto(?:matic(?:ally)?)?|google|deepl|chatgpt|ai)[ -]?(?:translat(?:ed|ion)|generated))\b|\btranslated (?:by|with|using) (?:google|deepl|chatgpt|ai|gemini)\b/i;
/** "Is that so.", "Why do they look at us coldly.": a question by its word order, closed with a full stop. Openings that
 *  are also orders or wishes ("Don't you worry.", "Why don't you sit.", "Do that.") are left out. */
const FLAT_QUESTION=/^(?:[A-Z][a-z]+, )?(?:(?:what|why|who|where|when|how) (?:is|are|was|were|do|does|did|can|could|would|will) (?:i|you|he|she|it|we|they|that|this)|(?:is|isn't|are|aren't|was|wasn't|were|did|didn't|does|doesn't) (?:i|you|he|she|it|we|they|that|this)|do (?:i|you|we|they))\b[^.?!…]{0,200}\.$/i;
/** A comma followed by a capital on a word that is never a name: "But, It's different", "Eren, Why are you crying". */
const STRAY_CAPITAL=/, (?:It|It's|This|That|The|But|And|If|When|Why|What|How|My|Your|You|They|We|He|She|There|Is|Are|Was|Even|Because|So|To|Then|Don't|Can)\b/g;
/** Agreement and verb-form errors that are not dialect either ("he don't", "you was", "ain't" are spoken English). */
const GRAMMAR=[
 /\b(?:walls|people|men|women|children|soldiers|things|they|we) itself\b/i,
 /\bto be (?:make|do|go|take|get|give|come|see|say|know|find|tell|eat|fight)\b/i,
 /\b(?:(?:didn't|did not|doesn't|does not)(?: (?:he|she|it|we|they|you|i))?|did (?:he|she|we|they|you|i)) (?:went|came|saw|took|gave|knew|told|said|made|did|has|goes|wants|got|thought|left|lost|found)\b/i,
 /\b(?:can|can't|could|couldn't|will|won't|must|should|would) (?:went|came|saw|took|gave|knew|goes|wants|does|has)\b/i,
 /\b(?:those|these) (?:people|men|women|children|guys|things) (?:that's|who's|is|was|has)\b/i,
 /\b(?:am|is|are|was|were) (?:agree|depend)\b/i,
 /\ba (?:children|women|informations?|advices?|livestock)\b(?!['’-])/i,
 /\b(?:the|a|an) (?:the|a|an)\b(?! [a-z]?-)/,
 /\b(?:more|most) (?:better|worse|best|worst|stronger|faster|bigger|easier)\b/i,
 /\b(?:informations|advices|furnitures|equipments|homeworks|luggages)\b/i,
 /\bdiscuss about\b|\bexplain me\b|\bsuggest me\b|\bmarried with\b|\bhow (?:it|he|she|this|that) looks like\b/i,
];

interface Line {start:number;end:number;raw:string;/** Speech only: no tags, sound descriptions or speaker labels. */text:string;song:boolean;sign:boolean}
interface Parsed {lines:Line[];spoken:Line[]}
const untag=(text:string)=>text.replace(/<[^<>]{0,200}>/g,'').replace(/\{[^{}]{0,200}\}/g,'');
const words=(text:string)=>text.toLowerCase().replace(/’/g,"'").match(/[a-z][a-z']*/g)??[];

function parse(content:string):Parsed{
 const lines=(parseCues(content)??[]).slice(0,MAX_CUES).map(cue=>{
  const raw=untag(cue.text.slice(0,MAX_TEXT)).replace(/’/g,"'");
  return {start:cue.start,end:cue.end,raw,song:/[♪♫]|(?:^|\s)#\s/.test(raw),sign:/\{\\an[4-9]\}/.test(cue.text.slice(0,MAX_TEXT)),text:(stripHearingImpaired(raw)??'').replace(/\s+/g,' ').trim()};
 });
 return {lines,spoken:lines.filter(l=>l.text&&!l.song&&!l.sign)};
}

function score({lines,spoken}:Parsed):SourceQuality{
 const issues:Record<string,number>={},n=lines.length;
 if(!n)return {score:0,cues:0,issues:{empty:100}};
 const lose=(name:string,points:number,cap:number)=>{const value=Math.round(Math.min(cap,points));if(value>0)issues[name]=value;};
 /** Share of `of` in percent. One or two hits are typos anyone makes, and would weigh too much in a short file. */
 const rate=(hits:number,of=n)=>100*hits/Math.max(of,100);
 const texts=spoken.map(l=>l.text),m=texts.length;
 // Damage: the translator guesses at these words, so each one counts for much more than a sloppy full stop.
 lose('ocr',4*rate(texts.filter(t=>OCR_WORD.test(t)||fixOcrErrors(t)!==t).length),40);
 lose('mojibake',4*rate(lines.filter(l=>MOJIBAKE.test(l.raw)||repairMojibakeRuns(l.raw)!==l.raw).length),40);
 const tokens=texts.flatMap(words);
 // No dictionary here: only words without any vowel are called garbled, short interjections ("hmm", "shh", "psst") aside.
 lose('garbled',4*rate(tokens.filter(w=>w.length>=4&&!/[aeiouy]/.test(w)&&!/^(?:[hm]+|[sh]+|[pst]+|[pf]+t?|[br]+|[gr]+|[zs]+|[a-z]+'[a-z]+)$/.test(w)).length),30);
 // English speech is about half these few words (0.44-0.49 in 11 real files); far fewer means another language, romaji or noise.
 const common=tokens.filter(w=>COMMON.has(w)).length/Math.max(tokens.length,1);
 if(tokens.length>=100)lose('notEnglish',300*(.3-common),60);
 lose('foreignScript',2*rate(lines.filter(l=>FOREIGN_SCRIPT.test(l.raw)).length),100);
 if(lines.some(l=>MACHINE.test(l.raw)))issues.machine=40;
 lose('aiMarkers',10*rate(lines.filter(l=>aiMarkerLine(l.raw)).length),40);
 // Shouting hides names and acronyms from the translator; it also makes the checks on capitals below meaningless.
 const caps=isAllCaps(texts);if(caps)issues.allCaps=20;
 // Running text: a sentence often spans cues, so the checks on questions and capitals read it whole.
 const sentences:string[]=[];let open='',last=-Infinity;
 for(const l of spoken){
  if(open&&(TERMINAL.test(open)||l.start-last>4)){sentences.push(open);open='';}
  open=open?open+' '+l.text:l.text;last=l.end;
  if(open.length>1000){sentences.push(open);open='';}
 }
 if(open)sentences.push(open);
 if(m>=30){
  lose('noPunctuation',60*(.4-texts.filter(t=>TERMINAL.test(t)).length/m),20);
  if(!caps){
   const starts=sentences.filter(s=>/^[a-z]/i.test(s));
   lose('noCapitals',60*(starts.filter(s=>/^[a-z]/.test(s)).length/Math.max(starts.length,1)-.1),20);
  }
 }
 // Typing marks of hurried amateur files. Alone they do no harm; they are the cheapest hint that nobody edited the text.
 let sloppy=texts.filter(t=>/(?<!\.)\.\.(?!\.)/.test(t)).length+texts.filter(t=>/(?:^|[\s"-])i(?:'(?:m|ll|ve|d))?(?=[\s,.!?]|$)/.test(t)).length+texts.filter(t=>/\w [,.?!](?:\s|$)|[a-z],[a-z]/.test(t)).length;
 if(!caps)for(const s of sentences)if(!s.includes('"'))sloppy+=s.match(STRAY_CAPITAL)?.length??0;
 // A cue can hold several sentences; questions are looked for in each.
 const flat=sentences.flatMap(s=>s.split(/(?<=[.!?…])\s+/)).filter(s=>FLAT_QUESTION.test(s.replace(/^[-–—"\s]+/,''))).length;
 lose('sloppy',2*rate(sloppy,m),20);
 lose('flatQuestions',4*rate(flat,m),15);
 lose('grammar',6*rate(sentences.filter(s=>GRAMMAR.some(re=>re.test(s))).length,m),25);
 // Files that are not the dialogue: sound descriptions, songs and signs, or a handful of lines over a whole episode.
 lose('notDialogue',100*(1-m/n-.4),50);
 const span=(lines.at(-1)!.end-lines[0]!.start)/60;
 if(span>=10){lose('fewCues',15*(4-m/span),50);lose('manyCues',2*(n/span-40),30);}
 // The same words again while they are still on screen, and captions that roll: the translator would repeat them too.
 let repeated=0,overlapping=0;
 for(let i=1;i<n;i++){
  const a=lines[i-1]!,b=lines[i]!,touching=b.start-a.end<.1;
  if(touching&&b.raw.length>=8&&(b.raw===a.raw||a.raw.includes('\n')&&b.raw.startsWith(a.raw.slice(a.raw.lastIndexOf('\n')+1)+'\n')))repeated++;
  else if(a.end-b.start>.5&&!a.sign&&!b.sign)overlapping++;
 }
 lose('repeated',rate(repeated)-1,30);lose('overlapping',(rate(overlapping)-5)/2,10);
 // The job removes advertising itself; a file full of it is still the less cared-for one.
 lose('ads',3*rate(lines.filter(l=>looksLikeAd(l.raw)||looksLikeCredit(l.raw)).length)-3,10);
 return {score:Math.max(0,100-Object.values(issues).reduce((a,b)=>a+b,0)),cues:n,issues};
}

/** One file on its own. */
export function scoreEnglishSource(content:string):SourceQuality{return score(parse(content));}

const NEAR=1.5,MISSING_FREE=.1;
/** Edit distance of at most `max`, for short words. */
function near(a:string,b:string,max:number):boolean{
 if(Math.abs(a.length-b.length)>max)return false;
 let row=Array.from({length:b.length+1},(_,i)=>i);
 for(let i=1;i<=a.length;i++){const next=[i];for(let j=1;j<=b.length;j++)next.push(Math.min(row[j]!+1,next[j-1]!+1,row[j-1]!+(a[i-1]===b[j-1]?0:1)));if(Math.min(...next)>max)return false;row=next;}
 return row[b.length]!<=max;
}
/** The spoken lines of `other` around each line of `of` (both in time order). */
function around(of:Line[],other:Line[]):Line[][]{
 let from=0;
 return of.map(line=>{
  while(from<other.length&&other[from]!.end<line.start-NEAR)from++;
  const found:Line[]=[];for(let i=from;i<other.length&&other[i]!.start<=line.end+NEAR&&found.length<20;i++)if(other[i]!.end>=line.start-NEAR)found.push(other[i]!);
  return found;
 });
}
/**
 * Several files of the same episode, all on the same clock (aligned to the video): each one's own score, less what the
 * others show against it. Dialogue the others have and it lacks; and, with at least two others, words it alone spells
 * another way where they agree. With one other file nobody can say which spelling is right, so none is judged.
 */
export function compareEnglishSources(contents:string[]):SourceQuality[]{
 const files=contents.map(parse),scored=files.map(score),byTime=files.map(f=>[...f.spoken].sort((a,b)=>a.start-b.start));
 const vocabulary=byTime.map(lines=>new Set(lines.flatMap(l=>words(l.text))));
 return scored.map((own,i)=>{
  const mine=byTime[i]!,others=byTime.filter((_,j)=>j!==i&&byTime[j]!.length>=30),otherWords=vocabulary.filter((_,j)=>j!==i&&byTime[j]!.length>=30);
  if(!others.length)return own;
  const issues={...own.issues};
  // Speech counts as missing only where every other file has some: one file's extra signs are not lost dialogue.
  const witness=others[0]!,agreed=others.slice(1).map(o=>around(witness,o)),have=around(witness,mine);
  const speech=witness.map((l,k)=>words(l.text).length>=2&&agreed.every(a=>a[k]!.length>0)),total=speech.filter(Boolean).length;
  const lacking=total>=30?speech.filter((is,k)=>is&&!have[k]!.length).length/total:0;
  // Two files that each lack a third of the other run on different clocks; neither is short of dialogue.
  const back=around(mine,witness),missing=lacking&&lacking-back.filter(a=>!a.length).length/Math.max(mine.length,1);
  if(missing>MISSING_FREE)issues.missing=Math.round(Math.min(50,150*(missing-MISSING_FREE)));
  if(others.length>=2){
   const odd=new Set<string>(),near2=others.map(o=>around(mine,o));
   mine.forEach((line,k)=>{
    const said=new Set(words(line.text));
    const heard=near2.map(a=>new Set(a[k]!.flatMap(l=>words(l.text))));
    for(const w of said){
     if(w.length<4||odd.has(w)||otherWords.some(v=>v.has(w)))continue;
     const max=w.length>=7?2:1;
     // "walks" for "walked" is another wording, not damage: the difference must lie before the ending.
     for(const v of heard[0]!)if(v.length>=4&&!said.has(v)&&heard.every(h=>h.has(v))&&v.slice(0,-2)!==w.slice(0,v.length-2)&&near(w,v,max)){odd.add(w);break;}
    }
   });
   // Names and British spellings differ between good files as well, so the first few are free.
   const points=Math.round(Math.min(20,3*(100*(odd.size-3)/Math.max(mine.length,100))));
   if(points>0)issues.disagrees=points;
  }
  return {...own,issues,score:Math.max(0,100-Object.values(issues).reduce((a,b)=>a+b,0))};
 });
}

export interface SourceCandidate {/** Place in the pipeline's ranking, best first. */rank:number;quality:SourceQuality;/** confirmed and corrected are one class: both lie on the video. */aligned:boolean;agreement?:number}
/** The pipeline's first choice, unless a file just as well aligned is clearly better written. */
export function chooseSource<T extends SourceCandidate>(candidates:T[]):T|undefined{
 const ranked=[...candidates].sort((a,b)=>Number(b.aligned)-Number(a.aligned)||a.rank-b.rank),first=ranked[0];
 if(!first)return;
 const margin=first.aligned?QUALITY_MARGIN:UNVERIFIED_MARGIN;
 return ranked.filter(c=>c.aligned===first.aligned&&c.quality.score>=first.quality.score+margin&&(c.agreement??1)>=(first.agreement??0)-.15)
  .sort((a,b)=>b.quality.score-a.quality.score||a.rank-b.rank)[0]??first;
}
