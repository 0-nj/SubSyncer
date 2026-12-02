import {createHash,randomBytes} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,renameSync,unlinkSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {ProviderError} from './provider-error.js';

/** Per provider/key, not installation: new install tokens cannot reset paid API limits. */
export class ProviderSearchBudget {
 private memory=new Map<string,{day:string;count:number}>();
 constructor(private limit=Math.max(1,Math.min(100000,Number(process.env.PROVIDER_SEARCH_DAILY_LIMIT)||5000)),
  private dir=process.env.CONFIG_DIR?join(dirname(process.env.CONFIG_DIR),'subtitle-downloads','search-usage'):undefined){}
 reserve(provider:string,apiKey:string,now=Date.now()):void {
  const key=createHash('sha256').update(JSON.stringify([provider,apiKey])).digest('hex');
  const day=new Date(now).toISOString().slice(0,10),reset=Date.parse(day+'T00:00:00Z')+86400000;
  let entry=this.memory.get(key);
  if(this.dir){try{entry=JSON.parse(readFileSync(join(this.dir,key+'.json'),'utf8'));}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw Error('Search usage unavailable');}}
  if(entry&&(!/^\d{4}-\d{2}-\d{2}$/.test(entry.day)||!Number.isSafeInteger(entry.count)||entry.count<0))throw Error('Search usage unavailable');
  const count=entry?.day===day?entry.count:0;
  if(count>=this.limit)throw new ProviderError(429,'local_search_limit',reset);
  const next={day,count:count+1};
  if(this.dir){
   mkdirSync(this.dir,{recursive:true,mode:0o700});
   const file=join(this.dir,key+'.json'),temp=file+'.'+randomBytes(8).toString('hex')+'.tmp';
   try{writeFileSync(temp,JSON.stringify(next),{flag:'wx',mode:0o600});renameSync(temp,file);}finally{try{unlinkSync(temp);}catch{}}
  }
  // With a directory the file is the record; memory is only for instances without one.
  if(this.dir)return;
  // Earlier days' counts are dead weight: drop them before refusing a new key (the map used to fill up for good).
  if(!this.memory.has(key)&&this.memory.size>=10000)for(const [k,v] of this.memory)if(v.day!==day)this.memory.delete(k);
  // Fail closed if an in-memory instance receives too many distinct credentials in one day.
  if(!this.memory.has(key)&&this.memory.size>=10000)throw Error('Search usage capacity reached');
  this.memory.set(key,next);
 }
}
