import {describe,expect,it,vi} from 'vitest';
import {loadConfig} from '../src/config.js';
import {VideoTimingService} from '../src/video-sync/service.js';
import {SelectionRecheck,type SelectionInput} from '../src/selection-recheck.js';

let seed=5;const random=()=>(seed=(seed*16807)%2147483647)/2147483647;
const vocabulary=Array.from({length:600},(_,i)=>'w'+i.toString(36)+['a','o','e','i'][i%4]);
const sentence=()=>Array.from({length:5+Math.floor(random()*5)},()=>vocabulary[Math.floor(random()*vocabulary.length)]).join(' ');
const stamp=(t:number)=>{const ms=Math.round(Math.max(0,t)*1000),h=Math.floor(ms/3600000),m=Math.floor(ms/60000)%60,s=Math.floor(ms/1000)%60;return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')},${String(ms%1000).padStart(3,'0')}`;};
const srt=(cues:Array<{t:number;text:string}>)=>cues.map((c,i)=>`${i+1}\n${stamp(c.t)} --> ${stamp(c.t+1.8)}\n${c.text}`).join('\n\n')+'\n';
const lines:Array<{t:number;text:string}>=[];{let t=20;for(let i=0;i<400;i++){t+=2+random()*5;lines.push({t:Math.round(t*1000)/1000,text:sentence()});}}
const timeline=lines.map(l=>l.t);
const reference={timeline,cues:timeline.map(t=>({start:t,end:t+1.8})),source:'embedded' as const,method:'mkv-index' as const,bytesRead:100,trusted:true};
const owner='c'.repeat(32);
const base:SelectionInput={owner,mediaId:'tt9',type:'movie',extras:{filename:'Video.mkv',videoHash:'0123456789abcdef'},original:'',fallback:{offset:0,rate:1,flags:'a'},filename:'Picked.srt',language:'en'};
const store=()=>{const timing=new VideoTimingService();vi.spyOn(timing,'cached').mockReturnValue({extras:base.extras,reference,status:'ready'});
 return new SelectionRecheck(timing,()=>({...loadConfig({PUBLIC_MODE:'true',AUTO_SHIFT:'true'}),torboxApiKey:'k'}));};
const id=(path:string)=>path.split('/')[2]!.replace('.srt','');
const starts=(body:string)=>[...body.matchAll(/(\d\d):(\d\d):(\d\d),(\d\d\d) -->/g)].map(m=>+m[1]!*3600+ +m[2]!*60+ +m[3]!+ +m[4]!/1000);
const onVideo=(body:string)=>{const got=starts(body);return got.filter(t=>timeline.some(r=>Math.abs(r-t)<.1)).length/got.length;};

describe('the picked file timed by words, or replaced by a closer one, when opened',()=>{
 it('a picked release that cannot be timed by the video is timed by the words of one that can',async()=>{
  // The same text, its lines in another order of breaks and cut in several places with a frame rate on top.
  const picked=srt(lines.map((l,i)=>({t:(l.t+(i<120?4:i<260?31:-9))*25/23.976,text:l.text})));
  const s=store(),r=(await s.download(id(s.ticket({...base,original:picked,alternatives:[{original:srt(lines),filename:'Other.srt',language:'en'}]})!)))!;
  expect(r.wordTimed).toBe(true);
  expect(['corrected','confirmed']).toContain(r.timingStatus);
  expect(r.filename).toBe('Picked.srt');expect(onVideo(r.body)).toBeGreaterThan(.9);
 });
 it('a loosely fitting pick gives way to a file that fits clearly closer',async()=>{
  // Most lines of the picked file start 0.35-0.7 s off: within a second (in sync), but loosely.
  const loose=srt(lines.map(l=>({t:l.t+(random()<.7?(.35+random()*.35)*(random()<.5?-1:1):0),text:l.text})));
  const alone=store(),a=(await alone.download(id(alone.ticket({...base,original:loose})!)))!;
  expect(['confirmed','corrected']).toContain(a.timingStatus);
  const s=store(),r=(await s.download(id(s.ticket({...base,original:loose,alternatives:[{original:srt(lines),filename:'Close.srt',language:'en'}]})!)))!;
  expect(r).toMatchObject({closer:true,fallbackUsed:true,filename:'Close.srt'});expect(onVideo(r.body)).toBeGreaterThan(.95);
 });
 it('a pick that fits well stays',async()=>{
  const s=store(),r=(await s.download(id(s.ticket({...base,original:srt(lines),alternatives:[{original:srt(lines.map(l=>({...l,text:l.text+' x'}))),filename:'Other.srt',language:'en'}]})!)))!;
  expect(r.filename).toBe('Picked.srt');expect(r.closer).toBeUndefined();expect(r.fallbackUsed).toBe(false);
 });
});
