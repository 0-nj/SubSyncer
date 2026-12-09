import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {execFile} from 'node:child_process';
import type {AddressInfo} from 'node:net';
import type {VideoReader} from './range.js';
import {detectSpeech,pcmFromS16,SPEECH_RATE} from './speech.js';

/** Where voices start in a video with no subtitle track of its own: 30-second audio windows spread over the file. */
export const AUDIO_WINDOW_SECONDS=30;
/** First pass, then, when it heard too few voices (music, fights, silence), windows in between. */
export const AUDIO_FIRST_POINTS=[.1,.26,.42,.58,.74,.9],AUDIO_MORE_POINTS=[.18,.34,.5,.66,.82];
/** Extra windows between the first two passes, read once when the voices hint at step-wise drift (verify/speech-timing.ts):
 *  85 voices could not tell The Rainmaker S01E10's ad-break steps from chance, 152 could. */
export const AUDIO_DENSE_POINTS=[.06,.14,.22,.3,.38,.46,.54,.62,.7,.78,.86,.94],AUDIO_DENSE_SECONDS=20;
/** A big file whose 30-second windows do not fit the byte budget gets shorter windows, but none shorter than this. */
export const AUDIO_MIN_WINDOW_SECONDS=10;
/** Windows read at the same time. */
export const AUDIO_PARALLEL=3;
/** Fewer voice starts than this after the first pass: the second pass is read (42 voices could not prove a film with 1,800 lines in sync, The Idea of You). */
const ENOUGH_ONSETS=80;
/** Voice starts within this long of a window's start may have begun before it, so they are not counted. */
const WINDOW_LEAD_IN=.3;
export interface SpeechReference {
 /** Audio actually heard, as [start, end] in seconds of the video. */windows:Array<[number,number]>;
 /** Seconds of the video where a voice starts after a pause, sorted. */onsets:number[];
 duration:number;
 /** The extra windows (AUDIO_DENSE_POINTS) were read: no more are asked for. */dense?:boolean;
 /** Windows started and windows that gave audio, for the log (a failed read is skipped silently). */tried?:number;heardWindows?:number;
}
export interface AudioOptions {
 /** Skip (and report) instead of starting windows that cannot fit this many bytes. */
 budgetBytes?:number;onBudget?:(estimatedBytes:number,durationSeconds:number)=>void;
 chunkBytes?:number;signal?:AbortSignal;
 /** Called once with windows started, windows heard and voices found. */onWindows?:(tried:number,heard:number,voices:number)=>void;
 /** Only these points of the video, windows at most this long (the extra pass); otherwise the first and second passes. */
 points?:number[];maxWindowSeconds?:number;
}
/** Bytes `windows` audio windows need at this file's average bitrate (audio is interleaved with the video). */
export function estimateAudioBytes(size:number,durationSeconds:number,windows:number,seconds=AUDIO_WINDOW_SECONDS):number{
 return Math.ceil(size/durationSeconds*windows*seconds*1.3);
}
/** The longest window (at most 30 s) that lets `windows` windows fit `budget` bytes; 0 when even the shortest does not. */
export function windowSecondsFor(size:number,durationSeconds:number,windows:number,budget:number|undefined):number{
 if(budget===undefined)return AUDIO_WINDOW_SECONDS;
 const seconds=Math.min(AUDIO_WINDOW_SECONDS,Math.floor(budget/(size/durationSeconds*windows*1.3)));
 return seconds>=AUDIO_MIN_WINDOW_SECONDS?seconds:0;
}
export const FORMATS='matroska,webm,mov,mp4';

/** ffprobe and ffmpeg read the video only through this loopback bridge to the bounded, DNS-checked reader. */
export async function videoBridge(reader:Pick<VideoReader,'read'>,raw:string,size:number,chunkBytes?:number):Promise<{url:string;close:()=>Promise<void>}>{
 // ffmpeg stops reading at a window's end; whatever the bridge has fetched past that is wasted, so pieces stay small.
 const chunk=Math.max(64*1024,Math.min(4*1024*1024,chunkBytes??2*1024*1024));
 const route='/'+randomBytes(24).toString('hex');
 const server=createServer(async(req,res)=>{
  if(req.url!==route||!['GET','HEAD'].includes(req.method||'')){res.writeHead(404);res.end();return;}
  const range=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||'');
  const from=range?Number(range[1]):0,to=range?.[2]?Math.min(size-1,Number(range[2])):size-1;
  if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<0||to<from||from>=size){res.writeHead(416);res.end();return;}
  res.writeHead(range?206:200,{'Content-Length':to-from+1,'Accept-Ranges':'bytes','Content-Type':'application/octet-stream',...(range?{'Content-Range':`bytes ${from}-${to}/${size}`}:{})});
  if(req.method==='HEAD'){res.end();return;}
  try{
   for(let pos=from;pos<=to&&!res.destroyed;pos+=chunk){
    const data=await reader.read(pos,Math.min(to,pos+chunk-1),raw);
    if(!res.destroyed&&!res.write(data.bytes))await new Promise<void>(resolve=>{const done=()=>{res.off('drain',done);res.off('close',done);resolve();};res.on('drain',done);res.on('close',done);});
   }
   if(!res.destroyed)res.end();
  }catch{res.destroy();}
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const url='http://127.0.0.1:'+(server.address() as AddressInfo).port+route;
 return {url,close:async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}};
}

