/**
 * Ranking hints for a play the app described with nothing (no file name, no video fingerprint). Five weak signals:
 *   history  the release this install played last for the same show (earlier episode), and its usual source/quality;
 *   kept     subtitles other installs opened for this exact movie or episode and did not replace within minutes;
 *   crowd    the release most installs that did name their file played for this title;
 *   streams  the top rows of the stream list this install was just shown (people mostly press the first);
 *   downloads the provider's own download count, a tiebreak within one provider.
 * Order only: nothing here shifts a subtitle or marks it as synced, each part stays below a real release-name match
 * (WEIGHTS.source 18), and only digests of installs are kept, never names, addresses or what one person watched.
 */
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {PrivateRecords} from './private-records.js';
import {canonicalLanguage} from './languages.js';
import type {Candidate,ParsedRelease} from './types.js';

export type HintSource='history'|'taste'|'crowd'|'streams';
/** A release this play may be, with how much to trust it (0–1). */
export interface ReleaseHint {group?:string;source?:string;resolution?:string;streamingService?:string;weight:number;from:HintSource}
export interface PickStats {kept:number;switched:number;own:boolean}
export interface NoDetailsPriors {hints:ReleaseHint[];picks?:ReadonlyMap<string,PickStats>}

/** Release-hint bonus ceiling: below WEIGHTS.source (18), so any real release-name match still wins. */
export const PRIOR_CAP=15;
const FIELD_POINTS={group:10,source:5,resolution:3,streamingService:2} as const;
export const KEPT_MAX=10,SWITCH_PENALTY=6,DOWNLOADS_MAX=4;
/** Opening another subtitle for the same video this soon means the first one was wrong. */
export const SWITCH_MS=10*60_000;
/** Different subtitles opened closer together than this are an app preloading tracks, not a person choosing. */
export const BURST_MS=20_000;
const DAY=86_400_000;

