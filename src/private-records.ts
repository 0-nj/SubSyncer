import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {mkdirSync,existsSync,readFileSync,writeFileSync,renameSync,readdirSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
/** Load (or create once) the 32-byte AES key kept beside a private store. */
export function privateKey(dir:string):Buffer{mkdirSync(dir,{recursive:true,mode:0o700});const file=join(dir,'encryption.key');if(!existsSync(file))try{writeFileSync(file,randomBytes(32),{mode:0o600,flag:'wx'});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}const key=readFileSync(file);if(key.length!==32)throw Error('Invalid private state key');return key;}
/** AES-256-GCM sealing for values kept in other stores (SQLite rows). */
export class PrivateCipher {
 constructor(private key:Buffer){}
 sealBytes(body:Uint8Array):Buffer{const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',this.key,iv),sealed=Buffer.concat([c.update(body),c.final()]);return Buffer.concat([iv,c.getAuthTag(),sealed]);}
 openBytes(b:Uint8Array):Buffer|undefined{try{const buf=Buffer.from(b),d=createDecipheriv('aes-256-gcm',this.key,buf.subarray(0,12));d.setAuthTag(buf.subarray(12,28));return Buffer.concat([d.update(buf.subarray(28)),d.final()]);}catch{return;}}
 seal(value:unknown):Buffer{return this.sealBytes(Buffer.from(JSON.stringify(value)));}
 open<T>(b:Uint8Array):T|undefined{try{const body=this.openBytes(b);return body&&JSON.parse(body.toString());}catch{return;}}
}
/** Private job input, owners and signed URLs are encrypted; IDs never become paths unchecked. */
export class PrivateRecords<T> {
 private memory=new Map<string,T>();private key?:Buffer;
 constructor(private dir?:string){if(dir)this.key=privateKey(dir);}
 private path(id:string){if(!/^(?:[a-f0-9]{64}|[\w-]{32})$/.test(id))throw Error('Invalid private record');return join(this.dir!,id+'.bin');}
 /** A record that cannot be decrypted or parsed (wrong key, truncation) is moved aside instead of failing every reader. */
 private quarantine(id:string){try{renameSync(this.path(id),this.path(id).replace(/\.bin$/,'.corrupt'));}catch{}console.warn(JSON.stringify({event:'private_record_quarantined'}));}
 get(id:string):T|undefined{if(!this.dir)return this.memory.get(id);let b:Buffer;try{b=readFileSync(this.path(id));}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return;throw e;}
  if(b.length>8_000_000){this.quarantine(id);return;}
  try{const d=createDecipheriv('aes-256-gcm',this.key!,b.subarray(0,12));d.setAuthTag(b.subarray(12,28));return JSON.parse(Buffer.concat([d.update(b.subarray(28)),d.final()]).toString());}catch{this.quarantine(id);return;}}
 put(id:string,value:T){if(!this.dir){this.memory.set(id,structuredClone(value));return;}const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',this.key!,iv),body=Buffer.concat([c.update(JSON.stringify(value),'utf8'),c.final()]),file=this.path(id),temp=file+'.'+randomBytes(6).toString('hex')+'.tmp';try{writeFileSync(temp,Buffer.concat([iv,c.getAuthTag(),body]),{mode:0o600,flag:'wx'});renameSync(temp,file);}finally{try{unlinkSync(temp);}catch{}}}
 delete(id:string){if(!this.dir){this.memory.delete(id);return;}try{unlinkSync(this.path(id));}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}}
 ids():string[]{return this.dir?readdirSync(this.dir).filter(x=>/^(?:[a-f0-9]{64}|[\w-]{32})\.bin$/.test(x)).map(x=>x.slice(0,-4)):[...this.memory.keys()];}
 *entries():Generator<{id:string;value:T}>{for(const id of this.ids()){let value:T|undefined;try{value=this.get(id);}catch{continue;}if(value)yield {id,value};}}
 list():Array<{id:string;value:T}>{return [...this.entries()];}
}
