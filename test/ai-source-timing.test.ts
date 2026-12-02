import {it,expect} from 'vitest';
import {alignAISource} from '../src/ai/source-timing.js';
import {parseTimeline} from '../src/verify/cues.js';
const times:number[]=[];let time=10,seed=314159;
for(let i=0;i<90;i++){seed=(seed*16807)%2147483647;time+=2+(seed%500)/100;times.push(time);}
const clock=(seconds:number)=>{const ms=Math.round(seconds*1000);return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');};
const srt=(onsets:number[])=>onsets.map((t,i)=>`${i+1}\n${clock(t)} --> ${clock(t+1)}\nDialogue example`).join('\n\n')+'\n';
const reference={timeline:times,source:'embedded' as const,method:'mkv-index' as const,bytesRead:300000};

it('corrects a reliable source offset without changing dialogue',()=>{
 const result=alignAISource(srt(times.map(t=>t-2.5)),reference);
 expect(result).toMatchObject({status:'corrected',offset:2.5,rate:1});
 parseTimeline(result.body).forEach((t,i)=>expect(t).toBeCloseTo(times[i]!,3));
 expect(result.body.match(/Dialogue example/g)).toHaveLength(times.length);
});
it('leaves a matching source confirmed without shifting twice',()=>{
 const first=alignAISource(srt(times.map(t=>t-2.5)),reference);
 expect(alignAISource(first.body,reference)).toMatchObject({body:first.body,status:'confirmed',offset:0,rate:1});
});
it('retains source timing when embedded timing is unavailable',()=>{
 const body=srt(times);expect(alignAISource(body,null)).toMatchObject({body,status:'unconfirmed'});
});
it('does not apply one correction to a source with conflicting scene offsets',()=>{
 const body=srt(times.map((t,i)=>t+(i<45?3:-7)));
 expect(alignAISource(body,reference).body).toBe(body);
 expect(alignAISource(body,reference).status).not.toMatch(/confirmed|corrected/);
});
it('drops source lines a correction moves entirely before the video starts',()=>{
 const body=`0\n${clock(1)} --> ${clock(2)}\nIntro line\n\n`+srt(times.map(t=>t+5));
 const result=alignAISource(body,reference);
 expect(result).toMatchObject({status:'corrected',offset:-5});
 expect(result.body).not.toContain('Intro line');expect(result.body).not.toContain('00:00:00,000 --> 00:00:00,000');
 expect(result.body.match(/Dialogue example/g)).toHaveLength(times.length);
});

// An episode: a 60-line recap, 106 s of silent credits, then the episode. A source from another cut has the
// credits first and the recap after them (as on Dexter S03E01), so only its recap is 106 s late.
const episode:number[]=[];{let t=11,s=271828;for(let i=0;i<700;i++){s=(s*16807)%2147483647;t+=1.5+(s%450)/100+(i===60?106:0);episode.push(t);}}
const episodeReference={timeline:episode,source:'embedded' as const,method:'mkv-index' as const,bytesRead:900000};
const lateRecap=episode.map((t,i)=>i<60?t+106:t);

it('finds a block that sits minutes away while the rest of the file lines up',async()=>{
 const {misplacedSections}=await import('../src/ai/source-timing.js');
 expect(misplacedSections(episode,episode)).toEqual([]);
 const misplaced=misplacedSections(lateRecap,episode);
 expect(misplaced.length).toBeGreaterThan(0);
 expect(misplaced[0]!.start).toBeLessThan(400);
});

it('never confirms a source whose recap is misplaced',()=>{
 const result=alignAISource(srt(lateRecap),episodeReference);
 expect(result.status).toBe('partial');
 expect(result.misplaced?.length).toBeGreaterThan(0);
 expect(alignAISource(srt(episode),episodeReference).status).toBe('confirmed');
});

it('does not flag a file with too few blocks to judge',async()=>{
 const {misplacedSections}=await import('../src/ai/source-timing.js');
 expect(misplacedSections(times.map((t,i)=>i<20?t+100:t),times)).toEqual([]);
});
