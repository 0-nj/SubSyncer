import {expect,it} from 'vitest';
import {withVideoTiming,timingRepresentatives} from '../src/verify/video-timing.js';
import {align} from '../src/verify/cues.js';
let at=30;const base=Array.from({length:300},(_,i)=>at+=2.2+((i*7919)%97)/11);
const track=(shift=0,drop=0)=>{const timeline=base.filter((_,i)=>!drop||i%drop!==0).map(t=>+(t+shift).toFixed(3));return {timeline,cues:timeline.map(t=>({start:t,end:t+1.6}))};};
const reference=(alternatives:ReturnType<typeof track>[])=>({...track(),alternatives,source:'embedded' as const,method:'mkv-index' as const,bytesRead:1});

it('aligns one track per distinct timing and keeps the same verdict',()=>{
 const many=reference([track(0.01),track(-0.02),track(0),track(0.03),track(0,40)]);
 expect(timingRepresentatives(many)).toHaveLength(1);
 const sub=base.map(t=>t+1.25),cues=sub.map(t=>({start:t,end:t+1.6}));
 const grouped=withVideoTiming({ok:true,status:200},sub,cues,many),single=withVideoTiming({ok:true,status:200},sub,cues,reference([]));
 expect(grouped).toMatchObject({agreement:single.agreement,timingAnchored:true});expect(grouped.offset).toBeCloseTo(single.offset!,2);
});

it('keeps genuinely different timings separate so contradictory tracks still block a correction',()=>{
 const contradictory=reference([track(0.01),track(5)]);
 expect(timingRepresentatives(contradictory)).toHaveLength(2);
 const sub=base.map(t=>t+0.4),v=withVideoTiming({ok:true,status:200},sub,sub.map(t=>({start:t,end:t+1.6})),contradictory);
 expect(v.groupConsistent).toBe(false);
});

it('returns an unchecked result instead of blocking past a playback deadline',()=>{
 const sub=base.map(t=>t+2.5),original={ok:true,status:200};
 const v=withVideoTiming(original,sub,sub.map(t=>({start:t,end:t+1.6})),reference([track(7)]),{deadlineAt:Date.now()-1});
 expect(v).toEqual(original);
});

import {trackTrust} from '../src/verify/video-timing.js';
import {timingReady} from '../src/label/timing.js';
const labelled=(shift:number,language:string,sdh=false,drop=0)=>({...track(shift,drop),language,...(sdh?{sdh:true}:{})});
const ranked=(primary:ReturnType<typeof labelled>,alternatives:ReturnType<typeof labelled>[])=>({...primary,alternatives,source:'embedded' as const,method:'mkv-index' as const,bytesRead:1});

it('ranks tracks: subtitle language, English, English SDH, original language, others',()=>{
 expect(trackTrust({timeline:[],language:'ar'},'ara','ko')).toBe(1);
 expect(trackTrust({timeline:[],language:'en'},'ar','ko')).toBe(2);
 expect(trackTrust({timeline:[],language:'en',sdh:true},'ar','ko')).toBe(3);
 expect(trackTrust({timeline:[],language:'ko'},'ar','ko')).toBe(4);
 expect(trackTrust({timeline:[],language:'fr'},'ar','ko')).toBe(5);
 expect(trackTrust({timeline:[]},'ar','ko')).toBe(5);
});

it('lets English timing correct a subtitle even when a separately timed French track disagrees',()=>{
 // The subtitle is 0.8 s early against the official English (and SDH) timing; French is timed on its own.
 const reference=ranked(labelled(0,'en'),[labelled(0,'en',true),labelled(-0.8,'fr',true,7)]);
 const sub=base.map(t=>t-0.8),v=withVideoTiming({ok:true,status:200},sub,sub.map(t=>({start:t,end:t+1.6})),reference,{language:'ar',originalLanguage:'en'});
 expect(v.groupConsistent).not.toBe(false);expect(v.offset).toBeCloseTo(0.8,1);expect(timingReady(v,true)).toBe(true);
 // Without language labels (an older cached reference) every track still counts, and the conflict blocks it.
 const old=ranked({...labelled(0,'en'),language:undefined} as any,[{...labelled(0,'en'),language:undefined} as any,{...labelled(-0.8,'fr',false,7),language:undefined} as any]);
 expect(withVideoTiming({ok:true,status:200},sub,sub.map(t=>({start:t,end:t+1.6})),old).groupConsistent).toBe(false);
});

