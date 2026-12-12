import {afterEach,expect,it,vi} from 'vitest';
import {SelectionRecheck,type SelectionInput} from '../src/selection-recheck.js';
import {VideoTimingService} from '../src/video-sync/service.js';
import {loadConfig} from '../src/config.js';
import {withVideoTiming,fineOffset} from '../src/verify/video-timing.js';
import {subtitleTextHash,inspectContent} from '../src/verify/fetch.js';
import {withoutRepeatedFiles} from '../src/pipeline.js';
import type {Candidate} from '../src/types.js';

let time=10,seed=271828;const timeline=Array.from({length:120},()=>{seed=seed*16807%2147483647;time+=2+seed%500/100;return time;});
const stamp=(t:number)=>{const ms=Math.round(t*1000);return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');};
const srt=(offset=0,word='حوار')=>timeline.map((t,i)=>`${i+1}\n${stamp(t+offset)} --> ${stamp(t+offset+1)}\n${word} عربي ${i}`).join('\n\n');
const incompatible=()=>timeline.map((t,i)=>`${i+1}\n${stamp(t+(i<60?3:-7))} --> ${stamp(t+(i<60?3:-7)+1)}\nحوار مختلف ${i}`).join('\n\n');
const config={...loadConfig({PUBLIC_MODE:'true'}),torboxApiKey:'private-key'};
const owner='b'.repeat(32),extras={filename:'Show.S15E01.1080p.DSNP.WEB-DL.mkv',videoSize:'2840000000'};
const input:SelectionInput={owner,mediaId:'tt1:15:1',type:'series',extras,original:'',sourceUrl:'https://provider.example/one.srt',fallback:{offset:0,rate:1,flags:'a'},filename:'Show.S15E01.srt',language:'ar'};
const reference={timeline,source:'embedded' as const,method:'mkv-index' as const,bytesRead:100};
const id=(path:string)=>path.split('/')[2]!.replace('.srt','');
afterEach(()=>vi.restoreAllMocks());
function fixture(files:Record<string,string>,ready=true){
 const timing=new VideoTimingService();
 vi.spyOn(timing,'cached').mockImplementation(()=>ready?{extras,reference,status:'ready'}:null);
 vi.spyOn(timing,'prepare').mockImplementation(async()=>({extras,reference:ready?reference:null,status:ready?'ready':'timeout'}));
 return new SelectionRecheck(timing,()=>config,undefined,undefined,async url=>({verification:{ok:true,status:200},timeline:[],blocked:false,content:files[url]!}));
}

it('remembers what a picked file is, per video, and bumps that video\'s list revision',async()=>{
 const store=fixture({'https://provider.example/one.srt':srt(2)});
 expect(store.pickRevision(owner,extras)).toBe(0);
 const result=await store.download(id(store.ticket(input)!));
 expect(result?.timingStatus).toBe('corrected');
 expect(store.pickedRows(owner,'tt1:15:1',extras)?.get(input.sourceUrl!)).toEqual({hash:subtitleTextHash(srt(2)),misfit:false});
 // The same words re-timed are the same translation; other words are not.
 expect(subtitleTextHash(srt(7))).toBe(subtitleTextHash(srt(2)));expect(subtitleTextHash(srt(2,'كلام'))).not.toBe(subtitleTextHash(srt(2)));
 expect(inspectContent(Buffer.from(srt(-1))).verification.textHash).toBe(subtitleTextHash(srt(2)));
 expect(store.pickRevision(owner,extras)).toBeGreaterThan(0);
 // Another video of the same episode, or another install, learns nothing from it.
 expect(store.pickedRows(owner,'tt1:15:1',{...extras,filename:'Show.S15E01.720p.AMZN.WEB-DL.mkv'})).toBeUndefined();
 expect(store.pickedRows('c'.repeat(32),'tt1:15:1',extras)).toBeUndefined();
});

it('marks a picked file that did not fit the video when another file was served in its place',async()=>{
 const store=fixture({'https://provider.example/one.srt':incompatible()});
 const result=await store.download(id(store.ticket({...input,alternatives:[{original:srt(2),filename:'Fits.srt',language:'ar'}]})!));
 expect(result).toMatchObject({fallbackUsed:true});
 expect(store.pickedRows(owner,'tt1:15:1',extras)?.get(input.sourceUrl!)?.misfit).toBe(true);
});

it('learns nothing when the video could not be checked',async()=>{
 const store=fixture({'https://provider.example/one.srt':srt(2)},false);
 expect((await store.download(id(store.ticket(input)!)))?.timingStatus).toBe('timeout');
 expect(store.pickedRows(owner,'tt1:15:1',extras)).toBeUndefined();expect(store.pickRevision(owner,extras)).toBe(0);
});

const row=(url:string,words?:string):Candidate=>({raw:{id:url,url,lang:'ar'},parsed:{} as never,releaseText:url,score:0,reasons:[],...(words?{verification:{ok:true,status:200,contentHash:'bytes-'+url,textHash:words}}:{})}) as Candidate;
it('lists one row per file: picked mirrors of a checked file merge, and picked files that did not fit drop out',()=>{
 const rows=[row('https://a/checked','h1'),row('https://b/mirror'),row('https://c/misfit'),row('https://d/new'),row('https://e/unpicked')];
 const picked=new Map([['https://b/mirror',{hash:'h1',misfit:false}],['https://c/misfit',{hash:'h3',misfit:true}],['https://d/new',{hash:'h4',misfit:false}]]);
 expect(withoutRepeatedFiles(rows,picked).map(r=>r.raw.url)).toEqual(['https://a/checked','https://d/new','https://e/unpicked']);
 expect(withoutRepeatedFiles(rows).map(r=>r.raw.url)).toHaveLength(5);
});
it('keeps the checked copy when a picked mirror of it ranks higher',()=>{
 const rows=[row('https://b/mirror'),row('https://a/checked','h1')];
 expect(withoutRepeatedFiles(rows,new Map([['https://b/mirror',{hash:'h1',misfit:false}]])).map(r=>r.raw.url)).toEqual(['https://a/checked']);
});

it('moves a subtitle 0.1–0.3 s off onto the video instead of calling it in sync (Grey\'s Anatomy S15E01 DSNP)',()=>{
 const cues=(o:number)=>timeline.map(t=>({start:t+o,end:t+o+1}));
 const late=withVideoTiming({ok:true,status:200},timeline.map(t=>t+.2),cues(.2),{...reference,cues:cues(0)},{language:'ar'});
 expect(late.withinSecond).toBe(true);expect(late.shiftVerified).toBe(true);expect(late.offset).toBeCloseTo(-.2,1);
 // Under 0.1 s stays as it is.
 const close=withVideoTiming({ok:true,status:200},timeline.map(t=>t+.05),cues(.05),{...reference,cues:cues(0)},{language:'ar'});
 expect(close.withinSecond).toBe(true);expect(close.shiftVerified).not.toBe(true);
});

it('finds a small offset to the hundredth, also against a few sampled windows of the video',()=>{
 const sub=timeline.map((t,i)=>t+.2+(i%5-2)*.01);
 expect(fineOffset(sub,timeline)?.offset).toBeCloseTo(-.2,1);
 const sampled=timeline.filter(t=>Math.floor(t/60)%4===0);
 expect(fineOffset(sub,sampled)?.offset).toBeCloseTo(-.2,1);
 // Under 0.1 s, or no clear gain: nothing to move.
 expect(fineOffset(timeline.map(t=>t+.06),timeline)).toBeNull();
 let at=5;const unrelated=Array.from({length:200},(_,i)=>at+=1.7+((i*7907)%71)/9);
 expect(fineOffset(unrelated,timeline)).toBeNull();
});
