import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync,readdirSync,readFileSync,writeFileSync,utimesSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {TimingCache,VIDEO_REFERENCE_CACHE_POLICY} from '../src/video-sync/cache.js';

const dirs:string[]=[];
const directory=()=>{const dir=mkdtempSync(join(tmpdir(),'reference-cache-'));dirs.push(dir);return dir;};
const key=(n:number)=>n.toString(16).padStart(64,'0');
const valid=(value:unknown):value is string=>typeof value==='string';
const day=86400000;
afterEach(()=>{for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});

it('retains existing references for 365 days from their original save time across restarts',()=>{
 const dir=directory(),file=join(dir,key(1)+'.json'),created=Date.now()-60*day;
 writeFileSync(file,JSON.stringify({version:1,key:key(1),expires:created+30*day,value:'existing reference'}));
 utimesSync(file,new Date(created),new Date(created));
 expect(new TimingCache(dir,valid,VIDEO_REFERENCE_CACHE_POLICY).get(key(1))).toBe('existing reference');
 const expired=Date.now()-366*day;utimesSync(file,new Date(expired),new Date(expired));
 expect(new TimingCache(dir,valid,VIDEO_REFERENCE_CACHE_POLICY).get(key(1))).toBeUndefined();
});

it('writes a one-year expiry and retains it after restart',()=>{
 const dir=directory(),before=Date.now();
 new TimingCache(dir,valid,VIDEO_REFERENCE_CACHE_POLICY).set(key(1),'reference');
 const saved=JSON.parse(readFileSync(join(dir,key(1)+'.json'),'utf8'));
 expect(saved.expires-saved.createdAt).toBe(365*day);
 expect(saved.createdAt).toBeGreaterThanOrEqual(before);
 expect(new TimingCache(dir,valid,VIDEO_REFERENCE_CACHE_POLICY).get(key(1))).toBe('reference');
 expect(VIDEO_REFERENCE_CACHE_POLICY.maxDiskBytes).toBe(5_000_000_000);
 expect(VIDEO_REFERENCE_CACHE_POLICY.maxDiskEntries).toBe(100_000);
 expect(VIDEO_REFERENCE_CACHE_POLICY.pruneIntervalMs).toBe(3600000);
});

it('evicts the oldest saved reference on reaching the byte limit, including its memory copy',async()=>{
 // Pruning runs in the background, at most once per interval; 0 checks on every write here.
 const dir=directory(),cache=new TimingCache(dir,valid,{...VIDEO_REFERENCE_CACHE_POLICY,maxDiskBytes:650,pruneIntervalMs:0});
 cache.set(key(1),'a'.repeat(100));await cache.settled();
 const old=new Date(Date.now()-day);utimesSync(join(dir,key(1)+'.json'),old,old);
 cache.set(key(2),'b'.repeat(100));await cache.settled();
 expect(cache.get(key(1))).toBe('a'.repeat(100)); // Reading does not refresh save age.
 cache.set(key(3),'c'.repeat(100));await cache.settled();
 expect(cache.get(key(1))).toBeUndefined();
 expect(cache.get(key(2))).toBe('b'.repeat(100));
 expect(cache.get(key(3))).toBe('c'.repeat(100));
 expect(readdirSync(dir)).toHaveLength(2);
});

it('keeps the default thirty-day policy for other timing caches',()=>{
 const dir=directory();new TimingCache(dir,valid).set(key(1),'alignment');
 const saved=JSON.parse(readFileSync(join(dir,key(1)+'.json'),'utf8'));
 expect(saved.expires-saved.createdAt).toBe(30*day);
});
