import {mockNetwork} from './mock-network.js';
import {afterEach,it,expect,vi} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {SharedSyncLibrary,type SharedSyncInput} from '../src/shared-sync.js';
import {loadConfig} from '../src/config.js';
import {runPipeline} from '../src/pipeline.js';
import {PrivateRecords} from '../src/private-records.js';
const dirs:string[]=[];afterEach(async()=>{vi.unstubAllGlobals();await Promise.all(dirs.splice(0).map(d=>rm(d,{recursive:true,force:true})));});
const body='1\n00:00:50,000 --> 00:00:52,000\nحوار تجريبي\n';
const config=()=>loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example',VERIFY:'false'});
const input={mediaId:'tt123:1:1',mediaType:'series' as const,videoHash:'1234567890abcdef',release:'Show.S01E01.2160p.WEB-DL.mkv',body,agreement:1,corrected:true};
// Two different installs publish the same file, so it is shared (one install alone leaves it pending).
const share=(library:SharedSyncLibrary,value:Omit<SharedSyncInput,'owner'>)=>{library.publish({...value,owner:'install-1'});return library.publish({...value,owner:'install-2'});};
it('persists and deduplicates public syncs independently of personal history',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'subsyncer-shared-sync-'));dirs.push(dir);const library=new SharedSyncLibrary(dir),first=share(library,input)!;
 expect(share(library,input)!.id).toBe(first.id);expect(library.revision()).toBe(1);
 const restored=new SharedSyncLibrary(dir);expect(restored.get(first.id)).toEqual(first);
 expect(restored.shared(config(),{id:input.mediaId,type:'series'},input.videoHash).subtitles).toHaveLength(1);
 expect(restored.shared(config(),{id:input.mediaId,type:'series'},'abcdef1234567890').subtitles).toEqual([]);
 expect(restored.shared(config(),{id:'tt123:1:2',type:'series'},input.videoHash).subtitles).toEqual([]);
 expect(restored.shared(config(),{id:input.mediaId,type:'series'}).subtitles).toEqual([]);
 expect(JSON.stringify(first)).not.toMatch(/owner|streamUrl|apiKey/);
});
it('groups episodes into one latest series card and keeps movies separate',()=>{
 const library=new SharedSyncLibrary();share(library,input);share(library,{...input,mediaId:'tt123:1:2'});share(library,{...input,mediaId:'tt456',mediaType:'movie'});
 expect(library.latest('series')).toHaveLength(1);expect(library.latest('series')[0]?.versionCount).toBe(2);expect(library.latest('movie')[0]?.mediaId).toBe('tt456');
});
it('keeps machine translations uploaded as ordinary subtitles out of the library',()=>{
 const library=new SharedSyncLibrary(),lines=['القرف المقدس','أنا لا أعطي القرف','ط ط ط','حوار تجريبي'];
 const machine=lines.map((text,i)=>`${i+1}\n00:00:${50+i},000 --> 00:00:${50+i},900\n${text}\n`).join('\n');
 expect(share(library,{...input,body:machine})).toBeUndefined();expect(library.all()).toEqual([]);
 expect(share(library,input)?.body).toBe(body);
});
it('rejects unverified data before publication and never exposes malformed IDs',()=>{
 const library=new SharedSyncLibrary();for(const changes of [{videoHash:'bad'},{agreement:.3},{mediaId:'tt123:1:2/../x'},{body:'not subtitles'}])expect(()=>share(library,{...input,...changes})).toThrow();expect(library.get('../../secret')).toBeUndefined();
});
it('ranks exact-video SubSyncer Sync with ordinary subtitles and preserves verified timing without remote reads',async()=>{
 const library=new SharedSyncLibrary();share(library,input);const shared=library.shared(config(),{id:input.mediaId,type:'series'},input.videoHash);
 const network=vi.fn(async()=>{throw Error('No remote download needed');});mockNetwork(network);
 const result=await runPipeline([...shared.subtitles,{id:'native',lang:'ara',url:'https://cdn.example/native.srt',releaseName:input.release}],{videoHash:input.videoHash},{...config(),verify:false,maxResults:1,resultLocale:'en'},{localSubtitles:shared.localSubtitles,season:1,episode:1});
 expect(result.subtitles).toHaveLength(1);expect(result.subtitles[0]!.label).toContain('SubSyncer Sync');expect(result.subtitles[0]!.label).toContain('sync fixed');expect(result.subtitles[0]!.label).not.toContain('%');expect(network).not.toHaveBeenCalled();
});
it('keeps separate hashes at the same resolution and accepts SD and unknown quality',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'subsyncer-hash-slots-'));dirs.push(dir);const library=new SharedSyncLibrary(dir);
 const original=share(library,input)!;
 const second=share(library,{...input,videoHash:'abcdef1234567890',body:body.replace('تجريبي','جديد')})!;
 expect(library.forMedia(input.mediaId)).toHaveLength(2);expect(library.get(original.id)?.body).toBe(body);
 const low=share(library,{...input,videoHash:'0000000000000001',release:'Show.S01E01.720p.WEB-DL.mkv'})!;
 const unknown=share(library,{...input,videoHash:'0000000000000002',release:'Old.Show.S01E01.DVDRip.mkv'})!;
 expect(low.quality).toBe('720p');expect(unknown.quality).toBe('unknown');expect(unknown.sourceQuality).toBe('DVDRip');
 expect(library.shared(config(),{id:input.mediaId,type:'series'},input.videoHash).subtitles).toHaveLength(1);
 const restored=new SharedSyncLibrary(dir);expect(restored.all()).toHaveLength(4);expect(restored.get(original.id)).toBeDefined();expect(restored.get(second.id)).toBeDefined();
 expect(share(restored,input)?.id).toBe(original.id);
});
it('rejects in-sync files and removes legacy entries without evidence of a correction',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'subsyncer-corrected-only-'));dirs.push(dir);const library=new SharedSyncLibrary(dir);
 expect(share(library,{...input,corrected:false})).toBeUndefined();expect(library.all()).toEqual([]);
 const corrected=share(library,input)!;
 const legacy={...corrected,id:'f'.repeat(64),mediaId:'tt999:1:1',corrected:undefined};new PrivateRecords(dir).put(legacy.id,legacy);
 const restored=new SharedSyncLibrary(dir);expect(restored.all()).toHaveLength(1);expect(restored.get(corrected.id)?.corrected).toBe(true);expect(new PrivateRecords(dir).get(legacy.id)).toBeUndefined();
});
it('prefers exact hashes, then ranks matching sources across resolutions without inheriting confirmation',async()=>{
 const library=new SharedSyncLibrary(),target={videoHash:'0000000000000010',filename:'Show.S01E01.1080p.BluRay-GROUP.mkv'};
 share(library,{...input,release:'Show.S01E01.2160p.BluRay-GROUP.mkv'});
 share(library,{...input,videoHash:'0000000000000001',release:'Show.S01E01.1080p.WEB-DL-OTHER.mkv'});
 const fallback=await library.candidates(config(),{id:input.mediaId,type:'series'},target);
 expect(fallback.subtitles).toHaveLength(2);expect(fallback.subtitles[0]?.releaseName).toContain('BluRay');
 expect(fallback.subtitles.every(r=>r.syncFallback===true&&r.syncCorrected===false&&!r.moviehash)).toBe(true);
 const exact=await library.candidates(config(),{id:input.mediaId,type:'series'},{...target,videoHash:input.videoHash});expect(exact.subtitles).toHaveLength(1);expect(exact.subtitles[0]?.syncCorrected).toBe(true);
 expect((await library.candidates(config(),{id:'tt123:1:2',type:'series'},target)).subtitles).toHaveLength(0);
});
it('requires current-video evidence before reusing a different hash and can save a verified cross-resolution binding',async()=>{
 const library=new SharedSyncLibrary();let seed=7,t=5;
 const stamp=(n:number)=>{const m=Math.round(n*1000);return `${String(Math.floor(m/3600000)).padStart(2,'0')}:${String(Math.floor(m/60000)%60).padStart(2,'0')}:${String(Math.floor(m/1000)%60).padStart(2,'0')},${String(m%1000).padStart(3,'0')}`;};
 const content=Array.from({length:120},(_,i)=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;t+=3+seed/2**32*8;return `${i+1}\n${stamp(t)} --> ${stamp(t+2)}\nحوار عربي مختلف ${i}\n`;}).join('\n');
 share(library,{...input,body:content,release:'Show.S01E01.2160p.BluRay-GROUP.mkv'});
 share(library,{...input,videoHash:'0000000000000002',body:content,release:'Show.S01E01.720p.BluRay-GROUP.mkv'});
 const extras={videoHash:'0000000000000010',filename:'Show.S01E01.1080p.BluRay-GROUP.mkv'},settings={...config(),verify:true,autoShift:true,resultLocale:'en' as const};
 const saved=await library.candidates(settings,{id:input.mediaId,type:'series'},extras),publish=vi.fn();
 const uncertain=await runPipeline(saved.subtitles,extras,settings,{localSubtitles:saved.localSubtitles,onAutomaticSync:publish});
 expect(uncertain.stats.timingReady).toBe(0);expect(uncertain.subtitles[0]?.label).not.toContain('sync fixed');expect(publish).not.toHaveBeenCalled();
 const {parseCueIntervals}=await import('../src/verify/groups.js'),cues=parseCueIntervals(content);
 const result=await runPipeline(saved.subtitles,extras,settings,{localSubtitles:saved.localSubtitles,timingReference:{timeline:cues.map(c=>c.start),cues,source:'embedded',method:'mkv-index',bytesRead:0},onAutomaticSync:publish});
 expect(result.stats.timingReady).toBe(1);expect(publish).toHaveBeenCalledTimes(1);
 const corrected=publish.mock.calls[0]![0];share(library,{...input,videoHash:extras.videoHash,release:extras.filename,body:corrected.body,agreement:corrected.agreement});
 expect(library.shared(settings,{id:input.mediaId,type:'series'},extras.videoHash).subtitles).toHaveLength(1);expect(library.forMedia(input.mediaId)).toHaveLength(3);
});
