import {createHmac,timingSafeEqual} from 'node:crypto';
import {convertSubtitle} from './shift/formats.js';
import {cueBlocks,formatAssClock,formatClock} from './shift/timestamps.js';
import {signingKey} from './shift/route.js';

/**
 * Dual subtitles for language learners: the install's own language at the bottom of the screen and the language
 * being learned at the top, built from two files SubSyncer already serves (each already synced to the video).
 *
 * Layouts:
 *  - `a` ASS, two styles: learning language top-centre, main language bottom-centre (default).
 *  - `t` SRT, learning cues marked `{\an8}` (top); for installs that convert styled subtitles to SRT.
 *  - `s` SRT stacked: one bottom block per moment, learning line(s) above the main line(s); shows in every player.
 */
export type DualLayout='a'|'t'|'s';
export const DUAL_LAYOUTS=['top','stacked'] as const;
export type DualLayoutSetting=typeof DUAL_LAYOUTS[number];

/** Each file is read at most this large; both together stay under the 2 MB subtitle limit used elsewhere. */
export const DUAL_SOURCE_LIMIT=2_000_000;
const MAX_CUES=20_000;

const sign=(body:string)=>createHmac('sha256',signingKey()).update('dual:'+body).digest().subarray(0,16).toString('base64url');

/** `/dual/<layout>/<base64url main>/<base64url learning>.<sig>.srt`; only server-issued pairs are served. */
export function buildDualPath(main:string,learning:string,layout:DualLayout):string{
 const body=`${layout}/${Buffer.from(main,'utf8').toString('base64url')}/${Buffer.from(learning,'utf8').toString('base64url')}`;
 return `/dual/${body}.${sign(body)}.srt`;
}
export function parseDualPath(pathname:string):{layout:DualLayout;main:string;learning:string}|null{
 if(pathname.length>16_000)return null;
 // links issued while colours could be chosen (a-<hex>-<hex>) still open; both languages are white now
 const m=/^\/dual\/([ats](?:-[0-9a-f]{6}-[0-9a-f]{6})?)\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{22})\.srt$/.exec(pathname);
 if(!m)return null;
 const expected=Buffer.from(sign(`${m[1]}/${m[2]}/${m[3]}`)),actual=Buffer.from(m[4]!);
 if(expected.length!==actual.length||!timingSafeEqual(expected,actual))return null;
 return {layout:m[1]!.slice(0,1) as DualLayout,main:Buffer.from(m[2]!,'base64url').toString('utf8'),learning:Buffer.from(m[3]!,'base64url').toString('utf8')};
}

/** The own-server subtitle links a dual pair may combine: synced files, picks, tickets, shared and finished AI files.
 *  Never `/ai/job/` (opening it starts a translation) and never another `/dual/` link. */
export function dualSourcePath(url:string,publicUrl:string|undefined):string|undefined{
 if(!publicUrl)return;
 let u:URL,own:URL;try{u=new URL(url);own=new URL(publicUrl);}catch{return;}
 if(u.origin!==own.origin||u.search||u.hash)return;
 return /^\/(?:shift|select|file|sync\/download|ai\/download)\/[\w./-]+\.srt$/.test(u.pathname)&&!u.pathname.includes('..')?u.pathname:undefined;
}

export interface DualCue{start:number;end:number;text:string}
const BIDI=/[‎‏‪-‮⁦-⁩]/g;
/** Dialogue cues of any SRT/WebVTT/ASS body: signs (`{\anN}`) and empty cues are dropped, tags kept as SRT tags. */
export function dualCues(body:string):DualCue[]{
 const srt=convertSubtitle(body.replace(/^﻿/,'')).content,out:DualCue[]=[];
 for(const block of cueBlocks(srt)){
  const h=block.header;if(!h||!(h.end>h.start))continue;
  const raw=block.lines.slice(block.timing+1).join('\n');
  if(/^\s*\{\\an[1-9]\}/.test(raw))continue;               // a sign or caption placed elsewhere on screen
  const text=raw.replace(/\{[^}]*\}/g,'').replace(BIDI,'').split('\n').map(l=>l.trim()).filter(Boolean).join('\n');
  if(!text)continue;
  out.push({start:h.start,end:h.end,text});
  if(out.length>=MAX_CUES)break;
 }
 return out.sort((a,b)=>a.start-b.start);
}

