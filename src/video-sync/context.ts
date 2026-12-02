import type {RequestExtras} from '../types.js';

const hasDetails=(hints:RequestExtras)=>!!(hints.videoHash||hints.filename);
function compatible(a:RequestExtras,b:RequestExtras):boolean {
 if(a.videoHash&&b.videoHash)return a.videoHash.toLowerCase()===b.videoHash.toLowerCase();
 return (!a.filename||!b.filename||a.filename===b.filename)&&(!a.videoSize||!b.videoSize||a.videoSize===b.videoSize);
}
interface Waiting {hints:RequestExtras;resolve:(hints:RequestExtras)=>void}
/** Join an initial title-only request with late file details, scoped to one installation and media ID. */
export class PlaybackHints {
 private entries=new Map<string,{at:number;hints:RequestExtras;waiting:Set<Waiting>}>();
 async observe(key:string,hints:RequestExtras,waitMs=6000):Promise<RequestExtras> {
  const now=Date.now();let entry=this.entries.get(key);
  if(!entry||now-entry.at>120000){entry={at:now,hints:{},waiting:new Set()};this.entries.set(key,entry);}
  if(hasDetails(hints)){
   entry.hints=now-entry.at<10000&&compatible(entry.hints,hints)?{...entry.hints,...hints}:{...hints};entry.at=now;
   for(const waiter of [...entry.waiting])if(compatible(waiter.hints,entry.hints))waiter.resolve(entry.hints);
  }
  const known=now-entry.at<10000&&compatible(hints,entry.hints)?{...entry.hints,...hints}:hints;
  while(this.entries.size>500){const oldest=this.entries.keys().next().value!;const old=this.entries.get(oldest)!;for(const waiter of [...old.waiting])waiter.resolve({});this.entries.delete(oldest);}
  if(hasDetails(known)||waitMs<=0||entry.waiting.size>=20)return known;
  return new Promise(resolve=>{
   const waiter:Waiting={hints,resolve:next=>{clearTimeout(timer);entry!.waiting.delete(waiter);resolve({...hints,...next});}};
   const timer=setTimeout(()=>waiter.resolve({}),waitMs);entry!.waiting.add(waiter);
  });
 }
}
