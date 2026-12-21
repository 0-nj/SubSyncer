import {describe,expect,it} from 'vitest';
import {planByWords} from '../src/verify/word-timing.js';
import {retimeSubtitle,retimeAt} from '../src/verify/line-retime.js';

let seed=11;const random=()=>(seed=(seed*16807)%2147483647)/2147483647;
const vocabulary=Array.from({length:600},(_,i)=>'w'+i.toString(36)+['a','o','e','i'][i%4]);
const sentence=()=>Array.from({length:5+Math.floor(random()*5)},()=>vocabulary[Math.floor(random()*vocabulary.length)]).join(' ');
const stamp=(t:number)=>{const ms=Math.round(Math.max(0,t)*1000),h=Math.floor(ms/3600000),m=Math.floor(ms/60000)%60,s=Math.floor(ms/1000)%60;return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')},${String(ms%1000).padStart(3,'0')}`;};
const srt=(cues:Array<{t:number;text:string}>)=>cues.map((c,i)=>`${i+1}\n${stamp(c.t)} --> ${stamp(c.t+1.8)}\n${c.text}`).join('\n\n')+'\n';
function episode(){seed=11;const out:Array<{t:number;text:string}>=[];let t=20;for(let i=0;i<400;i++){t+=2+random()*5;out.push({t:Math.round(t*1000)/1000,text:sentence()});}return out;}
const synced=episode();
/** Another release of the same text: some lines merged, timed for another cut. */
function release(shift:(t:number)=>number){
 const out:Array<{t:number;text:string}>=[];
 for(let i=0;i<synced.length;i++){const c=synced[i]!;if(i%15===7&&synced[i+1]){out.push({t:shift(c.t),text:c.text+'\n'+synced[i+1]!.text});i++;}else out.push({t:shift(c.t),text:c.text});}
 return out;
}
const starts=(body:string)=>[...body.matchAll(/(\d\d):(\d\d):(\d\d),(\d\d\d) -->/g)].map(m=>+m[1]!*3600+ +m[2]!*60+ +m[3]!+ +m[4]!/1000);
const onSynced=(body:string)=>{const ref=synced.map(c=>c.t);const got=starts(body);return got.filter(t=>ref.some(r=>Math.abs(r-t)<.05)).length/got.length;};

describe('timing by shared words',()=>{
 it('puts a release made for another cut back on the synced file, stretch by stretch',()=>{
  const cut=srt(release(t=>t<700?t+3:t+26.5));
  const plan=planByWords(cut,srt(synced))!;
  expect(plan).not.toBeNull();expect(plan.segments).toHaveLength(2);
  expect(retimeAt(plan,300)).toBeCloseTo(297,1);expect(retimeAt(plan,1200)).toBeCloseTo(1173.5,1);
  expect(onSynced(retimeSubtitle(cut,plan)!)).toBeGreaterThan(.95);
 });
 it('finds a release made for 25 fps',()=>{
  const pal=srt(release(t=>t*25/23.976+1.2));
  const plan=planByWords(pal,srt(synced))!;
  expect(plan?.rate).toBeCloseTo(23.976/25,4);
  expect(onSynced(retimeSubtitle(pal,plan)!)).toBeGreaterThan(.9);
 });
 it('leaves a file already on the synced one where it is',()=>{
  const plan=planByWords(srt(release(t=>t)),srt(synced))!;
  expect(plan.segments.every(s=>Math.abs(s.delta)<.01)).toBe(true);
 });
 it('finds nothing between different texts, or between too few lines',()=>{
  seed=99;const other=srt(synced.map(c=>({t:c.t,text:sentence()})));
  expect(planByWords(other,srt(synced))).toBeNull();
  expect(planByWords(srt(synced.slice(0,30)),srt(synced.slice(0,30)))).toBeNull();
 });
 it('ignores phrases said more than once',()=>{
  // The same four words on every line give no anchor at all.
  const chorus=srt(synced.map(c=>({t:c.t+5,text:'la la la la'})));
  expect(planByWords(chorus,srt(synced.map(c=>({t:c.t,text:'la la la la'}))))).toBeNull();
 });
});
