/** One request schedule per video host for the whole process, so concurrent extractions share its budget. */
const nextSlot=new Map<string,number>();
/** Second-level labels that registries sell under a country code (example.co.uk, example.com.au). */
const SECOND_LEVEL=new Set(['co','com','net','org','gov','edu','ac','or','ne','go','gob','gv','nic','ltd','plc','sch','mil','info','biz','nom','web']);
/** Group CDN nodes by registrable domain (three labels under `co.uk`-style second levels). */
export function pacingKey(url:string):string{
 const host=new URL(url).hostname.toLowerCase().replace(/\.$/,'');
 if(/^[\d.]+$|:|^\[/.test(host))return host;
 const labels=host.split('.');
 if(labels.length>=3&&/^[a-z]{2}$/.test(labels.at(-1)!)&&SECOND_LEVEL.has(labels.at(-2)!))return labels.slice(-3).join('.');
 return labels.slice(-2).join('.');
}
/** Time until a new paced request on this key could start, given the slots already taken. */
export function pacedBacklogMs(key:string):number{return Math.max(0,(nextSlot.get(key)??0)-Date.now());}
/** VIDEO_READ_BUDGET_PER_MIN>0 replaces the fixed interval with a per-minute budget (bursts at VIDEO_READ_BURST_MS spacing). */
/** An integer setting within [min, max]; anything else (unset, junk, out of range) is the fallback. */
export const envInt=(name:string,fallback:number,min:number,max:number)=>{const value=Number(process.env[name]?.trim()||fallback);return Number.isInteger(value)&&value>=min&&value<=max?value:fallback;};
const READ_BUDGET=envInt('VIDEO_READ_BUDGET_PER_MIN',0,0,100000),READ_BURST_MS=envInt('VIDEO_READ_BURST_MS',50,10,1000);
type Budget={minute:number;cur:number;prev:number;last:number;chain:Promise<void>};
const budgets=new Map<string,Budget>();
/**
 * Counts reads the way Cloudflare's rate rules do: the current UTC minute plus the
 * previous minute weighted by the share of it still inside the last 60 s. Reads go
 * out at the burst spacing while that estimate stays under the budget, then wait for
 * it to refill (about budget/60 per second once the window is full).
 */
export async function budgetSlot(key:string,budget:number,burstMs:number):Promise<void>{
 let s=budgets.get(key);
 if(!s){s={minute:0,cur:0,prev:0,last:0,chain:Promise.resolve()};budgets.set(key,s);if(budgets.size>256)for(const [k,v]of budgets)if(Date.now()-v.last>120000&&k!==key)budgets.delete(k);}
 const state=s;
 const roll=(now:number)=>{const minute=Math.floor(now/60000);if(minute!==state.minute){state.prev=minute===state.minute+1?state.cur:0;state.cur=0;state.minute=minute;}};
 const turn=state.chain.then(async()=>{
  for(;;){
   const now=Date.now();roll(now);
   const gap=state.last+burstMs-now;
   if(gap>0){await new Promise(resolve=>setTimeout(resolve,gap));continue;}
   const into=now%60000;
   if(state.prev*(1-into/60000)+state.cur+1<=budget){state.cur++;state.last=now;return;}
   // Wait until the previous minute's weight has fallen far enough, or for the next minute.
   const room=budget-state.cur-1,wait=state.prev>0&&room>=0?Math.ceil((1-room/state.prev)*60000-into):60000-into;
   await new Promise(resolve=>setTimeout(resolve,Math.max(10,wait)));
  }
 });
 state.chain=turn;await turn;
}
export async function pacedSlot(key:string,intervalMs:number):Promise<void>{
 if(READ_BUDGET>0)return budgetSlot(key,READ_BUDGET,READ_BURST_MS);
 const now=Date.now(),slot=Math.max(now,nextSlot.get(key)??0);
 nextSlot.set(key,slot+intervalMs);
 if(nextSlot.size>256)for(const [k,v]of nextSlot)if(v<now)nextSlot.delete(k);
 if(slot>now)await new Promise(resolve=>setTimeout(resolve,slot-now));
}
