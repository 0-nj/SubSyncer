import {formatClock,isAssContent,parseClock} from './timestamps.js';
/** ASS clock (`H:MM:SS.cc`) in seconds; undefined for anything malformed. */
function assSeconds(raw:string):number|undefined{const clock=parseClock(raw.trim());if(!clock||clock.sep!=='.'||!/^\d+:[0-5]\d:[0-5]\d\./.test(raw.trim()))return;return clock.seconds;}
/** The first `\anN` alignment override (other than the default bottom-centre 2) in a dialogue's tags. */
function alignment(raw:string):string{
 for(let open=raw.indexOf('{');open>=0;open=raw.indexOf('{',open+1)){
  const close=raw.indexOf('}',open);if(close<0)break;
  const m=/\\an([1-9])/.exec(raw.slice(open,close));if(m)return m[1]!=='2'?'{\\an'+m[1]+'}':'';
  open=close;
 }
 return '';
}
/** Override blocks are found with indexOf, so an unclosed `{` run stays linear. */
export function assDialogueText(raw:string):string{
 let drawing=false,result='',at=0;
 while(at<raw.length){
  const open=raw.indexOf('{',at),close=open<0?-1:raw.indexOf('}',open);
  if(close<0){if(!drawing)result+=raw.slice(at);break;}
  if(!drawing)result+=raw.slice(at,open);
  const mode=/\\p(\d+)(?=\\|\s|\})/.exec(raw.slice(open,close+1));if(mode)drawing=Number(mode[1])>0;
  at=close+1;
 }
 return result.replace(/\\[Nn]/g,'\n').replace(/\\h/g,' ').trim();
}
/** Whether any `{\…}` override block is closed; linear, unlike a regex over unclosed runs. */
const hasOverride=(text:string)=>{const open=text.indexOf('{\\');return open>=0&&text.indexOf('}',open)>=0;};
/** A large ASS file cut to its section headers, Format lines and Dialogue lines (no Comment, fonts or pictures), so it
 *  converts as usual. Still too large: refused as before. */
function assDialogueOnly(content:string):string{
 const kept:string[]=[];
 for(const line of content.replace(/^\uFEFF/,'').split(/\r?\n/))if(/^\[|^Format:|^Dialogue:/i.test(line)&&!/\\p[1-9]/.test(line))kept.push(line);
 const out=kept.join('\n');
 return Buffer.byteLength(out)>MAX_SUBTITLE_BYTES?convertLarge(out):out;
}
/** Dialogue lines with override tags stripped to what the converter keeps ({\anN}), for a file still over 2 MB. */
function convertLarge(content:string):string{
 return content.split('\n').map(line=>/^Dialogue:/i.test(line)?line.replace(/\{(?![^{}]*\\an[1-9])[^{}]*\}/g,''):line).join('\n');
}
/** Import ASS dialogue only; `{\anN}` alignment survives so signs stay off the dialogue line. */
export function normalizeSubtitle(content:string):string{return convertSubtitle(content).content;}
/** As normalizeSubtitle, also reporting ASS dialogue lines skipped for malformed timing. */
/** ASS/SSA input may be larger: styling and sign typesetting take most of it, and the dialogue kept must fit 2 MB
 *  (prod 2026-12-22/23: 15 TsukiHime/AniNZB anime tracks refused at 2 MB). */
export const MAX_ASS_INPUT_BYTES=16_000_000;
const MAX_SUBTITLE_BYTES=2_000_000;
export function convertSubtitle(content:string):{content:string;skipped:number}{
 const bytes=Buffer.byteLength(content);
 if(bytes>MAX_ASS_INPUT_BYTES||(bytes>MAX_SUBTITLE_BYTES&&!isAssContent(content)))throw Error('Subtitle exceeds 2 MB limit');
 if(bytes<=MAX_SUBTITLE_BYTES)return convertWithin(content);
 const cut=assDialogueOnly(content);
 if(Buffer.byteLength(cut)>MAX_SUBTITLE_BYTES)throw Error('Subtitle exceeds 2 MB limit');
 return convertWithin(cut);
}
function convertWithin(content:string):{content:string;skipped:number}{
 if(!isAssContent(content)){
  // Some providers put ASS overrides inside an otherwise ordinary SRT cue; `{\anN}` stays (iPlayer signs use {\an8}).
  if(!hasOverride(content))return {content,skipped:0};
  return {skipped:0,content:content.split(/\r?\n\s*\r?\n/).map(block=>{
   const lines=block.split(/\r?\n/),timing=lines.findIndex(line=>line.includes('-->'));
   if(timing<0)return block;
   const body=lines.slice(timing+1).join('\n');
   return lines.slice(0,timing+1).join('\n')+'\n'+(hasOverride(body)?alignment(body)+assDialogueText(body):body);
  }).join('\n\n')};
 }
 let fields=['Marked','Start','End','Style','Name','MarginL','MarginR','MarginV','Effect','Text'],events=false,skipped=0;const cues:Array<{start:number;end:number;text:string;order:number}>=[];
 for(const line of content.replace(/^\uFEFF/,'').split(/\r?\n/)){
  if(/^\[/.test(line)){events=/^\[Events\]/i.test(line);continue;}
  if(events&&/^Format:/i.test(line)){fields=line.slice(line.indexOf(':')+1).split(',').map(x=>x.trim());continue;}
  if(!/^Dialogue:/i.test(line))continue;
  const raw=line.slice(line.indexOf(':')+1).trim(),parts=raw.split(','),textIndex=fields.findIndex(x=>x.toLowerCase()==='text'),startIndex=fields.findIndex(x=>x.toLowerCase()==='start'),endIndex=fields.findIndex(x=>x.toLowerCase()==='end');
  if(textIndex!==fields.length-1||startIndex<0||endIndex<0||parts.length<fields.length)throw Error('Unsupported ASS dialogue layout');
  const dialogue=parts.slice(textIndex).join(","),text=assDialogueText(dialogue);if(!text)continue;
  // One damaged timestamp costs that line, not the whole file.
  const start=assSeconds(parts[startIndex]!),end=assSeconds(parts[endIndex]!);
  if(start===undefined||end===undefined){skipped++;continue;}
  cues.push({start,end,text:alignment(dialogue)+text,order:cues.length});
 }
 if(!cues.length)throw Error(skipped?'Invalid ASS subtitle timing':'No ASS/SSA subtitle dialogue found');
 // ASS events need not be in time order; SRT players and our rewrites expect it.
 cues.sort((a,b)=>a.start-b.start||a.order-b.order);
 return {skipped,content:cues.map((cue,i)=>(i+1)+'\n'+formatClock(cue.start)+' --> '+formatClock(cue.end)+'\n'+cue.text).join('\n\n')+'\n'};
}