const plain=(text:string)=>text.replace(/<[^>]*>/g,'');
/** ASS text: line breaks as \N, braces (override blocks) neutralised, SRT italics kept. */
const assText=(text:string)=>text.replace(/[{}]/g,m=>m==='{'?'(':')').replace(/<i>/gi,'{\\i1}').replace(/<\/i>/gi,'{\\i0}').replace(/<[^>]*>/g,'').replace(/\n/g,'\\N');

/** Both languages white with a black outline; the learning language a little smaller. */
const ASS_HEADER=`[Script Info]
; SubSyncer dual subtitles
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Main,Arial,64,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,3.2,1,2,90,90,60,1
Style: Learning,Arial,56,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,3,1,8,90,90,50,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

/** The main cue a learning cue belongs with: the one it overlaps most (at least a fifth of the shorter of the two). */
function pairLearning(main:DualCue[],learning:DualCue[]):{byMain:Map<number,DualCue[]>;alone:DualCue[]}{
 const byMain=new Map<number,DualCue[]>(),alone:DualCue[]=[];let first=0;
 for(const cue of learning){
  while(first<main.length&&main[first]!.end<=cue.start)first++;
  let best=-1,bestOverlap=0;
  for(let i=first;i<main.length&&main[i]!.start<cue.end;i++){
   const m=main[i]!,overlap=Math.min(m.end,cue.end)-Math.max(m.start,cue.start);
   if(overlap>bestOverlap){bestOverlap=overlap;best=i;}
  }
  if(best>=0&&bestOverlap>=0.2*Math.min(cue.end-cue.start,main[best]!.end-main[best]!.start))(byMain.get(best)??byMain.set(best,[]).get(best)!).push(cue);
  else alone.push(cue);
 }
 return {byMain,alone};
}

/** One subtitle file with both languages; `main` stays at the bottom, `learning` above it. */
export function mergeDual(mainBody:string,learningBody:string,layout:DualLayout):string{
 const main=dualCues(mainBody),learning=dualCues(learningBody);
 if(!main.length&&!learning.length)throw Error('No subtitle dialogue to combine');
 if(layout==='a'){
  const line=(c:DualCue,style:string)=>`Dialogue: 0,${formatAssClock(c.start)},${formatAssClock(c.end)},${style},,0,0,0,,${assText(c.text)}`;
  const events=[...main.map(c=>({c,style:'Main'})),...learning.map(c=>({c,style:'Learning'}))].sort((a,b)=>a.c.start-b.c.start);
  return ASS_HEADER+events.map(e=>line(e.c,e.style)).join('\n')+'\n';
 }
 if(layout==='t'){
  const cues=[...main.map(c=>({...c,top:false})),...learning.map(c=>({...c,top:true}))].sort((a,b)=>a.start-b.start||Number(a.top)-Number(b.top));
  return cues.map((c,i)=>`${i+1}\n${formatClock(c.start)} --> ${formatClock(c.end)}\n${c.top?'{\\an8}':''}${c.text}`).join('\n\n')+'\n';
 }
 // Stacked: one block per main-language line, with the learning line(s) said at the same moment above it, for that
 // line's whole time. The two languages change together instead of each line coming and going on its own; a learning
 // line with no main line beside it is shown alone at its own time.
 const {byMain,alone}=pairLearning(main,learning);
 const blocks=[...main.map((cue,i)=>({start:cue.start,end:cue.end,text:[...(byMain.get(i)??[]).map(c=>plain(c.text)),cue.text].join('\n')})),
  ...alone.map(c=>({start:c.start,end:c.end,text:plain(c.text)}))].sort((a,b)=>a.start-b.start);
 return blocks.map((b,i)=>`${i+1}\n${formatClock(b.start)} --> ${formatClock(b.end)}\n${b.text}`).join('\n\n')+'\n';
}

/** Path-level layout: ASS unless the install sends styled subtitles as SRT, or chose the stacked layout. */
export function dualLayoutFor(setting:DualLayoutSetting|undefined,convertAss:boolean|undefined):DualLayout{
 return setting==='stacked'?'s':convertAss?'t':'a';
}