const digest=(...parts:string[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
/** One install, as a short salted digest: enough to count distinct installs, not to name one. */
const installDigest=(owner:string)=>digest('no-details-install',owner).slice(0,16);
/** Same release text and language = same subtitle, whichever provider or link listed it. */
export function pickKey(release:string|undefined,lang:string):string|undefined{
 const text=(release??'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
 return text.length>=4?canonicalLanguage(lang)+'|'+text.slice(0,200):undefined;
}
/** The show for a series episode (tt1:2:3 -> tt1), the film itself otherwise. */
export const titleOf=(mediaId:string)=>mediaId.split(':')[0]!;

function fieldsOf(p:ParsedRelease):Omit<ReleaseHint,'weight'|'from'>{
 return {...(p.group?{group:p.group}:{}),...(p.source?{source:p.source}:{}),...(p.resolution?{resolution:p.resolution}:{}),...(p.streamingService?{streamingService:p.streamingService}:{})};
}
/** A hint from a parsed file name; null when the name says nothing useful. */
export function hintFrom(p:ParsedRelease,weight:number,from:HintSource,only?:Array<keyof typeof FIELD_POINTS>):ReleaseHint|null{
 const f:Record<string,string>=fieldsOf(p);
 if(only)for(const k of Object.keys(f))if(!only.includes(k as keyof typeof FIELD_POINTS))delete f[k];
 return Object.keys(f).length&&weight>0?{...f,weight:Math.min(1,weight),from}:null;
}
/** The most common value of a field and its share, over parsed names. */
function common(list:ParsedRelease[],field:keyof typeof FIELD_POINTS):{value:string;share:number}|undefined{
 const counts=new Map<string,number>();for(const p of list){const v=p[field];if(v)counts.set(v,(counts.get(v)??0)+1);}
 let best:[string,number]|undefined;for(const e of counts)if(!best||e[1]>best[1])best=e;
 return best?{value:best[0],share:best[1]/list.length}:undefined;
}
/** The install's usual source and quality over its recent plays of anything (needs three named plays). */
export function tasteHint(recent:ParsedRelease[]):ReleaseHint|null{
 if(recent.length<3)return null;
 const s=common(recent,'source'),r=common(recent,'resolution'),hint:ReleaseHint={weight:.4,from:'taste'};
 if(s&&s.share>=.6)hint.source=s.value;if(r&&r.share>=.6)hint.resolution=r.value;
 return hint.source||hint.resolution?hint:null;
}

/** Points a candidate earns from the hints, capped at PRIOR_CAP. */
export function hintPoints(p:ParsedRelease,hints:readonly ReleaseHint[]):number{
 let points=0;
 for(const h of hints)for(const field of Object.keys(FIELD_POINTS) as Array<keyof typeof FIELD_POINTS>)
  if(h[field]&&p[field]&&h[field]===p[field])points+=FIELD_POINTS[field]*h.weight;
 return Math.min(PRIOR_CAP,Math.round(points));
}
const REASON:Record<HintSource,string>={history:'likely your release (earlier episode)',taste:'your usual quality',crowd:'release most viewers play',streams:'matches your top stream'};
/** Add the no-details bonuses to scored candidates (dropped ones are left alone). */
export function applyPriors(candidates:Candidate[],priors:NoDetailsPriors|undefined):Candidate[]{
 if(!priors)return candidates;
 const most=new Map<string,number>();
 for(const c of candidates){const n=downloadsOf(c);if(n>0)most.set(String(c.raw.upstream??''),Math.max(most.get(String(c.raw.upstream??''))??0,n));}
 return candidates.map(c=>{
  if(c.dropped)return c;
  let bonus=0;const reasons:string[]=[];
  const points=hintPoints(c.parsed,priors.hints);
  if(points>0){bonus+=points;const top=priors.hints.filter(h=>hintPoints(c.parsed,[h])>0).sort((a,b)=>b.weight-a.weight)[0];if(top)reasons.push(REASON[top.from]);}
  const key=pickKey(c.releaseText,c.raw.lang),stats=key?priors.picks?.get(key):undefined;
  if(stats){
   const kept=keptPoints(stats);
   if(kept>0){bonus+=kept;reasons.push(stats.own&&stats.kept<2?'kept by you before':'kept by other viewers');}
   else if(stats.switched>=2&&stats.kept===0){bonus-=SWITCH_PENALTY;reasons.push('often replaced by viewers');}
  }
  const n=downloadsOf(c),max=most.get(String(c.raw.upstream??''))??0;
  if(n>0&&max>1)bonus+=Math.round(DOWNLOADS_MAX*Math.log1p(n)/Math.log1p(max));
  return bonus?{...c,score:c.score+bonus,reasons:[...c.reasons,...reasons]}:c;
 });
}
/** Kept by two installs, or by this one before: up to KEPT_MAX, full at four installs. */
export function keptPoints(s:PickStats):number{return s.kept>=2||(s.own&&s.kept>=1)?Math.round(KEPT_MAX*Math.min(s.kept,4)/4):0;}
function downloadsOf(c:Candidate):number{const n=Number(c.raw.downloads);return Number.isFinite(n)&&n>0?n:0;}

interface CrowdRow {o:string;group?:string;source?:string;resolution?:string;streamingService?:string;at:number}
/** `burst`: one of several subtitles opened within BURST_MS (an app preloading tracks), so neither a pick nor a switch. */
interface PickRow {o:string;k:string;at:number;switched?:true;burst?:true}
const CROWD_DAYS=60,PICK_DAYS=60,MAX_CROWD=300,MAX_PICKS=600;
/** A listed link is remembered a day; an open counts toward the install that listed it within OPEN_MS. */
const LINK_MS=DAY,OPEN_MS=10*60_000;
/** Crowd releases per title and kept/switched picks per movie or episode: encrypted, install digests only. */
export class NoDetailsStore {
 private crowd:PrivateRecords<CrowdRow[]>;
 private picks:PrivateRecords<PickRow[]>;
 /** Subtitle links listed to an install, so an open can be counted: path -> who listed it, for what, which subtitle. */
 private links=new Map<string,Array<{owner:string;mediaId:string;key:string;at:number}>>();
 constructor(dir=process.env.CONFIG_DIR?join(process.env.CONFIG_DIR,'..','no-details'):undefined,private now=()=>Date.now()){
  this.crowd=new PrivateRecords(dir?join(dir,'crowd'):undefined);this.picks=new PrivateRecords(dir?join(dir,'picks'):undefined);
 }
 /** A play that named its file: counts toward the title's crowd release (one row per install, the latest). */
 recordRelease(owner:string,mediaId:string,parsed:ParsedRelease){
  const f=fieldsOf(parsed);if(!Object.keys(f).length)return;
  const id=digest('crowd',titleOf(mediaId)),o=installDigest(owner),cut=this.now()-CROWD_DAYS*DAY;
  const rows=(this.crowd.get(id)??[]).filter(r=>r.o!==o&&r.at>=cut);
  rows.unshift({o,...f,at:this.now()});this.crowd.put(id,rows.slice(0,MAX_CROWD));
 }
 /** The title's most common release among other installs; each field needs two installs and the larger share. */
 crowdHint(owner:string,mediaId:string):ReleaseHint|null{
  const o=installDigest(owner),cut=this.now()-CROWD_DAYS*DAY;
  const rows=(this.crowd.get(digest('crowd',titleOf(mediaId)))??[]).filter(r=>r.o!==o&&r.at>=cut);
  if(rows.length<2)return null;
  const hint:ReleaseHint={weight:0,from:'crowd'};let share=1;
  for(const field of ['group','source','resolution','streamingService'] as const){
   const counts=new Map<string,number>();for(const r of rows){const v=r[field];if(v)counts.set(v,(counts.get(v)??0)+1);}
   let best:[string,number]|undefined;for(const e of counts)if(!best||e[1]>best[1])best=e;
   if(best&&best[1]>=2&&best[1]/rows.length>.5){hint[field]=best[0];share=Math.min(share,best[1]/rows.length);}
  }
  hint.weight=Math.min(.7,share*Math.min(1,rows.length/5));
  return hint.group||hint.source||hint.resolution||hint.streamingService?hint:null;
 }
 /** The subtitle rows just sent to an install; their links count as picks when opened. */
 listed(owner:string,mediaId:string,rows:Array<{url?:unknown;lang?:unknown;releaseName?:unknown}>){
  const now=this.now();
  for(const row of rows.slice(0,60)){
   if(typeof row.url!=='string'||typeof row.lang!=='string')continue;
   const key=pickKey(typeof row.releaseName==='string'?row.releaseName:undefined,row.lang);if(!key)continue;
   let path:string;try{path=new URL(row.url).pathname;}catch{continue;}
   // A link without a key in it (a shared source) can be listed to several installs: keep each, newest first.
   const listers=(this.links.get(path)??[]).filter(l=>l.owner!==owner&&now-l.at<LINK_MS).slice(0,7);
   this.links.delete(path);this.links.set(path,[{owner,mediaId,key,at:now},...listers]);
  }
  while(this.links.size>50_000)this.links.delete(this.links.keys().next().value!);
 }
 /** A player opened a listed link: one pick; opening another subtitle soon after marks the earlier one replaced. */
 opened(path:string){
  // Counted only when exactly one install was shown this link lately; a shared link opened among several is nobody's.
  const recent=(this.links.get(path)??[]).filter(l=>this.now()-l.at<OPEN_MS);if(recent.length!==1)return;
  const link=recent[0]!;
  const o=installDigest(link.owner),id=digest('picks',link.mediaId),now=this.now(),cut=now-PICK_DAYS*DAY;
  const rows=(this.picks.get(id)??[]).filter(r=>r.at>=cut);
  const last=rows.find(r=>r.o===o);
  if(last&&last.k===link.key&&now-last.at<SWITCH_MS)return; // the same file again (retry, seek, resume)
  const burst=!!last&&last.k!==link.key&&now-last.at<BURST_MS;
  if(burst)last!.burst=true;
  else if(last&&last.k!==link.key&&now-last.at<SWITCH_MS)last.switched=true;
  rows.unshift({o,k:link.key,at:now,...(burst?{burst:true as const}:{})});this.picks.put(id,rows.slice(0,MAX_PICKS));
 }
 /** Per subtitle: installs that kept it (opened, not replaced within SWITCH_MS) and that replaced it. */
 pickStats(owner:string,mediaId:string):Map<string,PickStats>{
  const o=installDigest(owner),now=this.now(),cut=now-PICK_DAYS*DAY,out=new Map<string,{kept:Set<string>;switched:Set<string>;own:boolean}>();
  for(const r of this.picks.get(digest('picks',mediaId))??[]){
   if(r.at<cut||r.burst)continue;
   const s=out.get(r.k)??{kept:new Set<string>(),switched:new Set<string>(),own:false};out.set(r.k,s);
   if(r.switched)s.switched.add(r.o);
   else if(now-r.at>=SWITCH_MS){s.kept.add(r.o);if(r.o===o)s.own=true;}
  }
  return new Map([...out].map(([k,s])=>[k,{kept:s.kept.size,switched:[...s.switched].filter(x=>!s.kept.has(x)).length,own:s.own}]));
 }
}
