import type {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {storageIndex} from './storage-index.js';
import type {PublicSubtitle} from './public-sources.js';

/** A stored list is used as it is for this long; after that it is still answered at once, and refreshed behind it. */
const FRESH_MS=6*3600_000;
/** An empty list is only trusted this long and never answered stale (a new upload must show up on the next request). */
const EMPTY_FRESH_MS=3600_000;
/** A list not refreshed for this long is dropped. */
const KEEP_MS=14*86400_000;
const MAX_LISTS=50_000;
/** Largest stored list (JSON); longer lists are not stored. */
const MAX_LIST_BYTES=512_000;

const isRow=(x:unknown):x is PublicSubtitle=>!!x&&typeof x==='object'&&['id','language','release','url'].every(k=>typeof (x as Record<string,unknown>)[k]==='string');
/** Fresh rows with their own strings. A string cut from a search page keeps the whole page in memory for as long as
 *  the string lives, and each row lives in a download link for hours (prod 2026-12-28). */
const detached=<T>(rows:T[]):T[]=>JSON.parse(JSON.stringify(rows)) as T[];

/**
 * Lists of the keyless sources, kept on disk per source, title and languages. A title searched before is answered
 * from its stored list at once, rows of slow sources included, while a fresh search runs in the background; the
 * list is replaced only by a search that succeeds. Keyed sources are never stored (their rows belong to one install),
 * nor sources whose rows depend on the played file.
 */
export class SearchLibrary {
 private db?:DatabaseSync;
 private running=new Map<string,Promise<PublicSubtitle[]>>();
 private writes=0;
 constructor(dir?:string,private now=()=>Date.now()) {
  if(!dir||process.env.SEARCH_LIBRARY==='0')return;
  try {
   const db=storageIndex(dir,'search-library');
   db.exec('CREATE TABLE IF NOT EXISTS lists(key TEXT PRIMARY KEY, rows TEXT NOT NULL, count INTEGER NOT NULL, saved INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS lists_saved ON lists(saved);');
   this.db=db;
  } catch(error) {console.log(JSON.stringify({event:'search_library_unavailable',error:String((error as Error)?.message??error).slice(0,200)}));}
 }
 get enabled(){return !!this.db;}
 /** The list of `source` for `parts` (type, id, season, episode, languages): stored, or searched with `load`. */
 async list<T extends PublicSubtitle>(source:string,parts:unknown[],load:()=>Promise<T[]>):Promise<T[]> {
  if(!this.db)return detached(await load());
  const key=createHash('sha256').update(JSON.stringify([source,...parts])).digest('hex');
  const stored=this.read(key);
  if(stored){
   const age=this.now()-stored.saved;
   if(age>=0&&age<(stored.rows.length?FRESH_MS:EMPTY_FRESH_MS))return stored.rows as T[];
   if(stored.rows.length&&age<KEEP_MS){
    // Answered now; the background search (one per list at a time) replaces it when it succeeds.
    void this.search(key,load).catch(()=>{});
    return stored.rows as T[];
   }
  }
  return this.search(key,load) as Promise<T[]>;
 }
 private search<T extends PublicSubtitle>(key:string,load:()=>Promise<T[]>):Promise<T[]> {
  const running=this.running.get(key);if(running)return running as Promise<T[]>;
  const task=Promise.resolve().then(load).then(found=>{const rows=detached(found);this.save(key,rows);return rows;}).finally(()=>this.running.delete(key));
  this.running.set(key,task);
  return task;
 }
 private read(key:string):{rows:PublicSubtitle[];saved:number}|undefined {
  try {
   const row=this.db!.prepare('SELECT rows, saved FROM lists WHERE key=?').get(key) as {rows:string;saved:number}|undefined;
   if(!row)return undefined;
   const rows=JSON.parse(row.rows);
   if(!Array.isArray(rows)||!rows.every(isRow)||!Number.isFinite(row.saved))return undefined;
   return {rows,saved:Number(row.saved)};
  } catch {return undefined;}
 }
 private save(key:string,rows:PublicSubtitle[]):void {
  try {
   const list=rows.filter(isRow),json=JSON.stringify(list);
   if(Buffer.byteLength(json)>MAX_LIST_BYTES)return;
   this.db!.prepare('INSERT INTO lists(key, rows, count, saved) VALUES(?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET rows=excluded.rows, count=excluded.count, saved=excluded.saved').run(key,json,list.length,this.now());
   if(++this.writes%256===0)this.prune();
  } catch {/* A list that is not stored is only searched again next time. */}
 }
 private prune():void {
  this.db!.prepare('DELETE FROM lists WHERE saved<?').run(this.now()-KEEP_MS);
  const {n}=this.db!.prepare('SELECT COUNT(*) AS n FROM lists').get() as {n:number};
  if(n>MAX_LISTS)this.db!.prepare('DELETE FROM lists WHERE key IN (SELECT key FROM lists ORDER BY saved LIMIT ?)').run(n-MAX_LISTS);
 }
}
