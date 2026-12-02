import {createHash,randomBytes} from 'node:crypto';
import {mkdirSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {AIArtifact} from './ai/types.js';
import type {LibraryMedia,MediaType} from './library-metadata.js';
import {REQUEST_SPEC_OPTIONS,requestReleaseMatch,sameRequestedEpisode,type RequestSpecs} from './request-matching.js';

export interface SubtitleRequest {
 id:string;mediaId:string;type:MediaType;title:string;poster?:string;release?:string;
 season?:number;episode?:number;specs?:RequestSpecs;match?:'exact'|'closest';status:'open'|'fulfilled'|'cancelled';createdAt:string;
 /** Subtitle language asked for: the requester's install language (records saved before languages were stored are Arabic). */language:string;downloadUrl?:string;isMine:boolean;votes?:number;hasVoted?:boolean;isFollowing?:boolean;
}
type StoredRequest=Omit<SubtitleRequest,'downloadUrl'|'isMine'|'language'> & {language?:string;ownerHash:string;subtitleId?:string;voters?:string[];followers?:string[];seenBy?:string[]};
export interface RequestTarget {mediaId:string;type:MediaType;release?:string;season?:number;episode?:number;specs?:RequestSpecs}
export class SubtitleRequestError extends Error {
 constructor(readonly status:number,message:string,readonly code='invalid_request'){super(message);}
}
/** Release names compare without case or separators: "Movie.2024.WEB" and "movie 2024 web" are one request. */
const normalizedRelease=(value:string)=>value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
/** Open requests one installation may hold, and how long an unanswered request stays on the board. */
export const OPEN_REQUESTS_PER_OWNER=20,OPEN_REQUEST_TTL_MS=60*86400000;
const expired=(r:{status:string;createdAt:string},now=Date.now())=>r.status==='open'&&now-Date.parse(r.createdAt)>OPEN_REQUEST_TTL_MS;
/** A stored request's language; older records predate the field and were all Arabic. */
const languageOf=(r:{language?:string})=>r.language||'ar';
const ownerHash=(owner:string)=>createHash('sha256').update('subtitle-requests-owner-v1:'+owner).digest('hex');
const safePoster=(value:unknown):string|undefined=>{
 if(typeof value!=='string')return undefined;
 try{const url=new URL(value);if(url.protocol!=='https:'||url.username||url.password)return undefined;url.search='';url.hash='';return url.href;}catch{return undefined;}
};
export function requestTarget(body:unknown):RequestTarget {
 const raw=body as any;
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||(raw.type!=='movie'&&raw.type!=='series')||typeof raw.mediaId!=='string'||raw.mediaId.length>80)throw new SubtitleRequestError(400,'Choose a movie or episode');
 const match=/^(tt\d+)(?::([1-9]\d*):([1-9]\d*))?$/.exec(raw.mediaId);
 if(!match||(raw.type==='series'?!match[2]:!!match[2]))throw new SubtitleRequestError(400,raw.type==='series'?'Choose a specific series episode':'Choose a movie');
 const season=match[2]?Number(match[2]):undefined,episode=match[3]?Number(match[3]):undefined;
 if((season!==undefined&&!Number.isSafeInteger(season))||(episode!==undefined&&!Number.isSafeInteger(episode)))throw new SubtitleRequestError(400,'Choose a valid episode');
 if(raw.release!==undefined&&(typeof raw.release!=='string'||raw.release.length>240||/[\u0000-\u001f\u007f]/.test(raw.release)))throw new SubtitleRequestError(400,'Use a release name of at most 240 characters');
 const specs:RequestSpecs={};
 if(raw.specs!==undefined){
  if(!raw.specs||typeof raw.specs!=='object'||Array.isArray(raw.specs)||Object.keys(raw.specs).some(key=>!['resolution','source','codec','group'].includes(key)))throw new SubtitleRequestError(400,'Choose valid release tags');
  for(const key of ['resolution','source','codec'] as const){const value=raw.specs[key];if(value!==undefined){if(!(REQUEST_SPEC_OPTIONS[key] as readonly unknown[]).includes(value))throw new SubtitleRequestError(400,'Choose valid release tags');specs[key]=value;}}
  if(raw.specs.group!==undefined){if(typeof raw.specs.group!=='string'||raw.specs.group.length>64||!/^[a-z0-9][a-z0-9._-]*$/i.test(raw.specs.group))throw new SubtitleRequestError(400,'Use a valid release group');specs.group=raw.specs.group;}
 }
 const release=raw.release?.trim();return {mediaId:raw.mediaId,type:raw.type,...(release?{release}:{}),...(season!==undefined?{season,episode}:{}),...(Object.keys(specs).length?{specs}:{})};
}

