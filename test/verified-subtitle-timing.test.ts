import {expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';import {tmpdir} from 'node:os';
import {VerifiedSubtitleTiming} from '../src/verified-subtitle-timing.js';
import {loadConfig} from '../src/config.js';
import {runPipeline} from '../src/pipeline.js';
import {parseCueIntervals} from '../src/verify/groups.js';
import type {Verification} from '../src/types.js';
const config={...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example',AUTO_SHIFT:'true'}),resultLocale:'en' as const,resultFormat:'{source} · {sync} · {percent}'};
const extras={videoHash:'0123456789abcdef',filename:'Episode.S01E01.WEB-DL.mkv'};
const good:Verification={ok:true,status:200,timingAnchored:true,timingSource:'embedded',agreement:.99,runnerUp:.1,offset:0,rate:1,differentCut:false,groupConsistent:true,maxMovement:0};
it('persists only successful timing evidence for matching subtitle bytes, hash, and cleanup settings',()=>{
 const dir=mkdtempSync(join(tmpdir(),'verified-subtitles-'));
 try{const cache=new VerifiedSubtitleTiming(dir);cache.remember('body',extras,config,good,true);
 const reopened=new VerifiedSubtitleTiming(dir);expect(reopened.get('body',extras,config)).toEqual(good);
 expect(reopened.get('changed',extras,config)).toBeUndefined();expect(reopened.get('body',{...extras,videoHash:'fedcba9876543210'},config)).toBeUndefined();
 expect(reopened.get('body',{filename:extras.filename},config)).toBeUndefined();expect(reopened.get('body',extras,{...config,removeCredits:!config.removeCredits})).toBeUndefined();
 reopened.remember('other',extras,config,{...good,groupConsistent:false},true);expect(reopened.get('other',extras,config)).toBeUndefined();
 reopened.remember('body',extras,config,{...good,differentCut:true},true);expect(reopened.get('body',extras,config)).toBeUndefined();
 }finally{rmSync(dir,{recursive:true,force:true});}
});
it('never stores timing measured against an untrusted (non-TorBox) reference, nor hash/release-only evidence',()=>{
 const dir=mkdtempSync(join(tmpdir(),'verified-subtitles-'));
 try{const cache=new VerifiedSubtitleTiming(dir);
 cache.remember('body',extras,config,good,false);expect(cache.get('body',extras,config)).toBeUndefined();
 cache.remember('body',extras,config,{...good,timingSource:'hash'},true);expect(cache.get('body',extras,config)).toBeUndefined();
 }finally{rmSync(dir,{recursive:true,force:true});}
});
it('verifies a local AI translation, reuses its hash-bound confirmation, and distrusts filename alone',async()=>{
 let seed=91,t=5;const stamp=(t:number)=>{const ms=Math.round(t*1000);return `${String(Math.floor(ms/3600000)).padStart(2,'0')}:${String(Math.floor(ms/60000)%60).padStart(2,'0')}:${String(Math.floor(ms/1000)%60).padStart(2,'0')},${String(ms%1000).padStart(3,'0')}`;};
 const body=Array.from({length:120},(_,i)=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;t+=3+seed/2**32*9;return `${i+1}\n${stamp(t)} --> ${stamp(t+2)}\nمرحبا بالعالم ${i}\n`;}).join('\n');
 const cues=parseCueIntervals(body),reference={timeline:cues.map(c=>c.start),cues,source:'embedded' as const,method:'mkv-index' as const,bytesRead:0};
 const raw={id:'ai',title:'Wyzie AI',upstream:'Wyzie AI',wyzieAiCached:true,url:'https://cached.invalid/ai.srt',lang:'ar',machineTranslated:true};
 const localSubtitles=new Map([[raw.url,body]]),cache=new VerifiedSubtitleTiming();let checked:Verification|undefined;
 const first=await runPipeline([raw],extras,config,{timingReference:reference,localSubtitles,onPreparedSubtitle:()=>{},onSelection:file=>{checked=file.verification;cache.remember(body,extras,config,checked,true);return undefined;}});
 expect(first.stats.timingReady).toBe(1);expect(first.subtitles[0]?.label).toContain('in sync');expect(first.subtitles[0]?.label).toContain('Wyzie AI · 🟢 in sync');expect(checked?.timingSource).toBe('embedded');
 const remembered=cache.get(body,extras,config)!;expect(remembered).toBeDefined();
 const replay=await runPipeline([raw],extras,config,{localSubtitles,verifiedTimings:new Map([[raw.url,remembered]])});expect(replay.stats.timingReady).toBe(1);
 const unknown=await runPipeline([raw],{filename:extras.filename},config,{localSubtitles});expect(unknown.stats.timingReady).toBe(0);expect(unknown.subtitles[0]?.label).toContain('unconfirmed');
 const mismatch=await runPipeline([raw],extras,config,{localSubtitles,verifiedTimings:new Map([[raw.url,remembered]]),timingReference:{...reference,timeline:reference.timeline.map((n,i)=>n+i*3),cues:undefined}});expect(mismatch.stats.timingReady).toBe(0);
});
