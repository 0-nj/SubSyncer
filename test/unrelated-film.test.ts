import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import {alignAISource,checkAISource,unrelatedToVideo} from '../src/ai/source-timing.js';

// Real timing fixtures (timings only). Same-title pairs must never be called another film; cross-title pairs must.
const fx=(f:string)=>JSON.parse(readFileSync(new URL('./fixtures/'+f,import.meta.url),'utf8'));
const starts=(x:any):number[]=>Array.isArray(x)?x.map((c:any)=>typeof c==='number'?c:c.start):x.timeline;
const cg=fx('crow-girl-s01e01-timing.json'),dm=fx('dark-matter-timing.json'),mo=fx('mohicans-timing.json'),sy=fx('sympathizer-timing.json'),rm=fx('rick-morty-s05e04-timing.json'),dw=fx('dark-winds-onsets.json');
const titles:Record<string,{video:number[];subtitles:Record<string,number[]>}>={
 crowGirl:{video:starts(cg.reference),subtitles:{target:starts(cg.target)}},
 darkMatter:{video:starts(dm.reference),subtitles:{subtitle:starts(dm.subtitle)}},
 // fragment and differentTiming are the right film that ordinary timing checks cannot confirm.
 mohicans:{video:starts(mo.reference),subtitles:{promising:starts(mo.promising),fragment:starts(mo.fragment),differentTiming:starts(mo.differentTiming),otherAddon:starts(mo.otherAddon)}},
 sympathizer:{video:sy.tracks[0].cues.map((c:any)=>c.start),subtitles:{candidate:starts(sy.candidate)}},
 rickMorty:{video:starts(rm.reference),subtitles:{subtitle:starts(rm.subtitle)}},
 darkWinds:{video:starts(dw.reference),subtitles:{candidate:starts(dw.candidate)}},
};
const pairs=Object.entries(titles).flatMap(([video,v])=>Object.entries(titles).flatMap(([title,t])=>Object.entries(t.subtitles).map(([name,subtitle])=>({video,title,name,reference:v.video,subtitle}))));

it.each(pairs.filter(p=>p.video===p.title).map(p=>[p.video+' '+p.name,p] as const))('keeps the right film: %s',async(_,p)=>{
 expect(await unrelatedToVideo(p.subtitle,p.reference)).not.toBe(true);
},20000);
it('calls another film unrelated wherever there is enough to decide',async()=>{
 const results=[];for(const p of pairs.filter(p=>p.video!==p.title))results.push({pair:p.video+' <- '+p.title+'.'+p.name,unrelated:await unrelatedToVideo(p.subtitle,p.reference)});
 expect(results.filter(r=>r.unrelated===false).map(r=>r.pair)).toEqual([]);
 expect(results.filter(r=>r.unrelated===true).length).toBeGreaterThan(results.length*0.8);
},120000);

it('turns an unconfirmed AI source from another film into a mismatch, and leaves the right film alone',async()=>{
 const clock=(t:number)=>new Date(Math.round(t*1000)).toISOString().slice(11,23).replace('.',',');
 const srt=(cues:Array<{start:number;end:number}>)=>cues.map((c,i)=>`${i+1}\n${clock(c.start)} --> ${clock(Math.max(c.end,c.start+0.5))}\nline ${i}`).join('\n\n');
 // Dark Matter's video with the Mohicans subtitle: the plain timing check could only say "unconfirmed".
 const video={timeline:titles.darkMatter!.video,source:'embedded' as const,method:'mkv-index' as const,bytesRead:1};
 const other=srt(mo.promising);
 expect(alignAISource(other,video).status).toBe('unconfirmed');
 expect((await checkAISource(other,video)).status).toBe('mismatch');
 expect((await checkAISource(srt(dm.subtitle.cues??dm.subtitle.timeline.map((t:number)=>({start:t,end:t+1}))),video)).status).not.toBe('mismatch');
},60000);
