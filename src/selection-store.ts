import {createHash,randomBytes} from 'node:crypto';
import {gunzipSync,gzipSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {PrivateCipher,privateKey} from './private-records.js';
import {storageIndex} from './storage-index.js';

export const SELECTION_TTL_MS=24*3600000;
/** Disk for links and texts: about two days of the busiest public server (2026-12-19: 1,100 links an hour). */
const STORE_BYTES=512_000_000,MEMORY_BYTES=64_000_000;
const textHash=(text:string)=>createHash('sha256').update(text).digest('hex');
/**
 * Subtitle links and the texts they need, encrypted. Each text is stored once, compressed: the rows of one list share
 * the same checked files, and with a copy in every link 64 MB held only 27 minutes of links that promise 24 hours
 * (2026-12-19), so players got "link expired" for a list they had just opened.
 * A text expires with the last link that uses it, so dropping everything older than one moment never breaks a newer link.
 */
export class SelectionStore<T extends object> {
 private db:DatabaseSync;private cipher:PrivateCipher;private bytes=0;private nextSweep=0;
 constructor(dir?:string,private maxBytes=dir?STORE_BYTES:MEMORY_BYTES){
  this.db=dir?storageIndex(dir,'links'):new DatabaseSync(':memory:');
  this.cipher=new PrivateCipher(dir?privateKey(dir):randomBytes(32));
  // A link lost in a power cut only means a fresh list: no disk flush for each one.
  this.db.exec(`PRAGMA synchronous=NORMAL;
   CREATE TABLE IF NOT EXISTS links (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL, body BLOB NOT NULL);
   CREATE INDEX IF NOT EXISTS links_expires ON links(expires);
   CREATE TABLE IF NOT EXISTS texts (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL, body BLOB NOT NULL);
   CREATE INDEX IF NOT EXISTS texts_expires ON texts(expires);`);
  this.sweep();
 }
 /** The link for `key`, kept for another full day; a new one when there is none. */
 put(key:string,value:T,texts:string[],expires=Date.now()+SELECTION_TTL_MS,id=randomBytes(24).toString('base64url')):string|undefined {
  if(Date.now()>=this.nextSweep)this.sweep();
  const hashes=texts.map(textHash);
  this.db.exec('BEGIN');
  try{
   texts.forEach((text,i)=>{
    if(this.db.prepare('UPDATE texts SET expires = MAX(expires, ?) WHERE hash = ?').run(expires,hashes[i]!).changes)return;
    const body=this.cipher.sealBytes(gzipSync(text));
    this.db.prepare('INSERT INTO texts (hash, expires, body) VALUES (?, ?, ?)').run(hashes[i]!,expires,body);this.bytes+=body.length;
   });
   const existing=this.db.prepare('SELECT id FROM links WHERE key = ?').get(key) as {id:string}|undefined;
   if(existing){id=existing.id;this.db.prepare('UPDATE links SET expires = MAX(expires, ?) WHERE id = ?').run(expires,id);}
   else{
    const body=this.cipher.seal({value,texts:hashes});
    this.db.prepare('INSERT INTO links (id, key, expires, body) VALUES (?, ?, ?, ?)').run(id,key,expires,body);this.bytes+=body.length;
   }
   this.db.exec('COMMIT');
  }catch(error){this.db.exec('ROLLBACK');this.measure();throw error;}
  if(this.bytes>this.maxBytes)this.sweep();
  return this.has(id)?id:undefined;
 }
 private row(id:string){return this.db.prepare('SELECT expires, body FROM links WHERE id = ? AND expires > ?').get(id,Date.now()) as {expires:number;body:Uint8Array}|undefined;}
 has(id:string):boolean{return !!this.db.prepare('SELECT 1 FROM links WHERE id = ? AND expires > ?').get(id,Date.now());}
 value(id:string):T|undefined{const row=this.row(id);return row&&this.cipher.open<{value:T}>(row.body)?.value;}
 get(id:string):{value:T;texts:string[]}|undefined {
  const row=this.row(id),link=row&&this.cipher.open<{value:T;texts:string[]}>(row.body);if(!link)return;
  const texts:string[]=[];
  for(const hash of link.texts){
   const text=this.db.prepare('SELECT body FROM texts WHERE hash = ?').get(hash) as {body:Uint8Array}|undefined,body=text&&this.cipher.openBytes(text.body);
   if(!body)return;
   texts.push(gunzipSync(body).toString());
  }
  return {value:link.value,texts};
 }
 private measure(){this.bytes=(this.db.prepare('SELECT (SELECT COALESCE(SUM(LENGTH(body)),0) FROM links) + (SELECT COALESCE(SUM(LENGTH(body)),0) FROM texts) AS n').get() as {n:number}).n;}
 private drop(until:number){for(const table of ['links','texts'])this.db.prepare(`DELETE FROM ${table} WHERE expires <= ?`).run(until);this.measure();}
 /** Expired rows go every 10 minutes; over the limit, the oldest tenth of the links until it fits. */
 private sweep(){
  this.nextSweep=Date.now()+600000;this.drop(Date.now());
  while(this.bytes>this.maxBytes){
   const oldest=this.db.prepare('SELECT expires FROM links ORDER BY expires LIMIT 1 OFFSET (SELECT COUNT(*)/10 FROM links)').get() as {expires:number}|undefined;
   if(!oldest)break;
   console.warn(JSON.stringify({event:'selection_links_full',bytes:this.bytes,droppedUntil:new Date(oldest.expires-SELECTION_TTL_MS).toISOString()}));
   this.drop(oldest.expires);
  }
 }
}
