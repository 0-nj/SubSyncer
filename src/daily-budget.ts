import {runtimeLimit} from './runtime-settings.js';
import {createHash,randomBytes} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,renameSync,unlinkSync,readdirSync,statSync} from 'node:fs';
import {join} from 'node:path';
export interface Allowance {limit:number;used:number;remaining:number;resetAt:string}
export class DailyLimitError extends Error {constructor(readonly resetAt:string){super('Daily AI translation limit reached');}}
/** Synchronous atomic reservations avoid races between queue workers; only hashed identities persist. */
export class DailyBudget {
 private memory=new Map<string,{day:string;count:number}>();
 private lastSweep=0;
 /** A function limit is resolved on every check (the built-in key's allowance); a number follows the admin's runtime AI limit. */
 constructor(private limit:number|(()=>number),private dir?:string){}
 private read(identity:string,now:number){const key=createHash('sha256').update(identity).digest('hex'),day=new Date(now).toISOString().slice(0,10);let saved=this.memory.get(key);if(this.dir){try{saved=JSON.parse(readFileSync(join(this.dir,key+'.json'),'utf8'));}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}}if(saved&&(!/^\d{4}-\d{2}-\d{2}$/.test(saved.day)||!Number.isInteger(saved.count)||saved.count<0))throw Error('Invalid usage record');return{key,day,count:saved?.day===day?saved.count:0};}
 status(identity:string,now=Date.now()):Allowance{const {day,count}=this.read(identity,now);const limit=typeof this.limit==='function'?this.limit():runtimeLimit('aiDailyLimit',this.limit);return{limit,used:count,remaining:limit===0?Number.MAX_SAFE_INTEGER:Math.max(0,limit-count),...(limit===0?{enforced:false}:{}),resetAt:new Date(Date.parse(day+'T00:00:00Z')+86400000).toISOString()};}
 reserve(identity:string,now=Date.now(),bypass=false):Allowance{this.sweep(now);const state=this.read(identity,now),status=this.status(identity,now);if(!status.remaining&&!bypass)throw new DailyLimitError(status.resetAt);const value={day:state.day,count:state.count+1};if(this.dir){mkdirSync(this.dir,{recursive:true,mode:0o700});const file=join(this.dir,state.key+'.json'),temp=file+'.'+randomBytes(6).toString('hex')+'.tmp';try{writeFileSync(temp,JSON.stringify(value),{mode:0o600,flag:'wx'});renameSync(temp,file);}finally{try{unlinkSync(temp);}catch{}}}else this.memory.set(state.key,value);return this.status(identity,now);}
 /** A record only counts on the day it was written: files (one per identity) untouched for two days go, checked hourly. */
 private sweep(now:number){
  if(!this.dir||now-this.lastSweep<3600000)return;this.lastSweep=now;
  let names:string[]=[];try{names=readdirSync(this.dir);}catch{return;}
  for(const name of names)if(/^[a-f0-9]{64}\.json$/.test(name))try{const file=join(this.dir,name);if(now-statSync(file).mtimeMs>2*86400000)unlinkSync(file);}catch{}
 }
}
