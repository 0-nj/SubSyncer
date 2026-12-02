import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {sampleTimingTracks} from '../src/video-sync/probe.js';
import type {VideoReader} from '../src/video-sync/range.js';

afterEach(()=>vi.unstubAllEnvs());
it('collects every eligible sampled subtitle stream in shared windows and excludes forced and clear packets',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'sample-tracks-'));
 try{
  const executable=join(dir,'ffprobe.cjs');
  writeFileSync(executable,`#!${process.execPath}
const args=process.argv.slice(2),at=args.indexOf('-read_intervals');
if(at<0)console.log(JSON.stringify({format:{duration:1200},streams:[
 {index:2,codec_name:'mov_text',tags:{language:'eng'},disposition:{forced:0}},
 {index:3,codec_name:'subrip',tags:{language:'rus'},disposition:{forced:0}},
 {index:4,codec_name:'subrip',tags:{title:'Forced'},disposition:{forced:1}}
]}));
else{
 const start=Number(args[at+1].split('%')[0]),packets=[];
 for(let i=0;i<12;i++){
  packets.push({stream_index:2,pts_time:start+.5+i,duration_time:1,size:40});
  packets.push({stream_index:3,pts_time:start+.75+i,duration_time:1,size:50});
  packets.push({stream_index:4,pts_time:start+1+i,duration_time:1,size:50});
 }
 packets.push({stream_index:2,pts_time:start+.1,duration_time:0,size:2});
 console.log(JSON.stringify({packets}));
}
`,{mode:0o700});
  vi.stubEnv('FFPROBE_PATH',executable);
  const tracks=await sampleTimingTracks({read:vi.fn()} as unknown as VideoReader,'https://private.example/video',1_000_000);
  expect(tracks).toHaveLength(2);expect(tracks!.map(t=>t.length)).toEqual([72,72]);
  expect(tracks![0]![0]).toBe(96.5);expect(tracks![1]![0]).toBe(96.75);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('stops after two windows without subtitle packets and caps bytes a background window may read',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'sample-cap-'));
 try{
  const executable=join(dir,'ffprobe.cjs'),calls=join(dir,'calls.log');
  // Like ffprobe on an unindexed mux: a window keeps reading because no subtitle packet ends it.
  writeFileSync(executable,`#!${process.execPath}
const fs=require('fs'),http=require('http'),args=process.argv.slice(2),at=args.indexOf('-read_intervals'),url=args.at(-1);
if(at<0){console.log(JSON.stringify({format:{duration:1000},streams:[{index:2,codec_name:'subrip',tags:{language:'eng'},disposition:{forced:0}}]}));process.exit(0);}
fs.appendFileSync(${JSON.stringify(calls)},'w\\n');
http.get(url,{headers:{Range:'bytes=0-'}},res=>{res.on('data',()=>{});res.on('end',()=>{console.log('{"packets":[]}');process.exit(0);});res.on('error',()=>process.exit(1));res.on('close',()=>{console.log('{"packets":[]}');process.exit(0);});}).on('error',()=>process.exit(1));
`,{mode:0o700});
  vi.stubEnv('FFPROBE_PATH',executable);
  const size=100*1024*1024,read=vi.fn(async(from:number,to:number)=>({bytes:Buffer.alloc(to-from+1),size,url:'https://private.example/video'}));
  // 100 MiB over 1000 s: one 20 s window may read 1.5 × 2 MiB (+ one 256 KiB chunk) before it is stopped.
  const tracks=await sampleTimingTracks({read} as unknown as VideoReader,'https://private.example/video',size,Date.now()+30000,{capWindows:true,probeTimeoutMs:20000});
  expect(tracks).toBeNull();
  const {readFileSync}=await import('node:fs');
  expect(readFileSync(calls,'utf8').trim().split('\n')).toHaveLength(2);
  const bytes=read.mock.calls.reduce((n,[from,to])=>n+to-from+1,0);
  expect(bytes).toBeLessThanOrEqual(2*(3*1024*1024+2*256*1024));
 }finally{rmSync(dir,{recursive:true,force:true});}
});
