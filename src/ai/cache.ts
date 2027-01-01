import {link,mkdir,open,readFile,rename,stat,unlink,writeFile} from 'node:fs/promises';
import {readdirSync,readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import type {DatabaseSync,SQLInputValue} from 'node:sqlite';
import {storageIndex} from '../storage-index.js';
import {subtitleBodyCache} from '../subtitle-body-cache.js';
import {WorkLimiter} from '../work-limit.js';
import type {TitleIds} from './title-ids.js';
import {MAX_SUBTITLE_BYTES,parseAISubtitles,sha256,timingHash} from './subtitles.js';
import type {AIArtifact,AILatestPage,AILatestQuery} from './types.js';
export interface AICacheOptions {cacheDir:string;ttlMs?:number;maxBytes?:number;maxEntries?:number;now?:()=>number}
/** Distinct installations whose reports hide a public file from shared listings. */
export const REPORT_HIDE_THRESHOLD=3;
const HIDDEN=`id IN (SELECT id FROM reports GROUP BY id HAVING COUNT(*)>=${REPORT_HIDE_THRESHOLD})`;
export class AIArtifactCache {
 private readonly writes=new WorkLimiter(1,32);
 private readonly now:()=>number;private readonly ttlMs:number;private readonly maxBytes:number;private readonly maxEntries:number;
 private db:DatabaseSync;
 constructor(private readonly options:AICacheOptions){
  this.now=options.now??Date.now;this.ttlMs=options.ttlMs??Infinity;this.maxBytes=options.maxBytes??25_000_000_000;this.maxEntries=options.maxEntries??Infinity;
  if(!options.cacheDir||!(this.ttlMs>0)||!Number.isSafeInteger(this.maxBytes)||this.maxBytes<1||(this.maxEntries!==Infinity&&(!Number.isSafeInteger(this.maxEntries)||this.maxEntries<1)))throw Error('Invalid AI cache limits');
  this.db=storageIndex(options.cacheDir,'artifacts');
  this.db.exec(`CREATE TABLE IF NOT EXISTS artifacts(key TEXT PRIMARY KEY,id TEXT UNIQUE NOT NULL,createdAt REAL NOT NULL,bytes INTEGER NOT NULL,public INTEGER NOT NULL,scopeHash TEXT NOT NULL,language TEXT NOT NULL,mediaId TEXT,mediaType TEXT,provider TEXT NOT NULL,model TEXT NOT NULL,release TEXT,source TEXT,contentHash TEXT NOT NULL,groupId TEXT NOT NULL,metadata TEXT NOT NULL,stamp TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS artifacts_media ON artifacts(mediaId,mediaType,public,language,createdAt DESC);
   CREATE INDEX IF NOT EXISTS artifacts_latest ON artifacts(createdAt DESC,id DESC);
   CREATE INDEX IF NOT EXISTS artifacts_scope ON artifacts(scopeHash,createdAt DESC);
   CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS public_owners(key TEXT PRIMARY KEY,ownerHash TEXT NOT NULL,mediaId TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS public_owners_owner ON public_owners(ownerHash,mediaId);
   CREATE TABLE IF NOT EXISTS reports(id TEXT NOT NULL,reporter TEXT NOT NULL,createdAt REAL NOT NULL,PRIMARY KEY(id,reporter));
   INSERT OR IGNORE INTO state VALUES(1,0);`);
  // Reconcile legacy or interrupted writes once at startup, without loading known bodies.
  for(const name of readdirSync(options.cacheDir)){
   if(!/^[a-f0-9]{64}\.json$/.test(name))continue;const key=name.slice(0,-5);
   if(this.db.prepare('SELECT 1 FROM artifacts WHERE key=?').get(key))continue;
   try{const info=statSync(this.path(key));if(info.size>MAX_SUBTITLE_BYTES+16_000)continue;
    const value=this.validate(JSON.parse(readFileSync(this.path(key),'utf8')),key);if(value)this.index(value,info.size,this.stamp(info));
   }catch{/* Ignore an incomplete legacy record; do not expose it in catalogs. */}
  }
 }
 private path(key:string){return join(this.options.cacheDir,key+'.json');}
 private stamp(info:{mtimeMs:number;ctimeMs:number;size:number}){return info.mtimeMs+':'+info.ctimeMs+':'+info.size;}
 private bump(){this.db.exec('UPDATE state SET revision=revision+1 WHERE id=1');}
 publicRevision(){return Number(this.db.prepare('SELECT revision FROM state WHERE id=1').get()!.revision);}
 private validate(data:any,key:string):AIArtifact|null{
      if (data.version !== 1 || data.key !== key || !/^[A-Za-z0-9_-]{32}$/.test(data.id) || !/^[a-f0-9]{64}$/.test(data.scopeHash) || !Number.isFinite(data.createdAt) || this.now() - data.createdAt >= this.ttlMs || data.createdAt > this.now() + 60_000 || !['gemini', 'openrouter', 'compatible'].includes(data.provider) || typeof data.public !== 'boolean' || typeof data.srt !== 'string' || typeof data.model !== 'string' || !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(data.targetLanguage) || !(data.sourceLanguage === 'auto' || /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(data.sourceLanguage)) || !data.metadata || typeof data.metadata !== 'object' || Array.isArray(data.metadata)) return null;
      if (sha256(data.srt) !== data.contentHash) return null;
      const cues = parseAISubtitles(data.srt);
      if (cues.length !== data.cueCount || timingHash(cues) !== data.timingHash) return null;
  const {version:_version,...artifact}=data;return {...artifact,cacheHit:true} as AIArtifact;
 }
 private index(a:AIArtifact,bytes:number,stamp:string){
  const {srt:_srt,...metadata}=a,type=a.metadata.mediaType??(/\bS\d{1,2}(?:E\d{1,3})?\b/i.test(a.metadata.release||a.metadata.title||'')?'series':'movie');
  const groupId=type+':'+(a.metadata.mediaId?.split(':')[0]||a.metadata.title||a.id);
  this.db.prepare('INSERT OR REPLACE INTO artifacts VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(a.key,a.id,a.createdAt,bytes,Number(a.public),a.scopeHash,a.targetLanguage,a.metadata.mediaId??null,type,a.provider,a.model,a.metadata.release??null,a.metadata.source??null,a.contentHash,groupId,JSON.stringify(metadata),stamp);
 }
 async get(key:string):Promise<AIArtifact|null>{
  if(!/^[a-f0-9]{64}$/.test(key))return null;
  try{
   const path=this.path(key),info=await stat(path);if(info.size>MAX_SUBTITLE_BYTES+16_000)return null;
   const row=this.db.prepare('SELECT metadata,stamp FROM artifacts WHERE key=?').get(key);
   if(row&&String(row.stamp)===this.stamp(info)){
    const metadata=JSON.parse(String(row.metadata)) as Omit<AIArtifact,'srt'>;
    if(this.now()-metadata.createdAt>=this.ttlMs)return null;
    const srt=subtitleBodyCache.get(path+':'+row.stamp);if(srt!==undefined)return {...metadata,srt,cacheHit:true};
   }
   const a=this.validate(JSON.parse(await readFile(path,'utf8')),key);if(!a)return null;
   this.index(a,info.size,this.stamp(info));subtitleBodyCache.set(path+':'+this.stamp(info),a.srt);return a;
  }catch{return null;}
 }
 private async remove(key:string){
  const row=this.db.prepare('SELECT id,public,stamp FROM artifacts WHERE key=?').get(key);
  await unlink(this.path(key)).catch(error=>{if(error.code!=='ENOENT')throw error;});
  this.db.prepare('DELETE FROM artifacts WHERE key=?').run(key);this.db.prepare('DELETE FROM public_owners WHERE key=?').run(key);
  if(row)this.db.prepare('DELETE FROM reports WHERE id=?').run(String(row.id));
  if(row){subtitleBodyCache.delete(this.path(key)+':'+row.stamp);if(row.public)this.bump();}
 }
 async publicForMedia(mediaId:string,mediaType:'movie'|'series',language='ar'):Promise<AIArtifact[]>{
  if(!(mediaType==='series'?/^tt\d+:\d+:\d+$/:/^tt\d+$/).test(mediaId))return [];
  const rows=this.db.prepare(`SELECT key FROM (SELECT key,createdAt,id,ROW_NUMBER() OVER(PARTITION BY contentHash ORDER BY createdAt DESC,id DESC) AS rank FROM artifacts WHERE public=1 AND language=? AND mediaId=? AND mediaType=? AND createdAt>? AND NOT ${HIDDEN}) WHERE rank=1 ORDER BY createdAt DESC,id DESC LIMIT 12`).all(language,mediaId,mediaType,this.cutoff());
  return (await Promise.all(rows.map(r=>this.get(String(r.key))))).filter((a):a is AIArtifact=>!!a);
 }
 /** An installation's own private translations for one movie or episode, newest first. */
 async ownForMedia(scopeHash:string,mediaId:string,mediaType:'movie'|'series',language='ar'):Promise<AIArtifact[]>{
  if(!/^[a-f0-9]{64}$/.test(scopeHash)||!(mediaType==='series'?/^tt\d+:\d+:\d+$/:/^tt\d+$/).test(mediaId))return [];
  const rows=this.db.prepare(`SELECT key FROM (SELECT key,createdAt,id,ROW_NUMBER() OVER(PARTITION BY contentHash ORDER BY createdAt DESC,id DESC) AS rank FROM artifacts WHERE public=0 AND scopeHash=? AND language=? AND mediaId=? AND mediaType=? AND createdAt>?) WHERE rank=1 ORDER BY createdAt DESC,id DESC LIMIT 4`).all(scopeHash,language,mediaId,mediaType,this.cutoff());
  return (await Promise.all(rows.map(r=>this.get(String(r.key))))).filter((a):a is AIArtifact=>!!a);
 }
 /** Moderator approval: the same file becomes public in place, so its download link keeps working. */
 async publish(id:string,publicScope:string):Promise<AIArtifact|null>{
  if(!/^[\w-]{32}$/.test(id))return null;
  return this.writes.run(async()=>{
   const row=this.db.prepare('SELECT key FROM artifacts WHERE id=?').get(id);if(!row)return null;
   const own=await this.get(String(row.key));if(!own)return null;if(own.public)return own;
   const artifact:AIArtifact={...own,public:true,scopeHash:publicScope,cacheHit:false};
   await this.write(artifact);
   this.db.prepare('INSERT OR REPLACE INTO public_owners VALUES(?,?,?)').run(artifact.key,own.scopeHash,artifact.metadata.mediaId??'');
   this.bump();return artifact;
  });
 }
 private async write(artifact:AIArtifact){
  await mkdir(this.options.cacheDir,{recursive:true,mode:0o700});
  const body=JSON.stringify({...artifact,cacheHit:undefined,reportHidden:undefined,version:1}),bytes=Buffer.byteLength(body);
  if(bytes>this.maxBytes||bytes>MAX_SUBTITLE_BYTES+16_000)throw Error('AI cache capacity is too small for this subtitle');
  const file=this.path(artifact.key),temp=file+'.'+randomBytes(8).toString('hex')+'.tmp';
  try{await writeFile(temp,body,{mode:0o600,flag:'wx'});await rename(temp,file);}finally{await unlink(temp).catch(()=>{});}
  const info=await stat(file);this.index(artifact,bytes,this.stamp(info));
 }
 private cutoff(){return Number.isFinite(this.ttlMs)?this.now()-this.ttlMs:-Number.MAX_VALUE;}
  /** Atomic cross-process ownership; a heartbeat lets crashed owners expire safely. */
  async withGenerationLock(key: string, work: () => Promise<AIArtifact>,deadlineAt=Infinity): Promise<AIArtifact> {
    await mkdir(this.options.cacheDir, { recursive: true, mode: 0o700 });
    const lock = join(this.options.cacheDir, key + '.lock');
    const owner = randomBytes(24).toString('hex');
    const deadline = Math.min(deadlineAt,Date.now() + 10 * 60000);
    while (true) {
      const cached = await this.get(key);
      if (cached) return cached;
      if(Date.now()>=deadline)throw Error('AI translation is still running; try again later');
      try {
        const handle = await open(lock, 'wx', 0o600);
        let heartbeat: ReturnType<typeof setInterval> | undefined;
        try {
          await handle.writeFile(owner);
          heartbeat = setInterval(() => { const at = new Date(); void handle.utimes(at, at).catch(() => {}); }, 15000);
          heartbeat.unref();
          // Another owner may have completed between cache inspection and lock acquisition.
          return await this.get(key) ?? await work();
        } finally {
          if (heartbeat) clearInterval(heartbeat);
          await handle.close();
          try { if (await readFile(lock, 'utf8') === owner) await unlink(lock); } catch { /* Owner already expired. */ }
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        await this.takeOverStaleLock(lock);
        if (Date.now() >= deadline) throw Error('AI translation is still running; try again later');
        await new Promise(resolve => setTimeout(resolve, 200));
      }
    }
  }
 /** Move a stale lock aside, confirm it is the same owner, and link back a live lock taken by mistake. */
 private async takeOverStaleLock(lock:string){
  let before:string;
  try{const info=await stat(lock);if(Date.now()-info.mtimeMs<=120000)return;before=await readFile(lock,'utf8');}catch{return;}
  const aside=lock+'.'+randomBytes(8).toString('hex')+'.stale';
  try{await rename(lock,aside);}catch{return;}
  try{
   const info=await stat(aside),owner=await readFile(aside,'utf8');
   if(owner!==before||Date.now()-info.mtimeMs<=120000)await link(aside,lock).catch(()=>{});
  }catch{/* Another waiter already handled the moved file. */}
  finally{await unlink(aside).catch(()=>{});}
 }
 /** Public artifacts an installation published for one movie or episode. */
 publicOwnerCount(ownerHash:string,mediaId:string):number{
  return Number(this.db.prepare('SELECT COUNT(*) AS n FROM public_owners p JOIN artifacts a ON a.key=p.key WHERE p.ownerHash=? AND p.mediaId=? AND a.public=1 AND a.createdAt>?').get(ownerHash,mediaId,this.cutoff())!.n);
 }
 /** Whether this exact subtitle text is already kept for the movie or episode (any owner, public or not). */
 hasContent(contentHash:string,mediaId:string):boolean{
  return !!this.db.prepare('SELECT 1 FROM artifacts WHERE contentHash=? AND mediaId=? AND createdAt>?').get(contentHash,mediaId,this.cutoff());
 }
 /** Private files one owner (scope) keeps for one movie or episode: files shared by another server waiting for review. */
 privateOwnerCount(scopeHash:string,mediaId:string):number{
  return Number(this.db.prepare('SELECT COUNT(*) AS n FROM artifacts WHERE scopeHash=? AND mediaId=? AND public=0 AND createdAt>?').get(scopeHash,mediaId,this.cutoff())!.n);
 }
 report(id:string,reporterHash:string):{reports:number;hidden:boolean}{
  if(!/^[\w-]{32}$/.test(id)||!/^[a-f0-9]{64}$/.test(reporterHash))throw Error('Invalid report');
  const before=this.reportStatus(id);
  this.db.prepare('INSERT OR IGNORE INTO reports VALUES(?,?,?)').run(id,reporterHash,this.now());
  const after=this.reportStatus(id);
  if(after.hidden!==before.hidden&&this.db.prepare('SELECT 1 FROM artifacts WHERE id=? AND public=1').get(id))this.bump();
  return after;
 }
 reportStatus(id:string):{reports:number;hidden:boolean}{
  const reports=Number(this.db.prepare('SELECT COUNT(*) AS n FROM reports WHERE id=?').get(id)!.n);
  return {reports,hidden:reports>=REPORT_HIDE_THRESHOLD};
 }
 /** Moderator dismissal restores a hidden file to shared listings. */
 clearReports(id:string):boolean{
  const was=this.reportStatus(id).hidden;const changed=Number(this.db.prepare('DELETE FROM reports WHERE id=?').run(id).changes)>0;
  if(was&&this.db.prepare('SELECT 1 FROM artifacts WHERE id=? AND public=1').get(id))this.bump();
  return changed;
 }
 async put(artifact:AIArtifact,options:{ownerHash?:string}={}):Promise<void>{
  await this.writes.run(async()=>{
   await this.write(artifact);
   if(artifact.public&&options.ownerHash)this.db.prepare('INSERT OR REPLACE INTO public_owners VALUES(?,?,?)').run(artifact.key,options.ownerHash,artifact.metadata.mediaId??'');
   if(artifact.public)this.bump();
   let totals=this.db.prepare('SELECT COALESCE(SUM(bytes),0) AS bytes,COUNT(*) AS count FROM artifacts').get()!;
   let totalBytes=Number(totals.bytes),count=Number(totals.count);
   for(const row of this.db.prepare('SELECT key,bytes,createdAt FROM artifacts ORDER BY createdAt,key').all()){
    // Oldest first: once a live row fits, every newer row fits as well.
    if(Number(row.createdAt)>this.cutoff()&&totalBytes<=this.maxBytes&&count<=this.maxEntries)break;
    await this.remove(String(row.key));totalBytes-=Number(row.bytes);count--;
   }
  });
 }
 /** One title whose files were stored without its name and ids, newest first; `skip`: titles already asked for in vain. */
 withoutTitleIds(skip:Set<string>):{mediaId:string;mediaType:'movie'|'series'}|undefined{
  for(const row of this.db.prepare("SELECT mediaId,mediaType,MAX(createdAt) AS at FROM artifacts WHERE mediaId LIKE 'tt%' AND createdAt>? AND json_extract(metadata,'$.metadata.name') IS NULL GROUP BY mediaId,mediaType ORDER BY at DESC").iterate(this.cutoff())){
   const mediaType=row.mediaType==='movie'?'movie' as const:'series' as const;
   if(!skip.has(mediaType+':'+String(row.mediaId).split(':')[0]))return {mediaId:String(row.mediaId),mediaType};
  }
  return undefined;
 }
 /** Adds the name and ids to the stored files of a title (every episode) that lack them; text, key and owner stay. */
 async addTitleIds(mediaId:string,mediaType:'movie'|'series',ids:TitleIds):Promise<number>{
  const base=mediaId.split(':')[0]!;let n=0;
  for(const row of this.db.prepare("SELECT key FROM artifacts WHERE (mediaId=? OR mediaId LIKE ?) AND mediaType=? AND json_extract(metadata,'$.metadata.name') IS NULL").all(base,base+':%',mediaType))await this.writes.run(async()=>{
   const a=await this.get(String(row.key));if(!a)return;
   await this.write({...a,metadata:{...a.metadata,...ids}});n++;
  });
  return n;
 }
 async lookup(id:string):Promise<AIArtifact|null>{
  if(!/^[\w-]{32}$/.test(id))return null;
  const row=this.db.prepare('SELECT key FROM artifacts WHERE id=? AND createdAt>?').get(id,this.cutoff());if(!row)return null;
  // Still served to whoever already holds the link, but marked so it cannot fulfil a request or be handed out again.
  const artifact=await this.get(String(row.key));return artifact?.public&&this.reportStatus(artifact.id).hidden?{...artifact,reportHidden:true}:artifact;
 }
 async deleteArtifact(id:string):Promise<boolean>{
  if(!/^[\w-]{32}$/.test(id))return false;
  return this.writes.run(async()=>{const row=this.db.prepare('SELECT key FROM artifacts WHERE id=?').get(id);if(!row)return false;await this.remove(String(row.key));return true;});
 }
 private selection(query:AILatestQuery){
  const clauses=[`((public=1 AND NOT ${HIDDEN}) OR scopeHash=?)`,'createdAt>?'],args:SQLInputValue[]=[query.scope?sha256(query.scope):'',this.cutoff()];
  for(const [field,value] of [['language',query.language?.toLowerCase()],['mediaId',query.mediaId],['mediaType',query.mediaType],['release',query.release],['source',query.source],['provider',query.provider],['model',query.model]] as const)if(value!==undefined){clauses.push(field+'=?');args.push(value);}
  return {where:clauses.join(' AND '),args};
 }
 private cursor(raw?:string):{at:number;id:string}|undefined{
  if(!raw)return;try{if(raw.length>256)throw Error();const c=JSON.parse(Buffer.from(raw,'base64url').toString());if(!Number.isFinite(c.at)||!/^[\w-]{32}$/.test(c.id))throw Error();return c;}catch{throw Error('Invalid catalog cursor');}
 }
 private catalog(row:Record<string,unknown>){const a=JSON.parse(String(row.metadata)) as Omit<AIArtifact,'srt'>;const {key:_key,contentHash:_hash,timingHash:_timing,scopeHash:_scope,cacheHit:_hit,...item}=a;return item;}
 private page(rows:Array<Record<string,unknown>>,limit:number,grouped=false){
  const items=rows.slice(0,limit).map(r=>({...this.catalog(r),...(grouped?{versionCount:Number(r.versionCount)}:{})})),last=items.at(-1);
  return {items,...(rows.length>limit&&last?{nextCursor:Buffer.from(JSON.stringify({at:last.createdAt,id:last.id})).toString('base64url')}:{})};
 }
 async latest(query:AILatestQuery={}):Promise<AILatestPage>{
  const {where,args}=this.selection(query),c=this.cursor(query.cursor),limit=Math.max(1,Math.min(Number.isFinite(query.limit)?Math.floor(query.limit!):24,100));
  const after=c?' AND (createdAt<? OR (createdAt=? AND id<?))':'';if(c)args.push(c.at,c.at,c.id);
  const rows=this.db.prepare('SELECT metadata FROM artifacts WHERE '+where+after+' ORDER BY createdAt DESC,id DESC LIMIT ?').all(...args,limit+1);return this.page(rows,limit);
 }
 async groupedLatest(query:AILatestQuery={}):Promise<AILatestPage & {items:Array<AILatestPage['items'][number]&{versionCount:number}>}>{
  const {where,args}=this.selection({...query,language:query.language??'ar'}),c=this.cursor(query.cursor),limit=Math.max(1,Math.min(Number.isFinite(query.limit)?Math.floor(query.limit!):24,100));
  const after=c?' AND (createdAt<? OR (createdAt=? AND id<?))':'';if(c)args.push(c.at,c.at,c.id);
  const rows=this.db.prepare('WITH ranked AS (SELECT metadata,createdAt,id,ROW_NUMBER() OVER(PARTITION BY groupId ORDER BY createdAt DESC,id DESC) AS rank,COUNT(*) OVER(PARTITION BY groupId) AS versionCount FROM artifacts WHERE '+where+') SELECT metadata,versionCount FROM ranked WHERE rank=1'+after+' ORDER BY createdAt DESC,id DESC LIMIT ?').all(...args,limit+1);
  return this.page(rows,limit,true) as AILatestPage & {items:Array<AILatestPage['items'][number]&{versionCount:number}>};
 }
}
