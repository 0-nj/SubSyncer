import {mapPaced} from './breathe.js';
import {spendsQuota} from './download-budget.js';
import {join} from 'node:path';
import type {Config} from './config.js';
import type {RawSubtitle,RequestExtras,Verification} from './types.js';
import {canonicalLanguage} from './languages.js';
import {parseRelease} from './parse/release.js';
import {detectForced,isForced} from './parse/forced.js';
import {hasHashMatch} from './score/score.js';
import {inspectContent,withAlignment,type Fetched} from './verify/fetch.js';
import {rewriteSubtitle} from './shift/route.js';
import {timingReady,partialTiming} from './label/timing.js';
import {withVideoTimingPaced} from './verify/video-timing.js';
import {TimingCache,timingCacheDir,timingKey} from './video-sync/cache.js';
import type {VideoTimingReference} from './video-sync/service.js';
import type {CueInterval} from './verify/groups.js';
import {WorkLimiter} from './work-limit.js';
import {beforeDeadline} from './search-readiness.js';
import {anidbTarget} from './animetosho.js';
import {runningNumbers} from './anime-numbering.js';
import {remoteFetch} from './public-fetch.js';

/** Only timing intervals and provenance persist; never URLs, text or credentials. */
export interface ExternalTimingReference {timeline:number[];cues:CueInterval[];source:'embedded'|'hash'|'release'}
export class ExternalTimingService {
 private cache:TimingCache<ExternalTimingReference>;
 private pending=new Map<string,Promise<ExternalTimingReference|null>>();
 private work=new WorkLimiter(4,8);
 constructor(dir=timingCacheDir()?join(timingCacheDir()!,'external-english'):undefined){
  this.cache=new TimingCache(dir,(value):value is ExternalTimingReference=>{
   const v=value as ExternalTimingReference;return !!v&&['embedded','hash','release'].includes(v.source)&&Array.isArray(v.timeline)&&v.timeline.length>=50&&v.timeline.length<=5000&&v.timeline.every(Number.isFinite)&&Array.isArray(v.cues)&&v.cues.length===v.timeline.length&&v.cues.every(c=>Number.isFinite(c.start)&&Number.isFinite(c.end)&&c.end>c.start);
  });
 }
 private key(owner:string,extras:RequestExtras,type:string,id:string){return timingKey(['english-reference-v2-tracks',owner,type,id,extras.videoHash?.toLowerCase()??null,extras.videoHash?null:extras.filename??null,extras.videoSize??null]);}
 peek(owner:string,extras:RequestExtras,type:string,id:string,embedded?:VideoTimingReference):ExternalTimingReference|null {
  if(!extras.videoHash&&!extras.filename)return null;
  const ref=this.cache.get(this.key(owner,extras,type,id));
  return ref??null;
 }
 isPending(owner:string,extras:RequestExtras,type:string,id:string){return this.pending.has(this.key(owner,extras,type,id));}
 prepare(owner:string,config:Config,extras:RequestExtras,type:string,id:string,embedded:VideoTimingReference|undefined,sources:()=>Promise<RawSubtitle[]>,load:(row:RawSubtitle,timeoutMs?:number)=>Promise<Fetched>,
  /** `spend`: with the video's own timing in hand, one English file may still cost a provider quota (nothing fitted that timing). */
  options:{isStored?:(url:string)=>Promise<boolean>;spend?:boolean}={}):Promise<ExternalTimingReference|null>{
  if(!config.verify||!config.autoShift||(!extras.videoHash&&!extras.filename))return Promise.resolve(null);
  const key=this.key(owner,extras,type,id),cached=this.cache.get(key);
  if(cached&&(!embedded||cached.source==='embedded'))return Promise.resolve(cached);
  const pending=this.pending.get(key);if(pending)return pending;
  const deadline=Date.now()+12000;
  const task=this.work.run(async()=>{
   const validate=async(ref:ExternalTimingReference,trusted=true):Promise<ExternalTimingReference|null>=>{
    if(!embedded)return trusted?ref:null;
    if(![embedded,...embedded.alternatives??[]].some(track=>ref.timeline.at(-1)!-ref.timeline[0]!>=(track.timeline.at(-1)!-track.timeline[0]!)*.8))return null;
    const verification=await withVideoTimingPaced('english_timing',{ok:true,status:200},ref.timeline,ref.cues,embedded,{language:'en'});
    if(!timingReady(verification,true)||verification.agreement!<.85)return trusted&&verification.differentCut!==true?ref:null;
    const rate=verification.rate!,offset=verification.offset!;
    return {source:'embedded',timeline:ref.timeline.map(t=>t*rate+offset),cues:ref.cues.map(c=>({start:c.start*rate+offset,end:c.end*rate+offset}))};
   };
   if(cached){const upgraded=await validate(cached);if(upgraded){this.cache.set(key,upgraded);return upgraded;}this.cache.delete(key);}
   const target=await parseRelease(extras.filename??'');
   const seen=new Set<string>();
   const available=await beforeDeadline(sources(),deadline-3000,()=>[]);
   const candidates=await mapPaced('english_names',available.filter(s=>{
    if(canonicalLanguage(s.lang)!=='en'||s.machineTranslated||s.sharedAI||seen.has(s.url))return false;
    seen.add(s.url);return true;
   }),async raw=>({raw,parsed:await parseRelease(String(raw.releaseName??raw.fileName??raw.title??raw.label??raw.id))}));
   candidates.sort((a,b)=>Number(hasHashMatch(b.raw,extras))-Number(hasHashMatch(a.raw,extras))||Number(b.parsed.group===target.group)-Number(a.parsed.group===target.group)||Number(!!a.raw.downloadLimited)-Number(!!b.raw.downloadLimited));
   // A long anime (One Piece) is filed as one running season: "One Piece - 748" or S01E748 is S18E2's subtitle.
   const episode=/^tt\d+:(\d+):(\d+)$/.exec(id),imdb=id.split(':')[0]!;
   const running=episode&&anidbTarget('series',imdb,Number(episode[1]),Number(episode[2]))?.kind==='running'
    ?(await beforeDeadline(runningNumbers(remoteFetch,imdb,Number(episode[1]),Number(episode[2]),extras),deadline-3000,()=>[]))[0]:undefined;
   // The best five: a name that cannot match is skipped without a download, so looking further down costs no quota;
   // downloads stay one at a time until the first usable one, within the deadline.
   // Files that spend a provider quota (OpenSubtitles, SubDL, Wyzie) come after the free and stored ones, at most one per run.
   // With the video's own timing in hand they are left out unless the caller asks: that timing usually settles it. Without
   // it only a file made for this exact video (hash) times anything, so only that one is worth a download, and it goes
   // before the free files that merely share the release name.
   const costly=new Set<string>();
   await Promise.all(candidates.filter(c=>spendsQuota(c.raw)).map(async({raw})=>{if(!await options.isStored?.(raw.url).catch(()=>false))costly.add(raw.url);}));
   const free=candidates.filter(c=>!costly.has(c.raw.url)).slice(0,5),paid=candidates.filter(c=>costly.has(c.raw.url)&&(embedded?options.spend===true:hasHashMatch(c.raw,extras))).slice(0,5);
   const exact=(c:{raw:RawSubtitle})=>hasHashMatch(c.raw,extras);
   const order=embedded?[...free,...paid]:[...free.filter(exact),...paid,...free.filter(c=>!exact(c))];
   let limitedTried=false;
   for(const {raw,parsed} of order){
    if(Date.now()>=deadline)break;
    if(limitedTried&&costly.has(raw.url))continue;
    if(parsed.dub||isForced(detectForced(String(raw.releaseName??raw.fileName??raw.id))))continue;
    if(parsed.edition&&target.edition&&parsed.edition!==target.edition)continue;
    if(!hasHashMatch(raw,extras)&&parsed.edition!==target.edition&&(parsed.edition||target.edition))continue;
    const sameEpisode=!episode||((parsed.season===undefined||parsed.season===Number(episode[1]))&&(parsed.episode===undefined||parsed.episode===Number(episode[2])))
     ||(running!==undefined&&parsed.episode===running&&(parsed.season===undefined||parsed.season===1));
    if(!sameEpisode)continue;
    if(target.year&&parsed.year&&target.year!==parsed.year)continue;
    const releaseMatch=!!target.group&&!!target.source&&target.group===parsed.group&&target.source===parsed.source&&(!target.resolution||target.resolution===parsed.resolution)&&(!target.streamingService||target.streamingService===parsed.streamingService);
    if(!embedded&&!hasHashMatch(raw,extras)&&!releaseMatch)continue;
    if(spendsQuota(raw))limitedTried=true;
    try{
     const fetched=await beforeDeadline(load(raw,Math.max(1,Math.min(3000,deadline-Date.now()))),deadline,()=>null);if(!fetched||!fetched.verification.ok||!fetched.content||isForced(detectForced(String(raw.releaseName??raw.fileName??raw.id),fetched.verification)))continue;
     const clean=rewriteSubtitle(fetched.content,{url:'https://reference.invalid/subtitle.srt',offset:0,rate:1,flags:'h'});
     const inspected=inspectContent(Buffer.from(clean));
     if(!inspected.verification.ok||inspected.timeline.length<50||inspected.timeline.length>5000||!inspected.cues||inspected.cues.length!==inspected.timeline.length)continue;
     const ref=await validate({timeline:inspected.timeline,cues:inspected.cues,source:hasHashMatch(raw,extras)?'hash':'release'},hasHashMatch(raw,extras)||releaseMatch);
     if(ref){this.cache.set(key,ref);return ref;}
    }catch{/* A failed candidate must not block the existing subtitle results. */}
   }
   return null;
  },{deadline}).catch(()=>null).finally(()=>this.pending.delete(key));
  this.pending.set(key,task);return task;
 }
}

