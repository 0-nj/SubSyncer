import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import type {AddressInfo} from 'node:net';
import type {VideoReader} from './range.js';
import {readIndexedTextSubtitles} from './mkvcues.js';
import {renderAISrt,parseAISubtitles} from '../ai/subtitles.js';
import {canonicalLanguage} from '../languages.js';
import {embeddedLanguage,embeddedTrackRank} from './track-language.js';
import {timingFailure,TimingError} from './diagnostics.js';
import type {EmbeddedTextDiagnostic} from './mkvcues.js';
const run=promisify(execFile);
/** The demuxer receives a random loopback bridge, never a user URL or credential. */
export async function withVideoBridge<T>(reader:Pick<VideoReader,'read'>,raw:string,size:number,work:(url:string)=>Promise<T>):Promise<T>{
 const path='/'+randomBytes(24).toString('hex'),server=createServer(async(req,res)=>{if(req.url!==path||!['GET','HEAD'].includes(req.method||'')){res.writeHead(404).end();return;}const match=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||''),from=match?Number(match[1]):0,to=match?.[2]?Math.min(size-1,Number(match[2])):size-1;if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<0||to<from||from>=size){res.writeHead(416).end();return;}res.writeHead(match?206:200,{'Content-Length':to-from+1,'Accept-Ranges':'bytes',...(match?{'Content-Range':`bytes ${from}-${to}/${size}`}:{})});if(req.method==='HEAD'){res.end();return;}try{for(let pos=from;pos<=to&&!res.destroyed;pos+=128*1024){const data=await reader.read(pos,Math.min(to,pos+128*1024-1),raw);if(!res.write(data.bytes))await new Promise<void>(resolve=>{const done=()=>{res.removeListener('drain',done);res.removeListener('close',done);resolve();};res.once('drain',done);res.once('close',done);});}res.end();}catch{res.destroy();}});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));try{return await work('http://127.0.0.1:'+(server.address() as AddressInfo).port+path);}finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
}
export interface EmbeddedTextOptions {originalLanguage?:string;deadlineAt?:number;minCues?:number;minSpanMs?:number;maxDemuxBytes?:number;onDiagnostic?:(event:EmbeddedTextDiagnostic)=>void;
 /** Read the first `prefixCues` lines on their own and hand them over before the rest of the track is read. */
 prefixCues?:number;onPrefix?:(subtitle:string,language:string)=>void}
export async function embeddedText(reader:Pick<VideoReader,'read'>,raw:string,size:number,settings:EmbeddedTextOptions={}):Promise<{subtitle:string;language:string;name?:string}>{
 const deadline=settings.deadlineAt??Date.now()+45000,minCues=settings.minCues??30,minSpanMs=settings.minSpanMs??120000;
 const remaining=()=>{const time=deadline-Date.now();if(time<=0)throw new TimingError('Embedded subtitle extraction timed out','timeout',true);return Math.max(1,time);};
 remaining();
 const indexedRead=(cueRange?:[number,number])=>readIndexedTextSubtitles(raw,reader,{originalLanguage:settings.originalLanguage,firstUsable:true,...(cueRange?{cueRange}:{}),minCues,minSpanMs,deadlineAt:deadline,onDiagnostic:settings.onDiagnostic}).catch(error=>{
  settings.onDiagnostic?.({stage:'index',code:timingFailure(error).code});
  if(['rate_limited','read_budget','timeout','network_error','range_interrupted'].includes(timingFailure(error).code))throw error;
  return [] as Awaited<ReturnType<typeof readIndexedTextSubtitles>>;
 });
 let indexed;
 const prefix=settings.onPrefix&&settings.prefixCues?settings.prefixCues:0;
 if(prefix){
  // Opening lines first, so translation can start while the rest of the track is read.
  const head=(await indexedRead([0,prefix]))[0];
  if(head&&(head.totalCues??0)>prefix){
   settings.onPrefix!(renderAISrt(head.cues.map((cue,i)=>({id:i+1,start:cue.start,end:cue.end,text:cue.text}))),embeddedLanguage(head.language));
   const rest=(await indexedRead([prefix,Infinity]))[0];
   // The same track must be chosen again; otherwise read the whole track as usual.
   indexed=rest&&rest.language===head.language&&rest.name===head.name&&rest.totalCues===head.totalCues?[{...rest,cues:[...head.cues,...rest.cues]}]:await indexedRead();
  }else indexed=head?[head]:[];
 }else indexed=await indexedRead();
 const track=indexed[0];
 if(track)return{subtitle:renderAISrt(track.cues.map((cue,i)=>({id:i+1,start:cue.start,end:cue.end,text:cue.text}))),language:embeddedLanguage(track.language),name:track.name};
 remaining();
 // Without indexed subtitle packets ffmpeg reads the whole file; fail at once
 // instead of spending the read budget on a video that cannot fit in it.
 if(size>(settings.maxDemuxBytes??32*1024*1024))throw new TimingError('Embedded subtitles are not indexed and the video is too large to read in full','sample_budget',false);
 return withVideoBridge(reader,raw,size,async url=>{
  const input=['-v','error','-protocol_whitelist','http,tcp','-format_whitelist','matroska,webm,mov,mp4','-probesize','262144'];
  const options=()=>({timeout:remaining(),maxBuffer:2_000_000,windowsHide:true});
  const probe=await run(process.env.FFPROBE_PATH||'ffprobe',[...input,'-select_streams','s','-show_entries','stream=index,codec_name:stream_tags=language,title:stream_disposition=forced','-of','json',url],options());
  const tracks=(JSON.parse(probe.stdout).streams||[]).filter((t:any)=>['subrip','ass','ssa','webvtt','mov_text'].includes(t.codec_name)&&!t.disposition?.forced&&canonicalLanguage(t.tags?.language||'und')!=='ar'&&!/signs|songs|karaoke|forced|preview|sample/i.test(t.tags?.title||''));
  tracks.sort((a:any,b:any)=>embeddedTrackRank(a.tags?.language,settings.originalLanguage,a.tags?.title)-embeddedTrackRank(b.tags?.language,settings.originalLanguage,b.tags?.title));
  settings.onDiagnostic?.({stage:'demux',code:tracks.length?'tracks_available':'no_text_tracks',cues:tracks.length});
  for(const selected of tracks.slice(0,64)){
   if(!Number.isInteger(selected.index))continue;
   remaining();
   try{
    const result=await run(process.env.FFMPEG_PATH||'ffmpeg',[...input,'-nostdin','-i',url,'-map','0:'+selected.index,'-c:s','srt','-f','srt','pipe:1'],options());
    const cues=parseAISubtitles(result.stdout);
    if(cues.length<minCues||cues.at(-1)!.end-cues[0]!.start<minSpanMs)continue;
    return{subtitle:result.stdout,language:embeddedLanguage(selected.tags?.language),name:selected.tags?.title};
   }catch{remaining();}
  }
  throw Error('This video has no usable embedded text subtitle');
 });
}
