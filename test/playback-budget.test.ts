import {mockNetwork} from './mock-network.js';
import { afterEach, expect, it, vi, beforeEach } from 'vitest';
import {SearchBatch,beforeDeadline} from '../src/search-readiness.js';
import {fetchUpstreams} from '../src/upstream/fetch.js';
import {loadConfig} from '../src/config.js';
import {runPipeline} from '../src/pipeline.js';
import {ProviderHub} from '../src/providers.js';
// the new keyless sources would ask these tests' fetch mocks for every title
beforeEach(()=>vi.stubEnv('DISABLED_SOURCES','tsukihime,aninzb,thesubtitledb,moviesubtitles,subtitulamos,altyazidb'));afterEach(()=>vi.unstubAllEnvs());

afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();vi.restoreAllMocks();});
it('returns ready rows after a short grace period and retains late results for retries',async()=>{
 vi.useFakeTimers();let late!:(v:number[])=>void;
 const batch=new SearchBatch([Promise.resolve([1,2,3,4]),new Promise<number[]>(r=>late=r)]);
 const first=batch.ready(parts=>parts.flat().length>=4,Date.now()+7000);
 await vi.advanceTimersByTimeAsync(1201);expect(await first).toEqual([[1,2,3,4]]);
 late([5]);await batch.pending;
 expect(await batch.ready(()=>true,Date.now()+7000)).toEqual([[1,2,3,4],[5]]);
});
it('keeps scarce rows when the search budget expires instead of waiting for stalled sources',async()=>{
 vi.useFakeTimers();const batch=new SearchBatch([Promise.resolve([1]),new Promise<number[]>(()=>{})]);
 const result=batch.ready(parts=>parts.flat().length>=4,Date.now()+7000);
 await vi.advanceTimersByTimeAsync(7000);expect(await result).toEqual([[1]]);
});
it('bounds a stalled stage and preserves its background completion',async()=>{
 vi.useFakeTimers();let finish!:(v:string)=>void;const task=new Promise<string>(r=>finish=r);
 const result=beforeDeadline(task,Date.now()+22000,()=>'deadline');
 await vi.advanceTimersByTimeAsync(22000);expect(await result).toBe('deadline');
 finish('cached');expect(await task).toBe('cached');
});
it('waits within the provider budget, then reuses late upstream rows without searching again',async()=>{
 vi.useFakeTimers();let late!:(v:Response)=>void;
 const rows=(n:number)=>({subtitles:Array.from({length:n},(_,i)=>({id:String(i),url:`https://cdn.example/${n}/${i}.srt`,lang:'ar'}))});
 const network=vi.fn(async(url:string)=>url.includes('slow-budget')?new Promise<Response>(r=>late=r):new Response(JSON.stringify(rows(4))));
 mockNetwork(network);
 const bases=['https://fast-budget.example','https://slow-budget.example'];
 const first=fetchUpstreams(bases,'/subtitles/movie/ttbudget.json',20000,Date.now()+22000);
 await vi.advanceTimersByTimeAsync(9001);expect((await first).subtitles).toHaveLength(4);
 late(new Response(JSON.stringify(rows(2))));await vi.advanceTimersByTimeAsync(1);
 const retry=await fetchUpstreams(bases,'/subtitles/movie/ttbudget.json',20000,Date.now()+22000);
 expect(retry.subtitles).toHaveLength(6);expect(network).toHaveBeenCalledTimes(2);
});
it('retains ready direct providers after the search budget while a slow source warms the cache',async()=>{
 vi.useFakeTimers();let late!:(v:Response)=>void;
 const network=vi.fn(async(url:string)=>url.includes('api.subdl.com')?new Promise<Response>(r=>late=r):new Response(JSON.stringify(Array.from({length:4},(_,i)=>({id:i,language:'ar',url:`https://cdn.example/${i}.srt`}))))) as unknown as typeof fetch;
 const hub=new ProviderHub(network),base={...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),subdlApiKey:'key',wyzieApiKey:'key',maxResults:4,playbackDeadlineAt:Date.now()+22000};
 const first=hub.search(base,'movie','tt1');await vi.advanceTimersByTimeAsync(9001);
 expect((await first).subtitles).toHaveLength(4);expect((await first).providers).toContainEqual({name:'SubDL',status:'loading',latencyMs:undefined});
 late(new Response(JSON.stringify({subtitles:[]})));await vi.advanceTimersByTimeAsync(1);
 expect((await hub.search({...base,playbackDeadlineAt:Date.now()+22000},'movie','tt1')).errors).toEqual([]);
 expect(network).toHaveBeenCalledTimes(2);
});
it('keeps successfully verified rows when another download ignores cancellation',async()=>{
 const srt=Array.from({length:20},(_,i)=>`${i+1}\n00:00:${String(i*2).padStart(2,'0')},000 --> 00:00:${String(i*2+1).padStart(2,'0')},000\nHello there ${i}\n`).join('\n');
 mockNetwork(async(url:string)=>url.includes('stalled')?new Promise(()=>{}):new Response(srt));
 const result=runPipeline([{id:'good',lang:'en',url:'https://cdn.example/good.srt'},{id:'slow',lang:'en',url:'https://cdn.example/stalled.srt'}],{}, {...loadConfig({PUBLIC_MODE:'true',LANG_PREF:'en'}),playbackDeadlineAt:Date.now()+2000});
 expect((await result).subtitles).toHaveLength(1);expect((await result).stats.verified).toBe(1);
});

it('verifies exact-fingerprint matches first and keeps unconfirmed usable results available',async()=>{
 const body=Array.from({length:20},(_,i)=>`${i+1}\n00:00:${String(i*2).padStart(2,'0')},000 --> 00:00:${String(i*2+1).padStart(2,'0')},000\nHello there ${i}\n`).join('\n');
 const network=vi.fn(async(_url:unknown)=>new Response(body));mockNetwork(network);
 const hash='0123456789abcdef';
 const result=await runPipeline([
  ...Array.from({length:8},(_,i)=>({id:'ordinary-'+i,lang:'en',url:`https://cdn.example/${i}.srt`})),
  {id:'exact',lang:'en',url:'https://cdn.example/exact.srt',moviehash:hash,origin:'first-party' as const},
 ],{videoHash:hash},{...loadConfig({PUBLIC_MODE:'true',LANG_PREF:'en'}),maxResults:1,playbackDeadlineAt:Date.now()+22000});
 expect(network.mock.calls[0]?.[0]).toBe('https://cdn.example/exact.srt');
 expect(network).toHaveBeenCalledTimes(4);
 expect(result.subtitles).toHaveLength(1);
 expect(result.subtitles[0]!.id).not.toContain('video timing reference');
});
it('gives sources about three quarters of the playback budget, keeping at least 2 s for checking',async()=>{
 const {playbackSearchDeadline,PLAYBACK_WORK_MS,PLAYBACK_TARGET_MS,PLAYBACK_RESPONSE_MS}=await import('../src/playback-budget.js');
 expect(playbackSearchDeadline(PLAYBACK_WORK_MS,0)).toBe(6375);
 expect(playbackSearchDeadline(4000,0)).toBe(2000);
 expect(playbackSearchDeadline(45000,0)).toBe(9000);
 expect(PLAYBACK_WORK_MS).toBeLessThan(PLAYBACK_TARGET_MS);expect(PLAYBACK_TARGET_MS).toBeLessThan(PLAYBACK_RESPONSE_MS);
});