/** Public fields are projected explicitly; installation identities only persist as hashes. */
export class SubtitleRequests {
 constructor(private readonly dir:string,private readonly maxRecords=1000){if(!Number.isInteger(maxRecords)||maxRecords<1)throw Error('Invalid request store capacity');}
 private read():StoredRequest[]{
  try{
   const saved=JSON.parse(readFileSync(join(this.dir,'requests.json'),'utf8'));
   if(saved.version!==1||!Array.isArray(saved.items)||saved.items.length>this.maxRecords||saved.items.some((r:any)=>!r||!/^[a-f0-9]{32}$/.test(r.id)||(r.language!==undefined&&(typeof r.language!=='string'||!/^[a-z]{2,3}(?:-[a-z]{2})?$/.test(r.language)))||!/^[a-f0-9]{64}$/.test(r.ownerHash)||!['open','fulfilled','cancelled'].includes(r.status)||typeof r.title!=='string'||typeof r.createdAt!=='string'||(r.status==='fulfilled'&&!/^[\w-]{32}$/.test(r.subtitleId))))throw Error('Invalid request store');
   for(const r of saved.items)requestTarget(r);
   return saved.items;
  }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw new SubtitleRequestError(503,'Subtitle requests are unavailable; try again later','requests_unavailable');}
 }
 private write(items:StoredRequest[]){
  const file=join(this.dir,'requests.json'),temp=file+'.'+randomBytes(8).toString('hex')+'.tmp';
  try{mkdirSync(this.dir,{recursive:true,mode:0o700});writeFileSync(temp,JSON.stringify({version:1,items}),{flag:'wx',mode:0o600});renameSync(temp,file);}
  catch{throw new SubtitleRequestError(503,'Subtitle requests are unavailable; try again later','requests_unavailable');}
  finally{try{unlinkSync(temp);}catch{/* The temporary file may already have been renamed. */}}
 }
 private public(record:StoredRequest,owner=''):SubtitleRequest {
  return {id:record.id,mediaId:record.mediaId,type:record.type,title:record.title,language:languageOf(record),status:record.status,createdAt:record.createdAt,isMine:!!owner&&record.ownerHash===ownerHash(owner),votes:record.voters?.length??0,hasVoted:!!owner&&!!record.voters?.includes(ownerHash(owner)),isFollowing:!!owner&&(record.ownerHash===ownerHash(owner)||!!record.followers?.includes(ownerHash(owner))),
   ...(record.poster?{poster:record.poster}:{}),...(record.release?{release:record.release}:{}),...(record.specs?{specs:record.specs}:{}),...(record.match?{match:record.match}:{}),...(record.season!==undefined?{season:record.season,episode:record.episode}:{}),
   ...(record.status==='fulfilled'&&record.subtitleId?{downloadUrl:'/ai/download/'+record.subtitleId+'.srt'}:{})};
 }
 /** `language`: only requests for that subtitle language (the viewer's install language); unset = every language. */
 list(view:'public'|'mine',owner='',options:{type?:MediaType;sort?:'top-voted'|'latest';language?:string}={}):SubtitleRequest[]{
  if(view==='mine'&&!owner)throw new SubtitleRequestError(428,'Open Setup and save your installation first','installation_required');
  return this.read().filter(r=>view==='mine'?(r.ownerHash===ownerHash(owner)||r.followers?.includes(ownerHash(owner))):r.status==='open'&&!expired(r)).filter(r=>!options.type||r.type===options.type).filter(r=>!options.language||languageOf(r)===options.language).sort((a,b)=>(options.sort==='latest'?0:(b.voters?.length??0)-(a.voters?.length??0))||b.createdAt.localeCompare(a.createdAt)||b.id.localeCompare(a.id)).map(r=>this.public(r,owner));
 }
 adminList():SubtitleRequest[]{return this.read().sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.id.localeCompare(a.id)).map(record=>this.public(record));}
 adminDelete(id:string):boolean{
  if(!/^[a-f0-9]{32}$/.test(id))throw new SubtitleRequestError(400,'Choose a subtitle request');
  const items=this.read(),index=items.findIndex(record=>record.id===id);if(index<0)return false;
  items.splice(index,1);this.write(items);return true;
 }
 get(id:string,owner=''):SubtitleRequest {
  if(!/^[a-f0-9]{32}$/.test(id))throw new SubtitleRequestError(400,'Choose a subtitle request');
  const record=this.read().find(r=>r.id===id);if(!record)throw new SubtitleRequestError(404,'Subtitle request not found','request_not_found');return this.public(record,owner);
 }
 create(owner:string,target:RequestTarget,media:LibraryMedia,language='ar'):{request:SubtitleRequest;created:boolean}{
  if(!/^[\w-]{32}$/.test(owner))throw new SubtitleRequestError(428,'Open Setup and save your installation first','installation_required');
  target=requestTarget(target);
  if(!media.title?.trim()||media.type!==target.type)throw new SubtitleRequestError(503,'Movie or series details are unavailable; try again later','metadata_unavailable');
  // Unanswered requests leave the board after the TTL.
  const items=this.read().filter(r=>!expired(r)),hash=ownerHash(owner);
  const specKey=(r:RequestTarget)=>['resolution','source','codec','group'].map(key=>normalizedRelease(r.specs?.[key as keyof RequestSpecs]||'')).join('|');
  const duplicate=items.find(r=>r.status!=='cancelled'&&languageOf(r)===language&&r.mediaId===target.mediaId&&r.type===target.type&&normalizedRelease(r.release??'')===normalizedRelease(target.release??'')&&specKey(r)===specKey(target));
  if(duplicate){duplicate.followers=[...new Set([...(duplicate.followers??[]),hash])];this.write(items);return {request:this.public(duplicate,owner),created:false};}
  if(items.filter(r=>r.ownerHash===hash&&r.status==='open').length>=OPEN_REQUESTS_PER_OWNER)throw new SubtitleRequestError(429,'You have too many open requests; cancel one or wait for answers','requests_owner_limit');
  while(items.length>=this.maxRecords){const index=items.findIndex(r=>r.status!=='open');if(index===-1)throw new SubtitleRequestError(409,'The request board is full; try again after requests are completed','requests_capacity');items.splice(index,1);}
  const record:StoredRequest={id:randomBytes(16).toString('hex'),ownerHash:hash,followers:[hash],voters:[hash],...target,language,title:media.title.trim().slice(0,300),...(safePoster(media.poster)?{poster:safePoster(media.poster)}:{}),status:'open',createdAt:new Date().toISOString()};
  items.push(record);this.write(items);return {request:this.public(record,owner),created:true};
 }
 vote(owner:string,id:string,value?:boolean):SubtitleRequest{if(!/^[\w-]{32}$/.test(owner))throw new SubtitleRequestError(428,'Save your installation first');this.get(id,owner);const items=this.read(),record=items.find(r=>r.id===id)!;if(record.status!=='open')throw new SubtitleRequestError(409,'This request is no longer open');const hash=ownerHash(owner);record.voters=record.voters??[];const selected=value??!record.voters.includes(hash);record.voters=selected?[...new Set([...record.voters,hash])]:record.voters.filter(v=>v!==hash);record.followers=[...new Set([...(record.followers??[]),hash])];this.write(items);return this.public(record,owner);}
 inbox(owner:string){const records=this.read();return this.list('mine',owner).filter(r=>r.status==='fulfilled').map(r=>({...r,read:!!records.find(record=>record.id===r.id)?.seenBy?.includes(ownerHash(owner))}));}
 acknowledge(owner:string,id:string){const row=this.get(id,owner);if(!row.isFollowing||row.status!=='fulfilled')throw new SubtitleRequestError(403,'Notification not available');const items=this.read(),record=items.find(r=>r.id===id)!;record.seenBy=[...new Set([...(record.seenBy??[]),ownerHash(owner)])];this.write(items);}
 cancel(owner:string,id:string):SubtitleRequest {
  this.get(id,owner);const items=this.read(),record=items.find(r=>r.id===id)!;
  if(record.ownerHash!==ownerHash(owner))throw new SubtitleRequestError(403,'Only the requester can cancel this request','request_forbidden');
  if(record.status==='fulfilled')throw new SubtitleRequestError(409,'This request has already been fulfilled','request_closed');
  record.status='cancelled';this.write(items);return this.public(record,owner);
 }
 fulfill(owner:string,id:string,artifact:AIArtifact|null,allowClosest=false):SubtitleRequest {
  if(!/^[\w-]{32}$/.test(owner))throw new SubtitleRequestError(428,'Open Setup and save your installation first','installation_required');
  // Only the requester may accept a closest match; helpers must match the release exactly.
  const own=this.read().find(r=>r.id===id)?.ownerHash===ownerHash(owner);
  return this.complete(id,artifact,allowClosest&&own,owner);
 }
 /** Server-side reconciliation uses only verified public artifacts, never an installation identity. */
 fulfillAvailable(id:string,artifact:AIArtifact){return this.complete(id,artifact,true);}
 private complete(id:string,artifact:AIArtifact|null,allowClosest:boolean,owner=''):SubtitleRequest {
  this.get(id,owner);const items=this.read(),record=items.find(r=>r.id===id)!;
  if(record.status==='cancelled')throw new SubtitleRequestError(409,'This request has been cancelled','request_closed');
  // A public file hidden by reports cannot be attached to a request (that would list its download link again).
  if(!artifact?.public||artifact.reportHidden===true||!/^[\w-]{32}$/.test(artifact.id))throw new SubtitleRequestError(400,'Choose an existing public subtitle translation','subtitle_unavailable');
  if((artifact.targetLanguage||'ar')!==languageOf(record))throw new SubtitleRequestError(409,'The subtitle must be in the requested language','subtitle_mismatch');
  const filename=artifact.metadata.release||artifact.metadata.title||'',matching=requestReleaseMatch(record,filename);
  if(artifact.metadata.mediaId!==record.mediaId||artifact.metadata.mediaType!==record.type||!sameRequestedEpisode(record,filename)||
    (record.season!==undefined&&((artifact.metadata.season!==undefined&&artifact.metadata.season!==record.season)||(artifact.metadata.episode!==undefined&&artifact.metadata.episode!==record.episode)))||
    (!allowClosest&&record.release&&matching.match!=='exact'))throw new SubtitleRequestError(409,'The subtitle must match the requested movie, episode and release','subtitle_mismatch');
  if(record.status==='fulfilled'){if(record.subtitleId!==artifact.id)throw new SubtitleRequestError(409,'This request has already been fulfilled','request_closed');return this.public(record,owner);}
  record.status='fulfilled';record.subtitleId=artifact.id;record.match=matching.match;this.write(items);return this.public(record,owner);
 }
}
