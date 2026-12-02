import {createHash} from 'node:crypto';
import type {SharedSyncLibrary,SharedSyncInput} from './shared-sync.js';

type Target=Omit<SharedSyncInput,'body'>;
/** Only byte-identical, server-verified Arabic output can enter the saved library. */
export class AutomaticSyncPublisher {
 private pending=new Map<string,{expires:number;targets:Map<string,{target:Target;bodyHash:string}>}>();
 constructor(private library:SharedSyncLibrary){}
 prepare(path:string,target:Target,bodyHash:string){
  if(target.corrected!==true)return;
  for(const [key,entry] of this.pending)if(entry.expires<Date.now())this.pending.delete(key);
  const entry=this.pending.get(path)??{expires:Date.now()+2*3600000,targets:new Map<string,{target:Target;bodyHash:string}>()};
  entry.expires=Date.now()+2*3600000;
  entry.targets.set(target.mediaId+'|'+target.videoHash,{target,bodyHash});
  while(entry.targets.size>8)entry.targets.delete(entry.targets.keys().next().value!);
  this.pending.set(path,entry);
  while(this.pending.size>2000)this.pending.delete(this.pending.keys().next().value!);
 }
 isPending(path:string){return this.pending.has(path);}
 complete(path:string,body:string){
  const entry=this.pending.get(path);if(!entry)return 0;
  if(entry.expires<Date.now()){this.pending.delete(path);return 0;}
  if(!/[ء-ي]/.test(body))return 0;
  const hash=createHash('sha256').update(body).digest('hex');let count=0;
  for(const [key,{target,bodyHash}] of entry.targets)if(hash===bodyHash){if(this.library.publish({...target,body}))count++;entry.targets.delete(key);}
  if(!entry.targets.size)this.pending.delete(path);return count;
 }
}
