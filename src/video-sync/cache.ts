import {createHash,randomBytes} from 'node:crypto';
import {mkdirSync,readFileSync,renameSync,unlinkSync,writeFileSync,statSync} from 'node:fs';
import {readdir,stat,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {align,type AlignOptions,type Timeline} from '../verify/cues.js';

export const TIMING_CACHE_TTL=30*86400000;
// The three long-lived caches below get 5 GB / 100k files each (15 GB in all), far above what they hold today (a few
// hundred MB) but bounded on a shared disk; each is pruned hourly by a scan of its folder.
/** Extracted embedded subtitle text: rebuilding one costs hundreds of paced video requests. */
export const EMBEDDED_TEXT_CACHE_POLICY={ttlMs:365*86400000,maxDiskBytes:5_000_000_000,maxDiskEntries:100_000,pruneIntervalMs:3600000};
export const VIDEO_REFERENCE_CACHE_POLICY={ttlMs:365*86400000,maxDiskBytes:5_000_000_000,maxDiskEntries:100_000,pruneIntervalMs:3600000};
/** Per-subtitle results (alignment, offset, speed, verified timing): cheap to keep, slow to measure again. */
export const SUBTITLE_RESULT_CACHE_POLICY={ttlMs:365*86400000,maxDiskBytes:5_000_000_000,maxDiskEntries:100_000,pruneIntervalMs:3600000};
interface TimingCachePolicy {ttlMs:number;maxDiskBytes:number;maxDiskEntries:number;pruneIntervalMs:number}
const DEFAULT_CACHE_POLICY:TimingCachePolicy={ttlMs:TIMING_CACHE_TTL,maxDiskBytes:256_000_000,maxDiskEntries:10000,pruneIntervalMs:3600000};
export const timingCacheDir=()=>process.env.VIDEO_TIMING_CACHE_DIR??(process.env.CONFIG_DIR?join(process.env.CONFIG_DIR,'..','video-timing'):undefined);
export const timingKey=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** JSON bytes one cache keeps in memory. As objects they take about twice that; with a folder behind it a miss costs one small read. */
const MEMORY_BYTES=32_000_000,MEMORY_BYTES_WITH_DISK=12_000_000;
/** Shared content identities only: never account keys, signed URLs or installation IDs. */
export class TimingCache<T> {
 private memory=new Map<string,{expires:number;value:T;bytes:number}>();
 private memoryBytes=0;
 private lastPrune=0;
 private pruning?:Promise<void>;
 private policy:TimingCachePolicy;
 constructor(private dir?:string,private validate:(value:unknown)=>value is T=(value:unknown):value is T=>value!==null&&value!==undefined,policy:Partial<TimingCachePolicy>={}){this.policy={...DEFAULT_CACHE_POLICY,...policy};}
 delete(key:string){if(!/^[a-f0-9]{64}$/.test(key))return;const hit=this.memory.get(key);if(hit){this.memoryBytes-=hit.bytes;this.memory.delete(key);}if(this.dir)try{unlinkSync(join(this.dir,key+'.json'));}catch{};}
 deleteMatching(predicate:(value:T)=>boolean){for(const [key,entry]of this.memory)if(predicate(entry.value))this.delete(key);}
 get(key:string):T|undefined {
  if(!/^[a-f0-9]{64}$/.test(key))return;
  const hit=this.memory.get(key);if(hit&&hit.expires>Date.now())return hit.value;if(hit){this.memoryBytes-=hit.bytes;this.memory.delete(key);}
  if(!this.dir)return;
  try{
   const file=join(this.dir,key+'.json'),saved=JSON.parse(readFileSync(file,'utf8'));
   if(saved.version!==1||saved.key!==key||!Number.isFinite(saved.expires)||!this.validate(saved.value))return;
   // Older references used a 30-day expiry. Preserve their original save date
   // when adopting a longer retention policy, rather than restarting their age.
   const createdAt=Number.isFinite(saved.createdAt)?saved.createdAt:statSync(file).mtimeMs;
   const expires=this.policy.ttlMs===TIMING_CACHE_TTL?saved.expires:createdAt+this.policy.ttlMs;
   if(!Number.isFinite(expires)||createdAt>Date.now()||expires<=Date.now()||expires>Date.now()+this.policy.ttlMs)return;
   this.remember(key,{expires,value:saved.value});return saved.value;
  }catch{return;}
 }
 private remember(key:string,entry:{expires:number;value:T}){
  const bytes=Buffer.byteLength(JSON.stringify(entry.value));const most=this.dir?MEMORY_BYTES_WITH_DISK:MEMORY_BYTES;if(bytes>most)return;
  const old=this.memory.get(key);if(old){this.memoryBytes-=old.bytes;this.memory.delete(key);}
  while(this.memory.size>=1000||this.memoryBytes+bytes>most){const oldest=this.memory.keys().next().value!;this.memoryBytes-=this.memory.get(oldest)!.bytes;this.memory.delete(oldest);}
  this.memory.set(key,{expires:entry.expires,value:entry.value,bytes});this.memoryBytes+=bytes;
 }
 set(key:string,value:T){
  if(!/^[a-f0-9]{64}$/.test(key)||!this.validate(value))return;
  const createdAt=Date.now(),entry={createdAt,expires:createdAt+this.policy.ttlMs,value};this.remember(key,entry);if(!this.dir)return;
  const file=join(this.dir,key+'.json'),temp=file+'.'+randomBytes(8).toString('hex')+'.tmp';
  try{mkdirSync(this.dir,{recursive:true,mode:0o700});writeFileSync(temp,JSON.stringify({version:1,key,...entry}),{mode:0o600,flag:'wx'});renameSync(temp,file);this.prune();}catch{/* Cache failures leave the verified result usable. */}finally{try{unlinkSync(temp);}catch{}}
 }
 /** Directory scans run asynchronously, at most once per interval, never inside the write that triggered them. */
 private prune(){
  if(!this.dir||this.pruning||Date.now()-this.lastPrune<this.policy.pruneIntervalMs)return;this.lastPrune=Date.now();
  this.pruning=this.pruneFiles(this.dir).catch(()=>{}).finally(()=>{this.pruning=undefined;});
 }
 /** Test and shutdown hook: wait for a scheduled prune. */
 settled(){return this.pruning??Promise.resolve();}
 private async pruneFiles(dir:string){
  await new Promise(resolve=>setImmediate(resolve));
  const entries:Array<{path:string;at:number;bytes:number}>=[];
  for(const name of (await readdir(dir)).filter(name=>/^[a-f0-9]{64}\.json$/.test(name))){const path=join(dir,name);try{const info=await stat(path);entries.push({path,at:info.mtimeMs,bytes:info.size});}catch{/* Removed meanwhile. */}}
  entries.sort((a,b)=>a.at-b.at);
  let bytes=entries.reduce((sum,item)=>sum+item.bytes,0),count=entries.length;
  for(const item of entries){if(Date.now()-item.at<this.policy.ttlMs&&bytes<=this.policy.maxDiskBytes&&count<=this.policy.maxDiskEntries)break;try{await unlink(item.path);const key=item.path.slice(-69,-5),hit=this.memory.get(key);if(hit){this.memoryBytes-=hit.bytes;this.memory.delete(key);}bytes-=item.bytes;count--;}catch{}}
 }
}
type Alignment=ReturnType<typeof align>;
const validAlignment=(value:unknown):value is Alignment=>{const v=value as Alignment;return !!v&&[v.offset,v.rate,v.agreement].every(Number.isFinite)&&v.rate>0&&v.agreement>=0&&v.agreement<=1;};
let alignmentCache:TimingCache<Alignment>|undefined;
export function cachedVideoAlignment(timeline:Timeline,reference:Timeline,options?:AlignOptions):Alignment {
 const cache=alignmentCache??=new TimingCache(timingCacheDir()?join(timingCacheDir()!,'alignments'):undefined,validAlignment,SUBTITLE_RESULT_CACHE_POLICY);
 const key=timingKey(['video-alignment-v4-nested-drift',timeline,reference,options??null]),hit=cache.get(key);if(hit)return hit;
 const result=align(timeline,reference,options);cache.set(key,result);return result;
}