it('uses an original-language track that fits clearly better, but a more trusted English track can still veto it',()=>{
 const sub=base.map(t=>t+1.5),cues=sub.map(t=>({start:t,end:t+1.6}));
 // English is timed unlike this subtitle (no fit); the Korean track matches it exactly.
 let at2=40;const unrelated=Array.from({length:300},(_,i)=>at2+=1.7+((i*104729)%61)/7);
 const english={timeline:unrelated,cues:unrelated.map(t=>({start:t,end:t+1.6})),language:'en'};
 const fits=withVideoTiming({ok:true,status:200},sub,cues,ranked(english as any,[labelled(0,'ko')]),{language:'ar',originalLanguage:'ko'});
 expect(timingReady(fits,true)).toBe(true);expect(fits.offset).toBeCloseTo(-1.5,1);
 // Equal fits that disagree: the more trusted English track decides.
 const tie=withVideoTiming({ok:true,status:200},sub,cues,ranked(labelled(3,'en'),[labelled(0,'ko')]),{language:'ar',originalLanguage:'ko'});
 expect(tie.offset).toBeCloseTo(1.5,1);
 // Korean fits clearly better, but English still fits part of it with a contradictory shift: English vetoes.
 const partly=base.map((t,i)=>i%8===0?t+4.9:t+3),englishPartly={timeline:partly,cues:partly.map(t=>({start:t,end:t+1.6})),language:'en'};
 const veto=withVideoTiming({ok:true,status:200},sub,cues,ranked(englishPartly as any,[labelled(0,'ko')]),{language:'ar',originalLanguage:'ko'});
 expect(veto.groupConsistent).toBe(false);
});

import {withinOneSecond} from '../src/verify/video-timing.js';
it('counts a drifting subtitle that stays within one second as synced, without shifting it',()=>{
 // +0.4 s at the start drifting to -0.8 s at the end, plus a few unmatched translator lines: no single shift fits.
 const sub=base.map((t,i)=>t+0.4-1.2*i/base.length+(i%23===0?3.5:0)),cues=sub.map(t=>({start:t,end:t+1.6}));
 expect(withinOneSecond(sub,base)).toBe(true);
 const v=withVideoTiming({ok:true,status:200},sub,cues,ranked(labelled(0,'en'),[]),{language:'ar'});
 expect(v.withinSecond).toBe(true);expect(timingReady(v,true)).toBe(true);
});
it('does not call an unrelated or partly matching subtitle synced',()=>{
 let at3=31;const unrelated=Array.from({length:300},(_,i)=>at3+=1.9+((i*104729)%67)/9);
 expect(withinOneSecond(unrelated,base)).toBe(false);
 // Good for the first two thirds, then 2.5 s late: a later third fails.
 expect(withinOneSecond(base.map((t,i)=>i>200?t+2.5:t),base)).toBe(false);
 // 1.5 s late everywhere: correctable, but not "within one second".
 expect(withinOneSecond(base.map(t=>t+1.5),base)).toBe(false);
});
it('still fixes a clean one-second delay but leaves a drifting within-a-second subtitle alone',()=>{
 const clean=base.map(t=>t+1),cleanV=withVideoTiming({ok:true,status:200},clean,clean.map(t=>({start:t,end:t+1.6})),ranked(labelled(0,'en'),[]),{language:'ar'});
 // Exactly one second sits on the boundary: either path must still let the clean correction through.
 expect(timingReady(cleanV,true)&&(cleanV.withinSecond!==true||cleanV.shiftImproves===true)).toBe(true);expect(cleanV.offset).toBeCloseTo(-1,1);
 const drift=base.map((t,i)=>t+0.4-1.2*i/base.length),driftV=withVideoTiming({ok:true,status:200},drift,drift.map(t=>({start:t,end:t+1.6})),ranked(labelled(0,'en'),[]),{language:'ar'});
 expect(driftV.withinSecond).toBe(true);
});
it('applies a clear 5-second correction when the corrected subtitle lands within a second, even if line groups differ',()=>{
 // Same translation, 5 s early, with merged lines and some lines the English track does not have.
 const sub=base.filter((_,i)=>i%7!==3).map((t,i)=>t-5+(i%11===0?2.4:0)),cues=sub.map(t=>({start:t,end:t+3.9}));
 const v=withVideoTiming({ok:true,status:200},sub,cues,ranked(labelled(0,'en'),[]),{language:'ar',originalLanguage:'en'});
 expect(v.withinSecond).not.toBe(true);expect(v.shiftVerified).toBe(true);expect(timingReady(v,true)).toBe(true);expect(v.offset).toBeCloseTo(5,0);
});
it('does not verify a correction for an unrelated subtitle',()=>{
 let at4=27;const unrelated=Array.from({length:300},(_,i)=>at4+=2.1+((i*7907)%71)/8);
 const v=withVideoTiming({ok:true,status:200},unrelated,unrelated.map(t=>({start:t,end:t+1.6})),ranked(labelled(0,'en'),[]),{language:'ar'});
 expect(v.shiftVerified).not.toBe(true);expect(v.withinSecond).not.toBe(true);expect(timingReady(v,true)).toBe(false);
});

