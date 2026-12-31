import {DatabaseSync} from 'node:sqlite';
import {mkdirSync, chmodSync} from 'node:fs';
import {join} from 'node:path';

const opened=new Set<DatabaseSync>();
/** Small SQLite page cache; indexes live on disk rather than in application maps. */
// NORMAL, not FULL: with a write-ahead log the database stays intact either way (a power cut may lose the last saves), but
// FULL waits for the disk on every save, on the one thread that answers players: 37 s on a busy disk, prod 2026-12-31.
export function storageIndex(dir:string,name:string):DatabaseSync {
  mkdirSync(dir,{recursive:true,mode:0o700});
  const file=join(dir,name+'.sqlite'),db=new DatabaseSync(file);
  chmodSync(file,0o600);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000; PRAGMA cache_size=-1024; PRAGMA temp_store=FILE;');
  opened.add(db);
  return db;
}
/** On shutdown: close every index, which also folds its write-ahead log back into the database file. */
export function closeStorageIndexes():void {
  for(const db of opened)try{db.close();}catch{}
  opened.clear();
}