/** Direct video evidence wins; a secondary reference cannot override a cut conflict. */
export function withExternalTiming(primary:Verification,timeline:number[],cues:CueInterval[]|undefined,embedded:VideoTimingReference|undefined,external:ExternalTimingReference|null|undefined):Verification {
 if(!external||external.source==='release'||timingReady(primary,true)||(primary.differentCut===true&&(primary.timingAnchored||embedded)))return primary;
 const alternative={...withAlignment({ok:primary.ok,status:primary.status},timeline,external.timeline,{matchTolerance:.5},external.source==='embedded',cues,external.cues),timingAnchored:true,timingSource:external.source};
 if(!timingReady(alternative,true))return partialTiming(alternative)&&(alternative.agreement??0)>(primary.agreement??0)?{...primary,...alternative}:primary;
 if(external.source!=='hash'&&primary.timingAnchored&&primary.agreement!==undefined&&primary.agreement>=.7&&primary.agreement-(primary.runnerUp??0)>=.2&&Number.isFinite(primary.offset)&&Number.isFinite(primary.rate)){
  const samples=[timeline[0]!,timeline.at(-1)!];
  if(samples.some(t=>Math.abs(t*(alternative.rate!-primary.rate!)+alternative.offset!-primary.offset!)>.75))return primary;
 }
 return {...primary,...alternative};
}
