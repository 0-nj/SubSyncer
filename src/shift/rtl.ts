import {isAssContent} from './timestamps.js';
/** Right-to-left marks for players that lay Arabic out left to right. Applied only as a file leaves the server:
 *  stored, shared and compared text never carries them. ARABIC_RTL_MARKS=0 turns it off. */
const ARABIC=/[ء-يٮ-ۓۺ-ۿ]/;
const RLE='‫',PDF='‬';
const BIDI=/[؜‎‏‪-‮⁦-⁩]/;
const EDGE_BIDI=/^[؜‎‏‪-‮⁦-⁩]+|[؜‎‏‪-‮⁦-⁩]+$/g;
const MIRROR:Record<string,string>={'(':')',')':'(','[':']',']':'[','«':'»','»':'«'};
// ♪ / ♫ (song lines) are neutral edges too, as in AMS Localization's END_PUNCT (MIT). Braces are not: in subtitle
// text they open and close ASS override tags ({\an8}), which tags() keeps apart.
const NEUTRAL=/[\s\-–—()[\]«»"'.!?؟،,;؛…:♪♫]/;
const END=/[.!?؟،,;؛…:]/;
const MAX_LINE=2000;
/** Leading tags, text, trailing tags. Tags inside the text stay where they are. */
function tags(line:string):[string,string,string]{
 const lead=/^(?:\s*(?:<[^<>]*>|\{[^{}]*\}))*/.exec(line)![0],rest=line.slice(lead.length);
 let end=rest.length;
 for(;;){
  let e=end;while(e>0&&/\s/.test(rest[e-1]!))e--;
  const close=rest[e-1],open=close==='>'?rest.lastIndexOf('<',e-1):close==='}'?rest.lastIndexOf('{',e-1):-1;
  if(open<0)break;
  end=open;
 }
 return [lead,rest.slice(0,end),rest.slice(end)];
}
function edges(text:string):[string,string,string]{
 let a=0,b=text.length;
 while(a<b&&NEUTRAL.test(text[a]!))a++;
 while(b>a&&NEUTRAL.test(text[b-1]!))b--;
 return [text.slice(0,a),text.slice(a,b),text.slice(b)];
}
const flip=(run:string)=>[...run].reverse().map(ch=>MIRROR[ch]??ch).join('');
/** How a line is stored: end punctuation first or dash last = reversed. A leading ellipsis alone may be a continued sentence. */
function order(text:string):'reversed'|'normal'|undefined{
 const t=text.trim(),first=t[0]??'',last=t[t.length-1]??'';
 const dashFirst=/^[-–—]\s*\S/.test(t),dashLast=/\s[-–—]$/.test(t);
 if(dashFirst!==dashLast)return dashLast?'reversed':'normal';
 if(END.test(first)&&!END.test(last)&&!/^(?:\.{2,}|…)/.test(t))return 'reversed';
 if(END.test(last)&&!END.test(first))return 'normal';
 return undefined;
}
/** Round and square brackets close in order (guillemets are left to the text). */
function balanced(text:string):boolean{
 const stack:string[]=[];
 for(const ch of text){
  if(ch==='('||ch==='[')stack.push(ch);
  else if(ch===')'||ch===']'){if(stack.pop()!==(ch===')'?'(':'['))return false;}
 }
 return !stack.length;
}
/** Swap the neutral edges of a reversed line. Punctuation moves without the space it had on the far side
 *  (`! كلا` -> `كلا!`); a dash or a note keeps its space (`.نعم -` -> `- نعم.`, `.أحبك ♪` -> `♪ أحبك.`). */
function swapEdges(lead:string,body:string,trail:string,kept=''):string{
 const head=flip(trail),tail=flip(lead);
 return (/[-–—♪♫]/.test(head)?head:head.trimEnd())+body+kept+(/[-–—♪♫]/.test(tail)?tail:tail.trimStart());
}
function unreverse(text:string):string{
 const t=text.trim();
 // `- .نعم`: a dash first and the end punctuation still at the start of the sentence.
 const dashed=/^([-–—]\s*)([.!?؟،,;؛…]+)\s*(\S.*)$/u.exec(t);
 if(dashed&&!END.test(t[t.length-1]??''))return dashed[1]+dashed[3]!.trimEnd()+dashed[2];
 const ellipsis=/^(?:\.{2,}|…)/.test(t)&&!END.test(t[t.length-1]??'');
 const [lead,body,trail]=edges(t);
 if(!body)return text;
 // ؟ and ؛ are right-to-left letters to the layout, so some reversed files leave them at the end: keep them there.
 const kept=/^[؟؛]+/.exec(trail)?.[0]??'';
 if(order(t)!=='reversed'&&!ellipsis){
  // `(أنا لا أحلم (والت`, `كريس) هذا رائع)`: only the brackets show the reversal, so swap only when that closes them.
  const swapped=swapEdges(lead,body,trail.slice(kept.length),kept);
  return !balanced(t)&&balanced(swapped)?swapped:text;
 }
 return swapEdges(lead,body,trail.slice(kept.length),kept);
}
export function arabicRtl(content:string):string{
 if(process.env.ARABIC_RTL_MARKS==='0'||!ARABIC.test(content))return content;
 const ass=isAssContent(content),rows=content.split('\n');
 const each=(visit:(line:string)=>string)=>rows.map(row=>{
  const cr=row.endsWith('\r'),line=cr?row.slice(0,-1):row;
  if(!ARABIC.test(line))return row;
  let out=line;
  if(ass){
   const m=/^(\s*Dialogue:(?:[^,]*,){9})(.*)$/.exec(line);
   if(m)out=m[1]+m[2]!.split(/(\\[Nn])/).map(part=>/^\\[Nn]$/.test(part)?part:visit(part)).join('');
  }else if(!line.includes('-->'))out=visit(line);
  return out+(cr?'\r':'');
 }).join('\n');
 let reversed=0,normal=0;
 each(line=>{if(line.length<=MAX_LINE&&ARABIC.test(line)){const o=order(tags(line)[1].replace(EDGE_BIDI,''));if(o==='reversed')reversed++;else if(o==='normal')normal++;}return line;});
 // Only a file that is clearly reversed as a whole is repaired; a stray line is left as written.
 const repair=reversed>=3&&reversed>normal*2;
 return each(line=>{
  if(line.length>MAX_LINE||!ARABIC.test(line))return line;
  const [lead,raw,trail]=tags(line);
  if(!ARABIC.test(raw))return line;
  const text=raw.replace(EDGE_BIDI,'');
  if(BIDI.test(text))return line; // marked inside by its author
  return lead+RLE+(repair?unreverse(text):text)+PDF+trail;
 });
}
