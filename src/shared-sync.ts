import {createHash,randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {mkdtempSync,readFileSync,writeFileSync,renameSync,unlinkSync,readdirSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {storageIndex} from './storage-index.js';
import {subtitleBodyCache, type SubtitleBodyCache} from './subtitle-body-cache.js';
import type {DatabaseSync} from 'node:sqlite';
import {PrivateRecords} from './private-records.js';
import {parseAISubtitles} from './ai/subtitles.js';
import {looksMachineTranslated} from './verify/machine-translation.js';
import type {Config} from './config.js';
import type {RawSubtitle,RequestExtras} from './types.js';
import {parseRelease} from './parse/release.js';
import {releaseAffinity} from './score/score.js';
import {stripAds} from './shift/ads.js';
import {convertSubtitle} from './shift/formats.js';
import {isAssContent} from './shift/timestamps.js';
import {compactSubtitleFilename,syncQuality,syncSourceQuality,type SyncQuality,type SyncSourceQuality} from './subtitle-filename.js';

/** What the library holds and hands out: SRT (the library's downloads are .srt) with credits and ads removed, whatever
 *  the publishing install's own settings were. Prod 2026-12-18: 13 of 143 new files were whole Aegisub scripts served
 *  as .srt, and translator cards ("بيوري - CAPA :ترجمة") stayed in others. A file the converter cannot read stays as it is. */
export function libraryBody(body:string):string {
 let out=body;
 if(isAssContent(out))try{out=convertSubtitle(out).content;}catch{return body;}
 return stripAds(out).content;
}
export interface SharedSyncFile {
 id:string;mediaId:string;mediaType:'movie'|'series';videoHash:string;release:string;
 body:string;agreement:number;createdAt:number;quality?:SyncQuality;sourceQuality?:SyncSourceQuality;releaseDetails?:string;corrected?:boolean;offset?:number;rate?:number;
}
export type SharedSyncMetadata=Omit<SharedSyncFile,'body'> & {bytes:number;contentHash:string};
/** What a publisher sends: `owner` is the install that measured the sync, `account` its TorBox key when the video came from it.
 *  Neither is stored in the clear; rows keep salted digests only. */
export type SharedSyncInput=Omit<SharedSyncFile,'id'|'createdAt'> & {owner:string;account?:string};
/** `pending` is set when the row waits for a second install and is not served to anyone else yet. */
export type SharedSyncPublished=SharedSyncFile & {pending?:true};
/** A row from one install waits this long for a second, different install to agree. */
export const SHARED_SYNC_PENDING_MS=30*86400000;
/** Two syncs of the same video agree when their shifts are this close. */
export const SHARED_SYNC_AGREEMENT={offsetSeconds:.3,rate:.001};
/** Stored rows are re-checked once against the current publish rules when this goes up. */
const SCHEMA=2;
/** The OpenSubtitles video hash can be forged, so one install alone never decides what others get for it:
 *  a row is pending until a second install (other owner digest, other TorBox account when both are known) agrees.
 *  Rows stored before owners were recorded (no owner digest) count as already corroborated. */
/** Durable subtitle files and indexed metadata; only a bounded text LRU lives in RAM. */
const stripPath=(release:string)=>release.replace(/.*[\\/]/,'').slice(0,300);
/** Which field keeps a file out of the library, for the log (never its text or name). */
function invalidField(v:SharedSyncFile):string {
 if(!Number.isFinite(v.agreement)||v.agreement<.5||v.agreement>1)return 'agreement '+v.agreement;
 if(!/^tt\d+(?::\d+:\d+)?$/.test(v.mediaId)||(v.mediaType==='movie')===v.mediaId.includes(':'))return 'media id';
 if(!/^[a-f0-9]{16}$/.test(v.videoHash))return 'video hash';
 return Buffer.byteLength(v.body)>2_000_000?'size':'record';
}
export class SharedSyncLibrary {
 private db:DatabaseSync;private dir:string;private salt:string;private bodies:SubtitleBodyCache;private maxBytes:number;
 constructor(dir=process.env.CONFIG_DIR?join(process.env.CONFIG_DIR,'..','shared-sync'):undefined,options:{maxBytes?:number;cache?:SubtitleBodyCache}={}){
  this.dir=dir??mkdtempSync(join(tmpdir(),'subsyncer-library-'));this.maxBytes=options.maxBytes??25_000_000_000;
  if(!Number.isSafeInteger(this.maxBytes)||this.maxBytes<1)throw Error('Invalid shared subtitle capacity');
  this.bodies=options.cache??subtitleBodyCache;this.db=storageIndex(this.dir,'library');
  this.db.exec(`CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,mediaId TEXT NOT NULL,mediaType TEXT NOT NULL,videoHash TEXT NOT NULL,createdAt REAL NOT NULL,agreement REAL NOT NULL,bytes INTEGER NOT NULL,metadata TEXT NOT NULL,retiredUntil REAL);
   CREATE INDEX IF NOT EXISTS files_media ON files(mediaId,mediaType,videoHash,retiredUntil);
   CREATE INDEX IF NOT EXISTS files_latest ON files(mediaType,retiredUntil,createdAt DESC);
   CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL);
   INSERT OR IGNORE INTO state(id,revision) VALUES(1,0);`);
  const columns=(table:string)=>new Set(this.db.prepare(`PRAGMA table_info(${table})`).all().map(r=>String(r.name)));
  const files=columns('files'),state=columns('state');
  for(const [name,type] of <Array<[string,string]>>[['ownerDigest','TEXT'],['accountDigest','TEXT'],['pendingUntil','REAL'],['support','INTEGER'],['waiting','TEXT']])if(!files.has(name))this.db.exec(`ALTER TABLE files ADD COLUMN ${name} ${type}`);
  for(const [name,type] of <Array<[string,string]>>[['schema','INTEGER NOT NULL DEFAULT 0'],['salt','TEXT']])if(!state.has(name))this.db.exec(`ALTER TABLE state ADD COLUMN ${name} ${type}`);
  if(!this.db.prepare('SELECT salt FROM state WHERE id=1').get()!.salt)this.db.prepare('UPDATE state SET salt=? WHERE id=1').run(randomBytes(32).toString('hex'));
  this.salt=String(this.db.prepare('SELECT salt FROM state WHERE id=1').get()!.salt);
  // Import one encrypted legacy record at a time. Remove it only after its durable replacement exists.
  const legacy=new PrivateRecords<SharedSyncFile>(this.dir);
  for(const id of legacy.ids()){
   const value=legacy.get(id);if(!value)continue;
   if(value.corrected!==true){legacy.delete(id);continue;}
   if(id!==value.id||!this.valid(value))continue;
   // The same checks publish() applies; a record that fails them is dropped.
   if(!this.admissible(value.body)){legacy.delete(id);continue;}
   const existing=this.db.prepare('SELECT id,agreement,createdAt FROM files WHERE mediaId=? AND mediaType=? AND videoHash=? AND retiredUntil IS NULL AND pendingUntil IS NULL').get(value.mediaId,value.mediaType,value.videoHash);
   if(!existing||Number(existing.agreement)<value.agreement||(Number(existing.agreement)===value.agreement&&Number(existing.createdAt)<value.createdAt)){
    const releaseDetails=stripPath(value.releaseDetails??value.release);
    this.store({...value,release:compactSubtitleFilename(value.release),releaseDetails,quality:syncQuality(releaseDetails),sourceQuality:syncSourceQuality(releaseDetails)});
    if(existing&&existing.id!==id)this.remove(String(existing.id));
   }
   legacy.delete(id);
  }
  // Clean interrupted writes without materializing file contents.
  for(const name of readdirSync(this.dir))if(/^[a-f0-9]{64}\.srt$/.test(name)&&!this.db.prepare('SELECT 1 FROM files WHERE id=?').get(name.slice(0,-4)))unlinkSync(join(this.dir,name));
  if(Number(this.db.prepare('SELECT schema FROM state WHERE id=1').get()!.schema)<SCHEMA)this.backfill();
  this.prune();
 }
 /** Machine translations and files that are not subtitles never enter the library. */
 private admissible(body:string){if(looksMachineTranslated(body))return false;try{parseAISubtitles(body);return true;}catch{return false;}}
 /** One pass over rows admitted under older rules: retire what publish() would refuse today. Rows without an owner stay. */
 private backfill(){
  let removed=0;
  for(const row of this.db.prepare('SELECT id,metadata FROM files').all()){
   const id=String(row.id);let body:string;
   try{body=readFileSync(this.path(id),'utf8');}catch{continue;}
   if(!this.admissible(body)){this.remove(id);removed++;continue;}
   const metadata=this.metadata(row);
   if(metadata.releaseDetails!==undefined&&stripPath(metadata.releaseDetails)!==metadata.releaseDetails)this.db.prepare('UPDATE files SET metadata=? WHERE id=?').run(JSON.stringify({...metadata,releaseDetails:stripPath(metadata.releaseDetails)}),id);
  }
  this.db.prepare('UPDATE state SET schema=? WHERE id=1').run(SCHEMA);
  if(removed){this.bump();console.log(JSON.stringify({event:'shared_sync_backfill_removed',count:removed}));}
 }
 private digest(kind:string,value:string){return createHash('sha256').update(this.salt+'\0'+kind+'\0'+value).digest('hex');}
 private valid(v:SharedSyncFile){return !!v&&/^[a-f0-9]{64}$/.test(v.id)&&/^tt\d+(?::\d+:\d+)?$/.test(v.mediaId)&&(v.mediaType==='movie'?/^tt\d+$/.test(v.mediaId):v.mediaType==='series'&&/^tt\d+:\d+:\d+$/.test(v.mediaId))&&/^[a-f0-9]{16}$/.test(v.videoHash)&&typeof v.release==='string'&&v.release.length<=300&&typeof v.body==='string'&&Buffer.byteLength(v.body)<=2_000_000&&Number.isFinite(v.agreement)&&v.agreement>=.5&&v.agreement<=1&&Number.isFinite(v.createdAt)&&v.createdAt<=Date.now();}
 private path(id:string){return join(this.dir,id+'.srt');}
 private metadata(row:Record<string,unknown>):SharedSyncMetadata{return JSON.parse(String(row.metadata));}
 private store(file:SharedSyncFile,owner:{ownerDigest?:string;accountDigest?:string|null;pendingUntil?:number;support?:number}={}){
  const {body,...fields}=file,metadata:SharedSyncMetadata={...fields,bytes:Buffer.byteLength(body),contentHash:createHash('sha256').update(body).digest('hex')};
  if(metadata.bytes>this.maxBytes)throw Error('Shared subtitle exceeds disk capacity');
  const path=this.path(file.id),temp=path+'.tmp';writeFileSync(temp,body,{mode:0o600});renameSync(temp,path);
  this.db.prepare('INSERT OR REPLACE INTO files(id,mediaId,mediaType,videoHash,createdAt,agreement,bytes,metadata,retiredUntil,ownerDigest,accountDigest,pendingUntil,support) VALUES(?,?,?,?,?,?,?,?,NULL,?,?,?,?)').run(file.id,file.mediaId,file.mediaType,file.videoHash,file.createdAt,file.agreement,metadata.bytes,JSON.stringify(metadata),owner.ownerDigest??null,owner.accountDigest??null,owner.pendingUntil??null,owner.support??null);
 }
 private remove(id:string){this.db.prepare('DELETE FROM files WHERE id=?').run(id);this.bodies.delete(this.path(id));try{unlinkSync(this.path(id));}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}}
 private prune(){
  for(const row of this.db.prepare('SELECT id FROM files WHERE retiredUntil<=? OR pendingUntil<=?').all(Date.now(),Date.now()))this.remove(String(row.id));
  let bytes=Number(this.db.prepare('SELECT COALESCE(SUM(bytes),0) AS bytes FROM files').get()!.bytes);
  while(bytes>this.maxBytes){const row=this.db.prepare('SELECT id,bytes FROM files ORDER BY createdAt,id LIMIT 1').get();if(!row)break;this.remove(String(row.id));bytes-=Number(row.bytes);this.bump();}
 }
 private bump(){this.db.exec('UPDATE state SET revision=revision+1 WHERE id=1');}
 all():SharedSyncMetadata[]{return this.db.prepare('SELECT metadata FROM files WHERE retiredUntil IS NULL AND pendingUntil IS NULL').all().map(r=>this.metadata(r));}
 delete(id:string){if(!/^[a-f0-9]{64}$/.test(id)||!this.db.prepare('SELECT 1 FROM files WHERE id=?').get(id))return false;this.remove(id);this.bump();return true;}
 revision(){return Number(this.db.prepare('SELECT revision FROM state WHERE id=1').get()!.revision);}
 publish(input:SharedSyncInput):SharedSyncPublished|undefined{
  const {owner,account,...fields}=input;
  if(typeof owner!=='string'||!owner)throw Error('Invalid shared sync file');
  if(fields.corrected!==true)return undefined;
  // The library holds human translations; a machine translation uploaded as one stays a normal search result.
  if(looksMachineTranslated(fields.body)){console.log(JSON.stringify({event:'shared_sync_machine_translation_skipped',mediaId:fields.mediaId}));return undefined;}
  fields.body=libraryBody(fields.body);
  const releaseDetails=stripPath(fields.releaseDetails??fields.release),quality=syncQuality(releaseDetails),sourceQuality=syncSourceQuality(releaseDetails);
  const videoHash=fields.videoHash.toLowerCase(),id=createHash('sha256').update(JSON.stringify([fields.mediaId,fields.mediaType,videoHash,fields.body])).digest('hex');
  const file:SharedSyncFile={...fields,release:compactSubtitleFilename(fields.release),quality,sourceQuality,releaseDetails,videoHash,id,createdAt:Date.now()};if(!this.valid(file))throw Error('Invalid shared sync file: '+invalidField(file));parseAISubtitles(file.body);
  const me={ownerDigest:this.digest('owner',owner),accountDigest:account?this.digest('account',account):null};
  type Owner={o:string;a:string|null};
  // A pending row lists every install that published the same file while it waited (identical bodies share one row).
  const ownersOf=(row:Record<string,unknown>):Owner[]=>{let more:Owner[]=[];try{more=row.waiting?JSON.parse(String(row.waiting)):[];}catch{}return [...(typeof row.ownerDigest==='string'?[{o:row.ownerDigest,a:typeof row.accountDigest==='string'?row.accountDigest:null}]:[]),...more];};
  const otherOwner=(entry:Owner)=>entry.o!==me.ownerDigest&&!(me.accountDigest&&entry.a===me.accountDigest);
  const other=(row:Record<string,unknown>)=>ownersOf(row).some(otherOwner);
  const agrees=(a:Pick<SharedSyncFile,'id'|'offset'|'rate'>,b:Pick<SharedSyncFile,'id'|'offset'|'rate'>)=>a.id===b.id||[a.offset,a.rate,b.offset,b.rate].every(Number.isFinite)&&Math.abs(a.offset!-b.offset!)<=SHARED_SYNC_AGREEMENT.offsetSeconds&&Math.abs(a.rate!-b.rate!)<=SHARED_SYNC_AGREEMENT.rate;
  const now=Date.now();let same=this.db.prepare('SELECT id,pendingUntil,ownerDigest,accountDigest,waiting FROM files WHERE id=?').get(id);
  if(same&&same.pendingUntil!==null&&Number(same.pendingUntil)<=now){this.remove(id);same=undefined;}
  if(same&&same.pendingUntil===null){const current=this.get(id);if(current)return current;}
  const slot='mediaId=? AND mediaType=? AND videoHash=? AND retiredUntil IS NULL';
  const pending=this.db.prepare(`SELECT id,ownerDigest,accountDigest,waiting,metadata FROM files WHERE ${slot} AND pendingUntil>?`).all(file.mediaId,file.mediaType,videoHash,now);
  const previous=this.db.prepare(`SELECT id,agreement,ownerDigest,accountDigest,support,metadata FROM files WHERE ${slot} AND pendingUntil IS NULL`).get(file.mediaId,file.mediaType,videoHash);
  // Other installs whose pending rows agree with this one; the shared row counts too when another install made it.
  const corroborating=pending.filter(row=>other(row)&&agrees(this.metadata(row),file));
  const owners=new Set([me.ownerDigest,...corroborating.flatMap(row=>ownersOf(row).filter(otherOwner).map(entry=>entry.o))]);
  const previousAgrees=!!previous&&agrees(this.metadata(previous),file);
  if(previous&&previousAgrees&&(previous.ownerDigest===null||other(previous)))owners.add(String(previous.ownerDigest??'legacy'));
  const keepPending=()=>{
   // One waiting row per install and slot.
   for(const row of pending)if(row.ownerDigest===me.ownerDigest&&row.id!==id)this.remove(String(row.id));
   if(!same)this.store(file,{...me,pendingUntil:now+SHARED_SYNC_PENDING_MS});
   else if(!ownersOf(same).some(entry=>entry.o===me.ownerDigest)){const more=ownersOf(same).slice(1);this.db.prepare('UPDATE files SET waiting=? WHERE id=?').run(JSON.stringify([...more,{o:me.ownerDigest,a:me.accountDigest}].slice(-16)),id);}
   const saved=this.get(id,{pending:true});return saved&&{...saved,pending:true as const};
  };
  if(owners.size<2)return keepPending();
  if(previous){
   const previousSupport=previous.ownerDigest===null?2:Number(previous.support??2);
   // Same timing as what is shared already: that row stays unless this one measured better.
   if(previousAgrees&&Number(previous.agreement)>=file.agreement){this.db.prepare('UPDATE files SET support=? WHERE id=?').run(Math.max(previousSupport,owners.size),String(previous.id));for(const row of corroborating)this.remove(String(row.id));if(same)this.remove(id);const saved=this.get(String(previous.id));if(saved)return saved;}
   if(!previousAgrees&&Number(previous.agreement)>file.agreement)return keepPending();
   // Equal agreement, different timing: the side more installs back wins; a tie keeps both out of each other's way.
   if(!previousAgrees&&Number(previous.agreement)===file.agreement&&owners.size<=previousSupport){
    console.log(JSON.stringify({event:'shared_sync_conflict',mediaId:file.mediaId,support:owners.size,sharedSupport:previousSupport}));
    return keepPending();
   }
  }
  const support=previousAgrees&&previous?Math.max(owners.size,previous.ownerDigest===null?2:Number(previous.support??2)):owners.size;
  this.store(same?{...this.get(id,{pending:true})!,createdAt:now}:file,{...me,support});
  for(const row of corroborating)if(row.id!==id)this.remove(String(row.id));
  if(previous&&previous.id!==id)this.db.prepare('UPDATE files SET retiredUntil=? WHERE id=?').run(now+2*3600000,String(previous.id));
  this.bump();this.prune();return this.get(id);
 }
 /** Pending rows (one install only) are returned only when asked for, to their publisher's code path. */
 get(id:string,options:{pending?:boolean}={}):SharedSyncFile|undefined {
  if(!/^[a-f0-9]{64}$/.test(id))return;
  const row=this.db.prepare('SELECT metadata,retiredUntil,pendingUntil FROM files WHERE id=?').get(id);if(!row)return;
  if(row.pendingUntil!==null&&(!options.pending||Number(row.pendingUntil)<=Date.now()))return;
  if(row.retiredUntil!==null&&Number(row.retiredUntil)<=Date.now()){this.remove(id);return;}
  const metadata=this.metadata(row),path=this.path(id);let body=this.bodies.get(path);
  if(body===undefined){try{if(statSync(path).size!==metadata.bytes)return;body=readFileSync(path,'utf8');if(createHash('sha256').update(body).digest('hex')!==metadata.contentHash)return;this.bodies.set(path,body);}catch{return;}}
  const {bytes:_bytes,contentHash:_hash,...fields}=metadata;return {...fields,body};
 }
 forMedia(mediaId:string,type?:string):SharedSyncMetadata[]{return this.db.prepare('SELECT metadata FROM files WHERE mediaId=? AND (? IS NULL OR mediaType=?) AND retiredUntil IS NULL AND pendingUntil IS NULL ORDER BY createdAt DESC,id DESC').all(mediaId,type??null,type??null).map(r=>this.metadata(r));}
 latest(type:'movie'|'series',limit=6){return this.db.prepare(`WITH ranked AS (SELECT metadata,createdAt,id,ROW_NUMBER() OVER(PARTITION BY substr(mediaId,1,instr(mediaId||':',':')-1) ORDER BY createdAt DESC,id DESC) AS rank,COUNT(*) OVER(PARTITION BY substr(mediaId,1,instr(mediaId||':',':')-1)) AS count FROM files WHERE mediaType=? AND retiredUntil IS NULL AND pendingUntil IS NULL) SELECT metadata,count FROM ranked WHERE rank=1 ORDER BY createdAt DESC,id DESC LIMIT ?`).all(type,Math.max(1,Math.min(100,limit))).map(r=>({...this.metadata(r),versionCount:Number(r.count)}));}
 /** Different video hashes are candidates only; their previous correction is never proof for this video. */
 async candidates(config:Config,media:{id:string;type:string},extras:RequestExtras){
  const exact=this.shared(config,media,extras.videoHash);
  if(exact.subtitles.length||!config.publicUrl||(!extras.videoHash&&!extras.filename))return exact;
  const target=await parseRelease(extras.filename??''),targetSource=syncSourceQuality(extras.filename??'');
  const ranked=await Promise.all(this.forMedia(media.id,media.type).slice(0,64).map(async file=>({file,parsed:await parseRelease(file.releaseDetails??file.release)})));
  const compatible=ranked.filter(({parsed})=>!(target.edition&&parsed.edition&&target.edition!==parsed.edition)&&!(target.year&&parsed.year&&target.year!==parsed.year));
  compatible.sort((a,b)=>(releaseAffinity(b.parsed,target)+(targetSource!=='Unknown'&&b.file.sourceQuality===targetSource?12:0))-(releaseAffinity(a.parsed,target)+(targetSource!=='Unknown'&&a.file.sourceQuality===targetSource?12:0))||b.file.agreement-a.file.agreement||b.file.createdAt-a.file.createdAt);
  const subtitles:RawSubtitle[]=[],localSubtitles=new Map<string,string>();
  for(const {file}of compatible.slice(0,4)){
   const url=config.publicUrl+'/sync/download/'+file.id+'.srt';
   subtitles.push({id:'shared-sync-candidate:'+file.id,url,lang:'ara',releaseName:file.releaseDetails??file.release,source:'SubSyncer Sync',origin:'builtin',sharedSync:true,syncFallback:true,syncCorrected:false,syncResolution:file.quality});const body=this.get(file.id)?.body;if(body!==undefined)localSubtitles.set(url,body);
  }
  return {subtitles,localSubtitles};
 }
 shared(config:Config,media:{id:string;type:string},videoHash?:string){
  const subtitles:RawSubtitle[]=[],localSubtitles=new Map<string,string>();
  if(!config.publicUrl||!videoHash)return {subtitles,localSubtitles};
  for(const file of this.forMedia(media.id,media.type).filter(f=>f.videoHash===videoHash.toLowerCase())){
   const url=config.publicUrl+'/sync/download/'+file.id+'.srt';
   subtitles.push({id:'shared-sync:'+file.id,url,lang:'ara',releaseName:file.release,source:'SubSyncer Sync',origin:'builtin',moviehash:file.videoHash,sharedSync:true,syncResolution:file.quality,syncCorrected:true,syncAgreement:file.agreement});const body=this.get(file.id)?.body;if(body!==undefined)localSubtitles.set(url,body);
  }
  return {subtitles,localSubtitles};
 }
}