it('corrects a 24 vs 23.976 fps WEB subtitle against a dense BluRay SDH reference (Rick and Morty S05E04)',async()=>{
 const {readFile}=await import('node:fs/promises');
 const fixture=JSON.parse(await readFile(new URL('./fixtures/rick-morty-s05e04-timing.json',import.meta.url),'utf8'));
 const {subtitle,reference,fps}=fixture;
 // Neither the drift-free fit nor the opposite-tilt fit is a rival explanation.
 const a=align(subtitle.timeline,reference.timeline,{matchTolerance:.5,videoFps:fps});
 expect(a.rate).toBeCloseTo(1.0012,3);expect(a.agreement-(a.runnerUp??0)).toBeGreaterThanOrEqual(.2);
 const v=withVideoTiming({ok:true,status:200},subtitle.timeline,subtitle.cues,{...reference,fps,source:'embedded',method:'mkv-index',bytesRead:0},{language:'ar'});
 expect(v.shiftVerified).toBe(true);expect(timingReady(v,true)).toBe(true);
 // Uncorrected it is not within a second, and an unrelated timeline never passes the dense track.
 expect(withinOneSecond(subtitle.timeline,reference.timeline)).toBe(false);
 let at=31;const unrelated=Array.from({length:400},(_,i)=>at+=1.9+((i*104729)%67)/30);
 expect(withinOneSecond(unrelated,reference.timeline)).toBe(false);
});
it('nudges a subtitle under a second late when one clear correction measurably tightens it, even if line groups differ',()=>{
 // Gremlins, 2026-12-03: 0.92 s late, 86% vs 46%, groups inconsistent; it used to be called in sync and left late.
 const sub=base.filter((_,i)=>i%7!==3).map((t,i)=>t+.9+(i%11===0?2.4:0)),cues=sub.map(t=>({start:t,end:t+3.9}));
 const v=withVideoTiming({ok:true,status:200},sub,cues,ranked(labelled(0,'en'),[]),{language:'ar',originalLanguage:'en'});
 expect(v.shiftVerified).toBe(true);expect(timingReady(v,true)).toBe(true);expect(v.offset).toBeCloseTo(-.9,1);
 // An unrelated subtitle still gets no correction.
 let at=27;const unrelated=Array.from({length:300},(_,i)=>at+=2.1+((i*7907)%71)/8);
 expect(withVideoTiming({ok:true,status:200},unrelated,unrelated.map(t=>({start:t,end:t+1.6})),ranked(labelled(0,'en'),[]),{language:'ar'}).shiftVerified).not.toBe(true);
});
