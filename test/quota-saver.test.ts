import {mockNetwork} from './mock-network.js';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {prefetchVerification,runPipeline} from '../src/pipeline.js';
import {fileAtFault} from '../src/download-budget.js';
import {ExternalTimingService} from '../src/external-timing.js';
import {SelectionRecheck,type SelectionInput} from '../src/selection-recheck.js';
import {VideoTimingService} from '../src/video-sync/service.js';
import {DEFAULT_FETCH_OPTIONS,inspectContent} from '../src/verify/fetch.js';
import {loadConfig} from '../src/config.js';
import {MediaWorkflow} from '../src/media-workflow.js';
import {AISubtitleHTTP} from '../src/ai-http.js';
import {AITranslationService} from '../src/ai/service.js';
import {ProviderHub} from '../src/providers.js';
import type {RawSubtitle} from '../src/types.js';

const times:number[]=[];let time=10,seed=314159;
for(let i=0;i<90;i++){seed=(seed*16807)%2147483647;time+=2+(seed%500)/100;times.push(time);}
const clock=(s:number)=>{const ms=Math.round(s*1000);return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');};
const srt=(onsets=times,text='مرحبا بكم في القصة')=>onsets.map((t,i)=>`${i+1}\n${clock(t)} --> ${clock(t+1)}\n${text} ${i}`).join('\n\n')+'\n';
// another film: same length, unrelated line starts
const other=(()=>{const out:number[]=[];let t=12,s=2718281;for(let i=0;i<90;i++){s=(s*16807)%2147483647;t+=2+(s%500)/100;out.push(t);}return out;})();
const reference={timeline:times,source:'embedded' as const,method:'mkv-index' as const,bytesRead:300000};
const config=(extra={})=>({...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example',AUTO_SHIFT:'true',LANG_PREF:'ar',FIX_OVERLAPS:'false',REMOVE_HI:'false'}),resultLocale:'en' as const,resultFormat:'{sync}',playbackDeadlineAt:Date.now()+9000,...extra});
const text=(id:string,onsets=times)=>srt(onsets,(id.startsWith('en')?'Welcome to the story ':'مرحبا بكم في القصة ')+id);
const film={filename:'Movie.2020.1080p.WEB-DL-GROUP.mkv'};
let scope=0; // a file refused in one test is remembered by its link: each test has its own links
const limited=(id:string,upstream='opensubtitles-api',lang='ar'):RawSubtitle=>({id,lang,url:`https://cdn${scope}.example/${id}.srt`,upstream,downloadLimited:true});
const network=(answer:(id:string)=>Response)=>{const calls:string[]=[];mockNetwork(async(url:string)=>{const id=/([^/]+)\.srt/.exec(url)![1]!;calls.push(id);return answer(id);});return calls;};
const identity=(more={})=>({budgetScope:'quota-saver|'+(++scope),onSelection:(f:{sourceUrl?:string})=>f.sourceUrl?'https://subs.example/select/x.srt':undefined,...more});
afterEach(()=>{scope++;vi.unstubAllGlobals();vi.restoreAllMocks();});

describe('quota-limited downloads while the list is made',()=>{
 it.each([true,false])('without timing downloads one file per language and lists the rest (deferTiming %s)',async deferTiming=>{
  const calls=network(id=>new Response(text(id)));
  const rows=[limited('os1'),limited('os2'),limited('sd1','subdl'),limited('sd2','subdl')];
  const result=await runPipeline(rows,film,config(),identity({deferTiming}));
  expect(calls).toHaveLength(1);expect(result.subtitles).toHaveLength(4);
 });
 it('without timing takes one for each language',async()=>{
  const calls=network(id=>new Response(text(id)));
  await runPipeline([limited('ar1'),limited('ar2'),limited('en1','subdl','en'),limited('en2','subdl','en')],film,config({langPref:['ar','en']}),identity());
  expect(calls.map(c=>c.slice(0,2)).sort()).toEqual(['ar','en']);
 });
 it('still checks free files without timing',async()=>{
  const calls=network(id=>new Response(text(id)));
  await runPipeline([limited('os1'),limited('os2'),{id:'free1',lang:'ar',url:'https://cdn.example/free1.srt',upstream:'yify'},{id:'free2',lang:'ar',url:'https://cdn.example/free2.srt',upstream:'yify'}],film,config(),identity());
  expect(calls.filter(c=>c.startsWith('free'))).toHaveLength(2);expect(calls.filter(c=>c.startsWith('os'))).toHaveLength(1);
 });
 it('downloads a second file when the timing is known and the first does not fit, then stops',async()=>{
  const seen:string[]=[];const calls=network(id=>{seen.push(id);return new Response(text(id,seen.length===1?other:times));});
  const result=await runPipeline([limited('os1'),limited('os2'),limited('os3')],film,config(),identity({deferTiming:true,timingReference:reference}));
  expect(calls).toHaveLength(2);expect(result.subtitles[0]!.label).toContain('in sync');
 });
 it('downloads another when the first file itself is unusable',async()=>{
  let n=0;const calls=network(id=>++n===1?new Response('gone',{status:404}):new Response(text(id)));
  await runPipeline([limited('os1'),limited('os2'),limited('os3')],film,config(),identity());
  expect(calls).toHaveLength(2);
 });
 it('asks the other site, not the same one, after a site failed as a whole; also on the next open',async()=>{
  const calls=network(id=>id.startsWith('os')?new Response('busy',{status:503}):new Response(text(id)));
  const rows=[limited('os1'),limited('os2'),limited('os3'),limited('sd1','subdl'),limited('sd2','subdl')],who=identity();
  await runPipeline(rows,film,config(),who);
  expect(calls.filter(c=>c.startsWith('os')).length).toBeLessThanOrEqual(1);expect(calls.filter(c=>c.startsWith('sd'))).toHaveLength(1);
  const only=[limited('os1'),limited('os2'),limited('os3')],again=identity();
  await runPipeline(only,film,config(),again);const first=calls.length;
  await runPipeline(only,film,config(),again);expect(calls.length).toBe(first);
 });
 it('downloads nothing more when a file of this language is already held',async()=>{
  const calls=network(id=>new Response(text(id)));
  const isStored=async(url:string)=>url.endsWith('os3.srt'),readLocal=async(url:string)=>url.endsWith('os3.srt')?srt():undefined;
  const result=await runPipeline([limited('os1'),limited('os2'),limited('os3')],film,config(),identity({isStored,readLocal}));
  expect(calls).toHaveLength(0);expect(result.stats.inspected).toBe(1);
 });
 it('starts one limited file per language ahead of the timing, and the list reuses it',async()=>{
  const calls=network(id=>new Response(text(id)));
  const rows=[limited('os1'),limited('os2'),limited('sd1','subdl')],who=identity(),c=config();
  const prefetched=await prefetchVerification(rows,film,c,who);expect(prefetched.size).toBe(1);
  await runPipeline(rows,film,c,{...who,prefetched});expect(calls).toHaveLength(1);
 });
});

it('tells a bad file from a failing site',()=>{
 for(const f of [{status:404},{status:410},{status:200,failureCode:'wrong_language'},{status:200},{status:502,failureCode:'download_failed'},{code:'invalid_subtitle'}])expect(fileAtFault(f)).toBe(true);
 for(const f of [{status:504,failureCode:'subtitle_download_timeout'},{status:429,failureCode:'download_quota'},{status:406},{status:401},{status:503},{status:502},{status:null},{}])expect(fileAtFault(f)).toBe(false);
});

describe('backups of a picked file',()=>{
 const url=(id:string)=>`https://subs.example/file/${id}.srt`;
 const pick=async(fail:(id:string)=>object|null,more:Partial<SelectionInput>={})=>{
  const timing=new VideoTimingService(),tried:string[]=[];
  vi.spyOn(timing,'cached').mockImplementation(()=>null);
  vi.spyOn(timing,'prepare').mockImplementation(async()=>({extras:{},reference:null,status:'unavailable' as const}));
  const load=async(link:string)=>{const id=/([^/]+)\.srt/.exec(link)![1]!;tried.push(id);const v=fail(id);
   return v?{verification:{ok:false,status:null,...v},timeline:[],blocked:false}:inspectContent(Buffer.from(srt()),{...DEFAULT_FETCH_OPTIONS,languageHint:'ar'});};
  const store=new SelectionRecheck(timing,()=>config(),mkdtempSync(join(tmpdir(),'quota-pick-')),undefined,load);
  const path=store.ticket({owner:'a'.repeat(32),mediaId:'tt1',type:'movie',extras:{},original:'',sourceUrl:url('os1'),fallback:{offset:0,rate:1,flags:''},filename:'os1.srt',language:'ar',
   backupUrls:[url('os2'),url('sd1')],limitedSites:{[url('os1')]:'opensubtitles-api',[url('os2')]:'opensubtitles-api',[url('sd1')]:'subdl'},...more})!;
  const result=await store.download(/select\/([\w-]+)/.exec(path)![1]!);return {tried,result};
 };
 it('skips the same site after a timeout and takes the next site',async()=>{
  expect((await pick(id=>id==='os1'?{status:504,failureCode:'subtitle_download_timeout'}:null)).tried).toEqual(['os1','sd1']);
 });
 it('tries the same site again when only that file was bad',async()=>{
  expect((await pick(id=>id==='os1'?{status:404}:null)).tried).toEqual(['os1','os2']);
 });
 it('serves the checked file in hand instead of spending another download',async()=>{
  const {tried,result}=await pick(id=>id==='os1'?{status:404}:null,{alternatives:[{original:srt(times,'محفوظ'),filename:'held.srt',language:'ar'}]});
  expect(tried).toEqual(['os1']);expect(result!.body).toContain('محفوظ');
 });
});

describe('English timing file',()=>{
 const cues=times.map(t=>({start:t,end:t+1})),embedded={...reference,cues};
 const english=(id:string):RawSubtitle=>({...limited(id,'subdl','en'),releaseName:'Movie.2020.1080p.WEB-DL-GROUP'});
 const hashed={...film,videoHash:'0123456789abcdef'},exact={moviehash:true,origin:'first-party' as const};
 const free=(id:string):RawSubtitle=>({id,lang:'en',url:`https://cdn.example/${id}.srt`,upstream:'yify',releaseName:'Movie.2020.1080p.WEB-DL-GROUP'});
 const ask=async(video:typeof embedded|undefined,options:object,body:string|((id:string)=>string)=srt(times,'Welcome to the story'),rows=[english('en1'),english('en2'),english('en3')])=>{
  const tried:string[]=[],service=new ExternalTimingService(mkdtempSync(join(tmpdir(),'quota-en-')));
  await service.prepare('o',config(),hashed,'movie','tt1',video,async()=>rows,async row=>{tried.push(row.id);return inspectContent(Buffer.from(typeof body==='string'?body:body(row.id)));},options);
  return tried;
 };
 it('costs nothing while the video has its own timing',async()=>{expect(await ask(embedded,{})).toEqual([]);});
 it('uses a stored file for free',async()=>{expect(await ask(embedded,{isStored:async(u:string)=>u.includes('en2')})).toEqual(['en2']);});
 it('costs at most one download, usable or not',async()=>{
  expect(await ask(undefined,{},'broken',[{...english('en1'),...exact},{...english('en2'),...exact}])).toHaveLength(1);
  expect(await ask(embedded,{spend:true},srt(other.slice(0,60),'Welcome'))).toHaveLength(1);
 });
 it('takes a free file first and a limited one only when no free one works',async()=>{
  const rows=[english('en1'),free('free1')];
  expect(await ask(embedded,{spend:true},undefined,rows)).toEqual(['free1']);
  expect(await ask(embedded,{spend:true},id=>id==='free1'?'broken':srt(times,'Welcome to the story'),rows)).toEqual(['free1','en1']);
 });
 it('without video timing pays only for a file made for this exact video, never for a release name',async()=>{
  expect(await ask(undefined,{})).toEqual([]);
  expect(await ask(undefined,{},undefined,[free('free1'),{...english('en1'),...exact}])).toEqual(['en1']);
  expect(await ask(undefined,{},undefined,[{...english('en1'),...exact},{...free('free1'),...exact}])).toEqual(['free1']);
 });
 it('a release-name match does not allow a second limited download in the list',async()=>{
  const calls=network(id=>new Response(text(id)));
  await runPipeline([limited('os1'),limited('os2'),limited('sd1','subdl')],film,config(),identity({deferTiming:true,externalTimingReference:{timeline:times,cues,source:'release' as const}}));
  expect(calls).toHaveLength(1);
 });
});

describe('AI hint files',()=>{
 const source=srt(times,'I told you that she was happy with you'),hint=(onsets=times)=>srt(onsets,'אמרתי לך שהיא שמחה');
 const row=(id:string,lang:string,paid=false):RawSubtitle=>({id,lang,url:`https://cdn.example/${id}.srt`,...(paid?{upstream:'subdl',downloadLimited:true}:{upstream:'yify'})});
 const ask=async(rows:RawSubtitle[],bodies:Record<string,string>={},stored:string[]=[])=>{
  const dir=mkdtempSync(join(tmpdir(),'quota-hint-')),c={...config(),ai:{provider:'gemini' as const,apiKey:'k',model:'m',sourceLanguage:'en',targetLanguage:'ar',sharePublic:false}};
  const service=new AITranslationService({cacheDir:dir,fetch:vi.fn<typeof fetch>()}),hub=new ProviderHub(vi.fn<typeof fetch>()),ai=new AISubtitleHTTP(c,hub,{service,stateDir:join(dir,'state'),resolve:()=>c});
  const workflow=new MediaWorkflow(c,hub,ai,()=>c,{service,isStored:async url=>stored.some(id=>url.includes('/'+id+'.')),syncBudgetDir:join(dir,'sync'),requestsDir:join(dir,'requests')});
  vi.spyOn(workflow as any,'searchSources').mockResolvedValue([{subtitles:rows,ok:[],failed:[],resolvedPath:null},{subtitles:[],errors:[]}]);
  const tried:string[]=[];
  vi.spyOn(ai,'sourceContent').mockImplementation(async url=>{const id=/([^/]+)\.srt/.exec(url)![1]!;tried.push(id);const body=bodies[id]??hint();if(body==='fail')throw Error('gone');return body;});
  const out=await (workflow as any).oracleSource(c,{mediaId:'tt1',type:'movie',source}) as Array<{language:string}>|undefined;
  return {tried,languages:out?.map(o=>o.language)};
 };
 it('stops at two free files that line up and leaves limited ones alone',async()=>{
  expect(await ask([row('he1','he',true),row('he2','he',true),row('pl1','pl'),row('ru1','ru'),row('cs1','cs')])).toEqual({tried:['pl1','ru1'],languages:['pl','ru']});
 });
 it('takes one limited file when no free one lines up',async()=>{
  expect((await ask([row('he1','he',true),row('he2','he',true),row('pl1','pl')],{pl1:'fail'})).tried).toEqual(['pl1','he1']);
  expect((await ask([row('he1','he',true),row('pl1','pl')],{pl1:hint(times.map(t=>t+5000))})).tried).toEqual(['pl1','he1']);
 });
 it('gives up after two limited files, and counts stored ones as free',async()=>{
  expect((await ask([1,2,3,4].map(n=>row('x'+n,n<3?'he':'pl',true)),{x1:'fail',x2:'fail',x3:'fail',x4:'fail'})).tried).toEqual(['x1','x2']);
  expect((await ask([row('he1','he',true),row('he2','he',true)],{},['he2'])).tried).toEqual(['he2']);
 });
});
