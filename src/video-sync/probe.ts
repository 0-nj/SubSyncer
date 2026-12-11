import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AddressInfo } from 'node:net';
import type { VideoReader } from './range.js';
import { canonicalLanguage } from '../languages.js';
const run=promisify(execFile);

export const SAMPLE_WINDOWS=6,SAMPLE_WINDOW_SECONDS=20;
/** Fewest line starts a sampled track needs. Old dramas speak sparsely: six 20-second windows of Twin Peaks (1990) held
 *  about 30, so 50 threw every track away (2026-12-11). */
export const SAMPLE_MIN_ONSETS=30;
/** Background reads use more and longer windows (up to 8 × 45 s), as far as the background byte limit allows. */
export const BACKGROUND_WINDOWS=8,BACKGROUND_WINDOW_SECONDS=45;
/** Bytes six 20-second windows need at this file's average bitrate, plus read-ahead and chunk rounding. */
export function estimateSampleBytes(size:number,durationSeconds:number):number{
 return Math.ceil(size/durationSeconds*SAMPLE_WINDOWS*SAMPLE_WINDOW_SECONDS*1.25);
}
export interface SampleOptions {
 /** Skip (and report) instead of starting windows that cannot fit this many bytes. */
 budgetBytes?:number;onBudget?:(estimatedBytes:number,durationSeconds:number)=>void;
 /** Background sampling uses larger range requests and longer ffprobe calls. */
 chunkBytes?:number;probeTimeoutMs?:number;
 /** Stop a window that reads more than 1.5× its share of the bitrate (ffprobe can run past a window with no subtitle packets). */
 capWindows?:boolean;
 /** Number and length of the sample windows (default 6 × 20 s). */
 windows?:number;windowSeconds?:number;
}
/** ffprobe can only read through this bounded, DNS-checked TorBox range bridge. */
export async function sampleTimingTracks(reader:Pick<VideoReader,'read'>, raw:string, size:number,deadline=Infinity,options:SampleOptions={}):Promise<number[][]|null> {
  const chunk=Math.max(64*1024,Math.min(4*1024*1024,options.chunkBytes??256*1024));
  let served=0,windowStart=0,windowLimit=Infinity,current:AbortController|undefined;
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
        served+=data.bytes.length;
        if(served-windowStart>windowLimit){current?.abort();res.destroy();break;}
        if(!res.destroyed&&!res.write(data.bytes))await new Promise<void>(resolve=>{const done=()=>{res.off('drain',done);res.off('close',done);resolve();};res.on('drain',done);res.on('close',done);});
      }
      if(!res.destroyed)res.end();
    }catch{res.destroy();}
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+(server.address() as AddressInfo).port+route;
  const probe=async(args:string[]):Promise<string>=>{
    if(Date.now()>=deadline)return '';
    current=new AbortController();
    try{const r=await run(process.env.FFPROBE_PATH||'ffprobe',['-v','error','-protocol_whitelist','http,tcp','-format_whitelist','matroska,webm,mov,mp4','-analyzeduration','0','-probesize','262144',...args,url],{timeout:Math.max(1,Math.min(options.probeTimeoutMs??8000,deadline-Date.now())),maxBuffer:2*1024*1024,windowsHide:true,signal:current.signal});return r.stdout;}
    catch(e){return typeof (e as {stdout?:unknown}).stdout==='string'?(e as {stdout:string}).stdout:'';}
  };
  try {
    const text=await probe(['-select_streams','s','-show_entries','format=duration:stream=index,codec_name:stream_tags=language,title:stream_disposition=forced','-of','json']);
    if(!text)return null;
    const data=JSON.parse(text),duration=Number(data.format?.duration||0);
    if(duration<120||!Array.isArray(data.streams))return null;
    const tracks=data.streams.map((s:any,order:number)=>({...s,order})).filter((s:any)=>!s.disposition?.forced&&!/signs|songs|karaoke|forced/i.test(s.tags?.title||''));
    // No subtitle stream at all: nothing to sample (audio sync may time it by its voices instead).
    if(!tracks.length)return null;
    if(options.budgetBytes!==undefined){const estimate=estimateSampleBytes(size,duration);if(estimate>options.budgetBytes){options.onBudget?.(estimate,duration);return null;}}
    const rank=(s:any)=>['en','ar'].indexOf(canonicalLanguage(s.tags?.language||''));
    tracks.sort((a:any,b:any)=>Number(/pgs|dvd|dvb/.test(a.codec_name))-Number(/pgs|dvd|dvb/.test(b.codec_name)) || (rank(a)<0?9:rank(a))-(rank(b)<0?9:rank(b)));
    // Read each window once for every subtitle stream; track choice must not
    // require repeating video ranges for each candidate or each language.
    const eligible=tracks.slice(0,64),timelines=new Map<number,number[]>();
    for(const track of eligible)timelines.set(track.index,[]);
    const windows=Math.max(2,Math.min(12,Math.round(options.windows??SAMPLE_WINDOWS))),seconds=Math.max(10,Math.min(90,options.windowSeconds??SAMPLE_WINDOW_SECONDS));
    if(options.capWindows)windowLimit=size/duration*seconds*1.5+chunk;
    for(let i=0;i<windows;i++){
      if(Date.now()>=deadline)break;
      // Two windows without a single subtitle packet: the remaining windows will not succeed either.
      if(i===2&&[...timelines.values()].every(times=>!times.length))break;
      const start=Math.max(0,duration*(.08+.8/(windows-1)*i));
      windowStart=served;
      const output=await probe(['-select_streams','s','-show_entries','packet=stream_index,pts_time,duration_time,size','-of','json','-read_intervals',`${start}%+${seconds}`]);
      let packets:any[]=[];try{packets=JSON.parse(output).packets??[];}catch{continue;}
      if(!Array.isArray(packets))continue;
      for(const track of eligible){
        const csv=packets.filter(p=>p.stream_index===track.index).map(p=>`${p.pts_time},${p.duration_time},${p.size}`).join('\n');
        const window=packetOnsets(csv,track.codec_name).filter(t=>t>=start&&t<=start+seconds+5);
        if(window.length<=seconds*4.5)timelines.get(track.index)!.push(...window);
      }
    }
    const usable=eligible.map((track:any)=>[...new Set(timelines.get(track.index)!)].sort((a,b)=>a-b))
      .filter((times:number[])=>times.length>=SAMPLE_MIN_ONSETS&&times.at(-1)!-times[0]!>duration*.6);
    if(usable.length)return usable;
    return null;
  } catch{return null;}
  finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
}

/** Empty mov_text packets and tiny PGS clear events are not dialogue onsets. */
export function packetOnsets(output:string,codec:string):number[] {
  return output.split(/\r?\n/).flatMap(line=>{
    if(!line.trim())return [];
    const fields=line.split(','),time=Number(fields[0]),size=Number(fields[2]);
    if(!Number.isFinite(time)||time<0||!Number.isFinite(size)||size<=0)return [];
    if(codec==='mov_text'&&size<=2)return [];
    if(/pgs|dvd|dvb/.test(codec)&&size<=64)return [];
    return [time];
  });
}

/** Compatibility for callers that need only one sampled track. */
export async function sampleTimings(reader:Pick<VideoReader,'read'>,raw:string,size:number,deadline=Infinity,options:SampleOptions={}):Promise<number[]|null>{
 return (await sampleTimingTracks(reader,raw,size,deadline,options))?.[0]??null;
}
