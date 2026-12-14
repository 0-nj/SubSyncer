/**
 * The pitch of the voices over a whole video (self-hosted servers only, VOICE_GENDER=true; see ai/voice.ts). ffmpeg
 * decodes the default audio track to 8 kHz mono through the loopback bridge (only the centre channel of a surround track,
 * where films keep the dialogue: music and effects pulled women's lines an octave low, 2026-12-14), and each 20 ms frame loud enough to be
 * speech gets a pitch by normalised autocorrelation (70–400 Hz). The earliest strong peak is taken, not the highest, so a
 * woman's voice is not read an octave low.
 */
import {execFile,spawn} from 'node:child_process';
import type {VideoReader} from './range.js';
import {FORMATS,videoBridge} from './audio.js';
import type {VoiceTrack} from '../ai/voice.js';

export const VOICE_RATE=8000,VOICE_HOP=160,VOICE_WINDOW=256;
const MIN_LAG=Math.floor(VOICE_RATE/400),MAX_LAG=Math.ceil(VOICE_RATE/70);
/** A frame quieter than this (RMS of samples in -1..1) is not speech. */
const MIN_RMS=0.01;
const VOICED=0.6,EARLIEST=0.85;

/** Pitch of one frame (`x` from `at`, VOICE_WINDOW + MAX_LAG samples available), 0 when unvoiced. */
export function framePitch(x:Float32Array,at:number):number{
 let energy=0;for(let i=at;i<at+VOICE_WINDOW;i++)energy+=x[i]!*x[i]!;
 if(Math.sqrt(energy/VOICE_WINDOW)<MIN_RMS)return 0;
 const r=new Float32Array(MAX_LAG+2);let best=0;
 for(let lag=MIN_LAG;lag<=MAX_LAG+1;lag++){
  let cross=0,shifted=0;
  for(let i=at;i<at+VOICE_WINDOW;i++){const y=x[i+lag]!;cross+=x[i]!*y;shifted+=y*y;}
  r[lag]=shifted>0?cross/Math.sqrt(energy*shifted):0;
  if(lag<=MAX_LAG&&r[lag]!>best)best=r[lag]!;
 }
 if(best<VOICED)return 0;
 for(let lag=MIN_LAG+1;lag<=MAX_LAG;lag++){
  if(r[lag]!>=best*EARLIEST&&r[lag]!>=r[lag-1]!&&r[lag]!>=r[lag+1]!){
   // parabolic interpolation between the neighbours
   const a=r[lag-1]!,b=r[lag]!,c=r[lag+1]!,d=a-2*b+c,shift=d<0?.5*(a-c)/d:0;
   return Math.round(VOICE_RATE/(lag+Math.max(-.5,Math.min(.5,shift))));
  }
 }
 return 0;
}

/** Pitch track of 8 kHz samples (streaming: call push with each piece, then end). */
export function pitchTracker(){
 const f0:number[]=[];let buffer=new Float32Array(0);let done=0;
 const need=VOICE_WINDOW+MAX_LAG+2;
 return {
  push(samples:Float32Array){
   const next=new Float32Array(buffer.length-done+samples.length);next.set(buffer.subarray(done));next.set(samples,buffer.length-done);buffer=next;done=0;
   while(buffer.length-done>=need){f0.push(framePitch(buffer,done));done+=VOICE_HOP;}
  },
  end():VoiceTrack{return {step:VOICE_HOP/VOICE_RATE,f0:Uint16Array.from(f0)};},
 };
}

/** A surround track with a centre channel (3.0 and up, not 3.0(back)/quad/2.1); six or more channels of unknown layout are 5.1. */
export function centre(stream:{channels?:unknown;channel_layout?:unknown}):boolean{
 const layout=typeof stream?.channel_layout==='string'?stream.channel_layout:'',channels=Number(stream?.channels)||0;
 if(layout)return /^(?:3\.[01]|4\.[01]|5\.[01]|6\.[01]|7\.[01]|hexagonal|octagonal)(?:\((?:side|wide|wide-side|front|top)\))?$/.test(layout);
 return channels>=6;
}

/** The whole video's voice pitch, or null (no audio, too short, timeout). */
export async function sampleVoice(reader:Pick<VideoReader,'read'>,raw:string,size:number,deadline:number,options:{chunkBytes?:number;signal?:AbortSignal}={}):Promise<VoiceTrack|null>{
 const bridge=await videoBridge(reader,raw,size,options.chunkBytes??4*1024*1024);
 try{
  const left=()=>Math.max(0,deadline-Date.now());
  const probed=await new Promise<string>(resolve=>execFile(process.env.FFPROBE_PATH||'ffprobe',['-v','error','-protocol_whitelist','http,tcp','-format_whitelist',FORMATS,'-select_streams','a','-show_entries','format=duration:stream=index,channels,channel_layout:stream_disposition=default','-of','json',bridge.url],
   {encoding:'utf8',timeout:Math.min(20000,left()),maxBuffer:1024*1024,windowsHide:true},(_e,stdout)=>resolve(String(stdout??''))));
  let data:any;try{data=JSON.parse(probed);}catch{return null;}
  const duration=Number(data?.format?.duration||0),streams=Array.isArray(data?.streams)?data.streams:[];
  if(!(duration>=120)||duration>4*3600||!streams.length)return null;
  const stream=streams.find((s:any)=>s?.disposition?.default===1)??streams[0];
  if(!Number.isSafeInteger(stream?.index)||left()<=0)return null;
  const tracker=pitchTracker();
  const ok=await new Promise<boolean>(resolve=>{
   const child=spawn(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-nostdin','-protocol_whitelist','http,tcp','-format_whitelist',FORMATS,'-i',bridge.url,'-map','0:'+stream.index,'-vn','-sn','-dn',...(centre(stream)?[]:['-ac','1']),'-ar',String(VOICE_RATE),'-af',(centre(stream)?'pan=mono|c0=FC,':'')+'highpass=f=60,lowpass=f=1000','-f','s16le','pipe:1'],{stdio:['ignore','pipe','ignore'],windowsHide:true});
   const timer=setTimeout(()=>child.kill('SIGKILL'),left());
   const abort=()=>child.kill('SIGKILL');options.signal?.addEventListener('abort',abort,{once:true});
   let carry:Buffer=Buffer.alloc(0);
   child.stdout.on('data',(piece:Buffer)=>{
    const bytes=carry.length?Buffer.concat([carry,piece]):piece,even=bytes.length&~1;carry=bytes.subarray(even);
    const samples=new Float32Array(even/2);for(let i=0;i<samples.length;i++)samples[i]=bytes.readInt16LE(i*2)/32768;
    tracker.push(samples);
   });
   child.on('error',()=>{clearTimeout(timer);resolve(false);});
   child.on('close',code=>{clearTimeout(timer);options.signal?.removeEventListener('abort',abort);resolve(code===0);});
  });
  const track=tracker.end();
  // a cut-off read still helps if it covers most of the video
  return ok||track.f0.length*track.step>=duration*.8?track:null;
 }finally{await bridge.close();}
}
