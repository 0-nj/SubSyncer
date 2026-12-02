import {mockNetwork} from './mock-network.js';
import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WorkLimiter} from '../src/work-limit.js';
import {searchTimeoutMs} from '../src/search-readiness.js';
import {videoTimingDeadline,playbackWorkDeadline,PLAYBACK_SHARED_FALLBACK_RESERVE_MS} from '../src/playback-budget.js';
import {translateBatch} from '../src/ai/provider.js';
import {ExternalTimingService} from '../src/external-timing.js';
import {inspectContent} from '../src/verify/fetch.js';
import {loadConfig} from '../src/config.js';
import {ProviderHub} from '../src/providers.js';
import {fetchUpstreams} from '../src/upstream/fetch.js';
const dirs:string[]=[];
afterEach(()=>{vi.useRealTimers();vi.unstubAllEnvs();vi.unstubAllGlobals();for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});
function directory(){const dir=mkdtempSync(join(tmpdir(),'subsyncer-timeouts-'));dirs.push(dir);return dir;}
it('keeps a shorter stage deadline when the administrator allows longer searches',()=>{
 const dir=directory();writeFileSync(join(dir,'settings.json'),JSON.stringify({searchTimeoutMs:20000}));vi.stubEnv('ADMIN_STATE_DIR',dir);
 expect(searchTimeoutMs(8000)).toBe(8000);expect(searchTimeoutMs(15000)).toBe(15000);expect(searchTimeoutMs()).toBe(20000);
});
it('honors a lower operator search ceiling',()=>{
 const dir=directory();writeFileSync(join(dir,'settings.json'),JSON.stringify({searchTimeoutMs:5000}));vi.stubEnv('ADMIN_STATE_DIR',dir);
 expect(searchTimeoutMs(15000)).toBe(5000);
});
it('removes expired queued work and preserves capacity and FIFO order for live requests',async()=>{
 vi.useFakeTimers();const gate=new WorkLimiter(1,1);let release!:()=>void;
 const active=gate.run(()=>new Promise<void>(resolve=>release=resolve));const expired=vi.fn(async()=>1);
 const rejected=expect(gate.run(expired,{deadline:Date.now()+50})).rejects.toThrow('Work deadline exceeded');
 await vi.advanceTimersByTimeAsync(51);await rejected;expect(expired).not.toHaveBeenCalled();
 const live=gate.run(async()=>2,{deadline:Date.now()+1000});release();await active;expect(await live).toBe(2);expect(await gate.run(async()=>3)).toBe(3);
});
it('releases an admission slot if its deadline expires before queued work starts',async()=>{
 vi.useFakeTimers();const gate=new WorkLimiter(1,2);let release!:()=>void;const start=Date.now();
 const active=gate.run(()=>new Promise<void>(resolve=>release=resolve));const work=vi.fn(async()=>1);
 const rejected=expect(gate.run(work,{deadline:start+50})).rejects.toThrow('Work deadline exceeded');
 const live=gate.run(async()=>2);vi.setSystemTime(start+60);release();await active;await rejected;
 expect(work).not.toHaveBeenCalled();expect(await live).toBe(2);expect(await gate.run(async()=>3)).toBe(3);
});
it('allows a slow video reference more time when remaining alternatives can be checked on selection',()=>{
 expect(videoTimingDeadline(24000,12,1000,true)).toBe(16500);
 expect(videoTimingDeadline(24000,8,1000,true)).toBe(16500);
 expect(videoTimingDeadline(24000,12,23000,true)).toBe(23000);
});
it('reserves shared Wyzie time inside the existing playback response budget',()=>{
 const now=1000,responseDeadline=now+24000;
 expect(playbackWorkDeadline(responseDeadline,true,now)).toBe(responseDeadline-PLAYBACK_SHARED_FALLBACK_RESERVE_MS);
 expect(playbackWorkDeadline(responseDeadline,false,now)).toBe(responseDeadline);
 expect(playbackWorkDeadline(responseDeadline,true,responseDeadline+1)).toBe(responseDeadline+1);
});
it('ends AI key failover at the shared job deadline instead of starting another billed attempt',async()=>{
 vi.useFakeTimers();const network=vi.fn<typeof fetch>(async(_url,init)=>new Promise<Response>((_resolve,reject)=>init!.signal!.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true})));
 const task=translateBatch([{id:1,start:0,end:1,text:'Hello'}],{provider:'gemini',apiKey:'first',apiKeys:['first','second'],model:'test-model',targetLanguage:'ar',sourceLanguage:'auto'},{fetch:network,deadlineAt:Date.now()+250});
 const rejected=expect(task).rejects.toThrow('job timed out');await vi.advanceTimersByTimeAsync(251);await rejected;expect(network).toHaveBeenCalledTimes(1);
});
it('can validate an English timing reference after a source search takes more than 4.5 seconds',async()=>{
 const dir=directory();vi.useFakeTimers();
 const body=Array.from({length:70},(_,i)=>`${i+1}\n00:${String(Math.floor((i*5+10)/60)).padStart(2,'0')}:${String((i*5+10)%60).padStart(2,'0')},000 --> 00:${String(Math.floor((i*5+12)/60)).padStart(2,'0')}:${String((i*5+12)%60).padStart(2,'0')},000\nDialogue ${i}`).join('\n\n');
 const service=new ExternalTimingService(dir),row={id:'en',lang:'en',url:'https://cdn.example/ref.srt',moviehash:true,origin:'first-party' as const};
 const task=service.prepare('owner',loadConfig({PUBLIC_MODE:'true',AUTO_SHIFT:'true'}),{videoHash:'0123456789abcdef'},'movie','tt123',undefined,async()=>{await new Promise(r=>setTimeout(r,6500));return [row];},async()=>inspectContent(Buffer.from(body)));
 await vi.advanceTimersByTimeAsync(6501);expect((await task)?.source).toBe('hash');
});
it('retains a completed direct provider at the absolute deadline when another provider stalls',async()=>{
 vi.useFakeTimers();const hub=new ProviderHub((async url=>String(url).includes('api.subdl.com')?new Promise(()=>{}):Response.json([{id:'fast',language:'ar',url:'https://cdn.example/fast.srt'}])) as typeof fetch);
 const config={...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),subdlApiKey:'private-key',wyzieApiKey:'private-key',searchDeadlineMs:20000,playbackDeadlineAt:Date.now()+24000,searchDeadlineAt:Date.now()+6000};
 const task=hub.search(config,'movie','tt987654321');await vi.advanceTimersByTimeAsync(6001);
 const result=await task;expect(result.subtitles).toHaveLength(1);expect(result.providers).toContainEqual({name:'SubDL',status:'loading',latencyMs:undefined});
});
it('retains completed upstream rows at a source-search deadline despite a stalled addon',async()=>{
 vi.useFakeTimers();mockNetwork(async(url:string)=>url.includes('stalled-source')?new Promise(()=>{}):Response.json({subtitles:[{id:'fast',lang:'en',url:'https://cdn.example/fast.srt'}]}));
 const task=fetchUpstreams(['https://fast-source.example','https://stalled-source.example'],'/subtitles/movie/tt987654321.json',20000,Date.now()+24000,Date.now()+6000);
 await vi.advanceTimersByTimeAsync(6001);const result=await task;expect(result.subtitles).toHaveLength(1);expect(result.failed).toHaveLength(1);
});