/** Voice starts in audio windows of the video (see AUDIO_FIRST_POINTS). */
export async function sampleSpeech(reader:Pick<VideoReader,'read'|'remainingBytes'>,raw:string,size:number,deadline=Infinity,options:AudioOptions={}):Promise<SpeechReference|null>{
 const bridge=await videoBridge(reader,raw,size,options.chunkBytes),url=bridge.url;
 const run=(command:string,args:string[],maxBuffer:number,timeoutMs:number)=>new Promise<Buffer>(resolve=>{
  const left=Math.min(timeoutMs,deadline-Date.now());if(left<=0||options.signal?.aborted){resolve(Buffer.alloc(0));return;}
  execFile(command,['-v','error','-protocol_whitelist','http,tcp','-format_whitelist',FORMATS,...args],{encoding:'buffer',timeout:left,maxBuffer,windowsHide:true,...(options.signal?{signal:options.signal}:{})},
   (error,stdout)=>resolve(error&&!stdout?.length?Buffer.alloc(0):Buffer.from(stdout??[])));
 });
 try{
  const probed=await run(process.env.FFPROBE_PATH||'ffprobe',['-select_streams','a','-show_entries','format=duration:stream=index:stream_disposition=default','-of','json',url],1024*1024,15000);
  let data:any;try{data=JSON.parse(probed.toString('utf8'));}catch{return null;}
  const duration=Number(data?.format?.duration||0),streams=Array.isArray(data?.streams)?data.streams:[];
  if(!(duration>=120)||!streams.length)return null;
  // The track the player starts with is the one the viewer hears.
  const stream=streams.find((s:any)=>s?.disposition?.default===1)??streams[0];
  if(!Number.isSafeInteger(stream?.index))return null;
  // A high-bitrate file (a remux): shorter windows rather than none.
  const firstPoints=options.points??AUDIO_FIRST_POINTS,firstSeconds=windowSecondsFor(size,duration,firstPoints.length,options.budgetBytes);
  if(!firstSeconds){options.onBudget?.(estimateAudioBytes(size,duration,firstPoints.length,AUDIO_MIN_WINDOW_SECONDS),duration);return null;}
  const windows:Array<[number,number]>=[],onsets:number[]=[];let tried=0;
  const listen=async(points:number[],seconds:number)=>{
   // A few windows at once: the reads, not the speech model, take the time (one by one, a remux took 160 s).
   let next=0;
   const worker=async()=>{
    while(next<points.length){
     const point=points[next++]!;
     if(Date.now()>=deadline||options.signal?.aborted)return;
     tried++;
     const start=Math.max(0,Math.min(duration-seconds,duration*point-seconds/2));
     const pcm=await run(process.env.FFMPEG_PATH||'ffmpeg',['-nostdin','-ss',start.toFixed(3),'-i',url,'-map','0:'+stream.index,'-t',String(seconds),'-vn','-sn','-dn','-ac','1','-ar',String(SPEECH_RATE),'-f','s16le','pipe:1'],
      seconds*SPEECH_RATE*2+65536,60000);
     const heard=pcm.length/2/SPEECH_RATE;if(heard<Math.min(5,seconds/2))continue;
     const segments=await detectSpeech(pcmFromS16(pcm),options.signal);
     windows.push([start+WINDOW_LEAD_IN,start+heard]);
     for(const s of segments)if(s.start>=WINDOW_LEAD_IN)onsets.push(Math.round((start+s.start)*1000)/1000);
    }
   };
   await Promise.all(Array.from({length:Math.min(AUDIO_PARALLEL,points.length)},worker));
  };
  if(options.points)await listen(options.points,Math.min(options.maxWindowSeconds??AUDIO_WINDOW_SECONDS,firstSeconds));
  else{
   await listen(AUDIO_FIRST_POINTS,firstSeconds);
   const moreSeconds=windowSecondsFor(size,duration,AUDIO_MORE_POINTS.length,reader.remainingBytes);
   if(onsets.length<ENOUGH_ONSETS&&moreSeconds)await listen(AUDIO_MORE_POINTS,moreSeconds);
  }
  windows.sort((a,b)=>a[0]-b[0]);onsets.sort((a,b)=>a-b);
  options.onWindows?.(tried,windows.length,onsets.length);
  return windows.length>=3&&onsets.length>=12?{windows,onsets,duration,tried,heardWindows:windows.length}:null;
 }finally{await bridge.close();}
}
