import {beforeEach,expect,it} from 'vitest';
import {findVideoFiles,clearPlayedRows} from '../src/video-sync/sources.js';
import {loadConfig} from '../src/config.js';

// AIOStreams answers differ between identical queries: the played file's library row was there 1 time in 3 (2026-12-05).
const name='The Rainmaker S01E10 2160p AMZN WEB-DL DDP5 1 H 265-NTb';
const link=(n:number)=>`https://aio.example/api/v1/debrid/playback/cfg${n}/part/part/part/${n}.mkv`;
const row=(n:number,filename:string,videoSize:number,library=false)=>({name:'⚡',url:link(n),behaviorHints:{filename,videoSize},streamData:{type:'usenet',service:{id:'aiostreams',cached:true},library}});
const answers=(...lists:unknown[][])=>{let i=0;return (async(url:string|URL|Request)=>{
 if(String(url).endsWith('/manifest.json'))return new Response(JSON.stringify({id:'com.aiostreams.viren070.00000000-aaa'}));
 return new Response(JSON.stringify({streams:lists[Math.min(i++,lists.length-1)]}));}) as typeof fetch;};
const config={...loadConfig({PUBLIC_MODE:'true'}),streamAddons:['https://aio.example/stremio/a/b/manifest.json']};
const hint={filename:name,videoSize:5_470_877_654};
const opts={skipImmediateRefresh:true,aioRetryMs:0};
beforeEach(()=>clearPlayedRows());

it('keeps the played library row when a later answer leaves it out',async()=>{
 const lib=row(5,name+'.mkv',5_045_994_481,true);
 expect(await findVideoFiles(config,hint,'series','tt6151526:1:10',{...opts,fetch:answers([lib])})).toEqual([expect.objectContaining({url:link(5)})]);
 // Next answers: only other releases, twice (first try and retry).
 const later=answers([row(7,'The.Rainmaker.S01E10.2160p.AMZN.WEB-DL.DDP5.1.H.265-FLUX',5_392_114_077)]);
 expect(await findVideoFiles(config,hint,'series','tt6151526:1:10',{...opts,fetch:later})).toEqual([expect.objectContaining({url:link(5),source:'aiostreams-usenet'})]);
});
it('prefers the remembered library row over another post of the same name',async()=>{
 await findVideoFiles(config,hint,'series','tt6151526:1:10',{...opts,fetch:answers([row(5,name+'.mkv',5_045_994_481,true)])});
 const repost=answers([row(8,'The.Rainmaker.S01E10.2160p.AMZN.WEB-DL.DDP5.1.H.265-NTb',5_392_185_379)]);
 expect(await findVideoFiles(config,hint,'series','tt6151526:1:10',{...opts,fetch:repost})).toEqual([expect.objectContaining({url:link(5)})]);
});
it('is kept per episode and per file name',async()=>{
 await findVideoFiles(config,hint,'series','tt6151526:1:10',{...opts,fetch:answers([row(5,name+'.mkv',5_045_994_481,true)])});
 expect(await findVideoFiles(config,hint,'series','tt6151526:1:9',{...opts,fetch:answers([])})).toEqual([]);
 expect(await findVideoFiles(config,{...hint,filename:'Other.File.mkv'},'series','tt6151526:1:10',{...opts,fetch:answers([])})).toEqual([]);
});
