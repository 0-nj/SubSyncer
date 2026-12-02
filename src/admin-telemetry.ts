import {join} from 'node:path';
import {existsSync,rmSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {PrivateCipher,PrivateRecords,privateKey} from './private-records.js';
import {storageIndex} from './storage-index.js';
import {adminStateDir} from './runtime-settings.js';
import {adminUserId} from './admin-id.js';

export interface AdminEvent {fallbackUsed?:boolean;selectionAttempts?:number;hasVideoDetails?:boolean;hasVideoHash?:boolean;supportCode?:string;searchMs?:number;verificationMs?:number;timingWaitMs?:number;at:number;kind:string;userId?:string;mediaId?:string;type?:string;status?:number;code?:string;provider?:string;returned?:number;verified?:number;elapsedMs?:number;timingStatus?:string}
const LIMIT=1000;
/** Ring buffer of recent events; each write appends one encrypted SQLite row, pruned on a timer. */
export class AdminTelemetry {
 private ring:Array<AdminEvent&{id:string}>=[];
 private db?:DatabaseSync;private cipher?:PrivateCipher;
 constructor(){
  const dir=adminStateDir();if(!dir)return;
  try{
   const root=join(dir,'telemetry');this.cipher=new PrivateCipher(privateKey(root));this.db=storageIndex(root,'events');
   this.db.exec('CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, at INTEGER NOT NULL, body BLOB NOT NULL)');
   this.migrate(join(dir,'events'));
   const rows=this.db.prepare('SELECT id, body FROM events ORDER BY seq DESC LIMIT ?').all(LIMIT) as Array<{id:string;body:Uint8Array}>;
   for(const row of rows.reverse()){const value=this.cipher.open<AdminEvent>(row.body);if(value)this.ring.push({id:row.id,...value});}
   setInterval(()=>this.prune(),10*60000).unref();
  }catch{console.warn(JSON.stringify({event:'admin_telemetry_storage_unavailable'}));this.db=undefined;}
 }
 /** One-time import of the previous one-file-per-event store. */
 private migrate(old:string){
  if(!existsSync(old))return;
  const rows=new PrivateRecords<AdminEvent>(old).list().sort((a,b)=>a.value.at-b.value.at).slice(-LIMIT),insert=this.db!.prepare('INSERT INTO events (id, at, body) VALUES (?, ?, ?)');
  for(const row of rows)insert.run(row.id,row.value.at,this.cipher!.seal(row.value));
  rmSync(old,{recursive:true,force:true});
 }
 prune(){try{this.db?.prepare('DELETE FROM events WHERE seq <= (SELECT MAX(seq) FROM events) - ?').run(LIMIT);}catch{}}
 record(input:Omit<AdminEvent,'at'>,owner?:string,at=Date.now()){
  const event:AdminEvent={...input,at,...(owner&&/^[\w-]{32}$/.test(owner)?{userId:adminUserId(owner)}:{})},id=randomBytes(24).toString('base64url');
  this.ring.push({id,...event});if(this.ring.length>LIMIT)this.ring.splice(0,this.ring.length-LIMIT);
  try{this.db?.prepare('INSERT INTO events (id, at, body) VALUES (?, ?, ?)').run(id,at,this.cipher!.seal(event));}catch{console.warn(JSON.stringify({event:'admin_telemetry_write_failed'}));}
 }
 list(){return [...this.ring].sort((a,b)=>b.at-a.at);}
}
