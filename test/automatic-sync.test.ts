import {mockNetwork} from './mock-network.js';
import {createHash} from 'node:crypto';
import {afterEach,it,expect,vi} from 'vitest';
import {AutomaticSyncPublisher} from '../src/automatic-sync.js';
import {SharedSyncLibrary} from '../src/shared-sync.js';
import {runPipeline} from '../src/pipeline.js';
import {loadConfig} from '../src/config.js';
import { sharedSyncBody,rewriteSubtitle,parseShiftPath} from '../src/shift/route.js';
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});
const target={owner:'install-1',mediaId:'tt123:1:1',mediaType:'series' as const,videoHash:'1234567890abcdef',release:'Example.S01E01.2160p.WEB-DL.mkv',agreement:1,corrected:true};
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
const body='1\n00:00:10,000 --> 00:00:12,000\nحوار عربي\n';
it('publishes only registered successful repairs, deduplicates them and groups episodes',()=>{
 const library=new SharedSyncLibrary(),publisher=new AutomaticSyncPublisher(library);
 expect(publisher.complete('/unregistered',body)).toBe(0);
 publisher.prepare('/repair',target,digest(body));expect(library.latest('series')).toEqual([]);
 // One install's repair waits for a second install before anyone else gets it (forgeable video hash).
 expect(publisher.complete('/repair',body)).toBe(1);expect(library.latest('series')).toEqual([]);
 publisher.prepare('/repair',{...target,owner:'install-2'},digest(body));expect(publisher.complete('/repair',body)).toBe(1);expect(library.latest('series')).toHaveLength(1);
 expect(publisher.complete('/repair',body)).toBe(0);
 publisher.prepare('/repair',target,digest(body));publisher.complete('/repair',body);expect(library.revision()).toBe(1);
 for(const owner of ['install-1','install-2']){publisher.prepare('/other',{...target,owner,mediaId:'tt123:1:2'},digest(body));publisher.complete('/other',body);}expect(library.latest('series')[0]?.versionCount).toBe(2);
});
it('expires unpublished repair registrations and skips non-Arabic output',()=>{
 vi.useFakeTimers();const library=new SharedSyncLibrary(),publisher=new AutomaticSyncPublisher(library);publisher.prepare('/repair',target,digest(body));
 expect(publisher.complete('/repair','1\n00:00:01,000 --> 00:00:02,000\nHello')).toBe(0);
 vi.advanceTimersByTime(2*3600000+1);expect(publisher.complete('/repair',body)).toBe(0);expect(library.latest('series')).toEqual([]);
});
it('registers only safe corrections measured against exact embedded video timing',async()=>{
 const clock=(s:number)=>`${String(Math.floor(s/3600)).padStart(2,'0')}:${String(Math.floor(s/60)%60).padStart(2,'0')}:${String(s%60).padStart(2,'0')},000`;
 let time=20,seed=7;const timeline=Array.from({length:80},()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;time+=2+seed%17;return time;});
 const source=(offset:number)=>timeline.map((s,i)=>`${i+1}\n${clock(s+offset)} --> ${clock(s+offset+1)}\nحوار عربي ${i}`).join('\n\n');
 const config={...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example',AUTO_SHIFT:'true',VERIFY:'true'}),fixOverlaps:false};
 const library=new SharedSyncLibrary(),publisher=new AutomaticSyncPublisher(library),register=vi.fn(({url,agreement,bodyHash}:{url:string;agreement:number;bodyHash:string})=>publisher.prepare(new URL(url).pathname,{...target,agreement},bodyHash));
 mockNetwork(async()=>new Response(source(3)));
 const reference={timeline,source:'embedded' as const,method:'mkv-index' as const,bytesRead:131072};
 const result=await runPipeline([{id:'provider',lang:'ara',url:'https://cdn.example/source.srt',origin:'first-party' as const}],{videoHash:target.videoHash},config,{timingReference:reference,onAutomaticSync:register});
 expect(register).toHaveBeenCalledTimes(1);expect(library.latest('series')).toEqual([]);
 const path=new URL(result.subtitles[0]!.url).pathname,shift=parseShiftPath(path)!;
 publisher.complete(path,sharedSyncBody(source(3),shift));expect(library.forMedia(target.mediaId)).toEqual([]);
 const first=register.mock.calls[0]![0];publisher.prepare(path,{...target,owner:'install-2',agreement:first.agreement},first.bodyHash);publisher.complete(path,sharedSyncBody(source(3),shift));
 expect(library.get(library.forMedia(target.mediaId)[0]!.id)?.body).toContain(clock(timeline[0]!));
 register.mockClear();await runPipeline([{id:'provider',lang:'ara',url:'https://cdn.example/source.srt',origin:'first-party' as const}],{},config,{timingReference:reference,onAutomaticSync:register});expect(register).not.toHaveBeenCalled();
 mockNetwork(async()=>new Response(source(0)));await runPipeline([{id:'provider',lang:'ara',url:'https://cdn.example/source.srt',origin:'first-party' as const}],{videoHash:target.videoHash},config,{timingReference:reference,onAutomaticSync:register});expect(register).not.toHaveBeenCalled();
 mockNetwork(async()=>new Response(source(3)));await runPipeline([{id:'provider',lang:'ara',url:'https://cdn.example/source.srt',origin:'first-party' as const}],{videoHash:target.videoHash},config,{onAutomaticSync:register});expect(register).not.toHaveBeenCalled();
});

it('does not publish provider bytes that changed after verification',()=>{
 const library=new SharedSyncLibrary(),publisher=new AutomaticSyncPublisher(library);publisher.prepare('/repair',target,digest(body));
 expect(publisher.complete('/repair',body.replace('00:00:10','00:00:40'))).toBe(0);expect(library.latest('series')).toEqual([]);
 expect(publisher.complete('/repair',body)).toBe(1);
});
