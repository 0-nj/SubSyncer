import {randomBytes} from 'node:crypto';
import {PrivateRecords} from './private-records.js';

const TTL=7*86400000;
interface SyncRecord {
 owner:string;createdAt:number;status:'running'|'completed'|'failed';
 mediaId?:string;mediaType?:'movie'|'series';error?:string;
 result?:{body?:string;sharedId?:string;corrected:boolean;cacheHit:boolean;offset:number;rate:number};
}
/** Encrypted on disk, decrypted once at startup: reads never scan every user's files. */
class IndexedRecords<T> {
 private rows=new Map<string,T>();
 constructor(private store:PrivateRecords<T>){for(const {id,value} of store.list())this.rows.set(id,value);}
 get(id:string){return this.rows.get(id);}
 put(id:string,value:T){this.store.put(id,value);this.rows.set(id,value);}
 delete(id:string){this.store.delete(id);this.rows.delete(id);}
 list(){return [...this.rows].map(([id,value])=>({id,value}));}
}
/** History persists metadata and saved-library references; temporary downloads stay in memory. */
export class SyncActivity {
 private records:IndexedRecords<SyncRecord>;
 private lastClean=0;
 private bodies=new Map<string,string>();
 constructor(dir?:string,private shared?:(id:string)=>string|undefined){this.records=new IndexedRecords(new PrivateRecords(dir));this.clean();for(const {id,value} of this.records.list()){
  if(value.result?.body){this.bodies.set(id,value.result.body);this.records.put(id,{...value,result:{...value.result,body:undefined}});}
  if(value.status==='running')this.records.put(id,{...value,status:'failed',error:'Sync interrupted. Open this title and try again.'});
 }}
 private clean(){if(Date.now()-this.lastClean<60000)return;this.lastClean=Date.now();for(const {id,value} of this.records.list())if(value.createdAt<Date.now()-TTL)this.records.delete(id);}
 start(owner:string,mediaId?:string,mediaType?:'movie'|'series'){
  this.clean();const id=randomBytes(24).toString('base64url');
  const previous=this.records.list().filter(row=>row.value.owner===owner).sort((a,b)=>b.value.createdAt-a.value.createdAt);
  for(const row of previous.slice(99))if(row.value.status!=='running')this.records.delete(row.id);
  this.records.put(id,{owner,createdAt:Date.now(),status:'running',mediaId,mediaType});return id;
 }
 complete(id:string,result:NonNullable<SyncRecord['result']>){const record=this.records.get(id);if(record){if(result.body&&!result.sharedId)this.bodies.set(id,result.body);let bytes=0;for(const [key,body]of [...this.bodies].reverse()){bytes+=Buffer.byteLength(body);if(bytes>32_000_000)this.bodies.delete(key);}this.records.put(id,{...record,status:'completed',result:{...result,body:undefined}});}}
 fail(id:string){const record=this.records.get(id);if(record)this.records.put(id,{...record,status:'failed',error:'Could not sync this subtitle. Check the video link and subtitle version, then try again.'});}
 adminRows(){this.clean();return this.records.list().map(({id,value})=>({id,value:{...value,...(value.result?{result:{...value.result,body:this.download(value.owner,id)}}:{})}}));}
 adminRemove(id:string){if(!/^[\w-]{32}$/.test(id))return;const row=this.records.get(id);if(!row)return;const body=this.download(row.owner,id);if(body===undefined)return;this.bodies.delete(id);this.records.put(id,{...row,result:undefined,error:'Cached SRT removed by administrator'});return body;}
 download(owner:string,id:string){if(!/^[\w-]{32}$/.test(id))return;const record=this.records.get(id);if(record?.owner!==owner||record.createdAt<Date.now()-TTL)return;return record.result?.sharedId?this.shared?.(record.result.sharedId):this.bodies.get(id);}
 items(owner:string){this.clean();return this.records.list().filter(row=>row.value.owner===owner).map(({id,value})=>({id,kind:'sync' as const,createdAt:value.createdAt,status:value.status,mediaId:value.mediaId,mediaType:value.mediaType,error:value.error,...(value.result?{corrected:value.result.corrected,cacheHit:value.result.cacheHit,offset:value.result.offset,rate:value.result.rate,...(this.download(owner,id)!==undefined?{downloadUrl:'/u/'+owner+'/api/subtitles/synced?id='+id}:{})}:{})}));}
}
