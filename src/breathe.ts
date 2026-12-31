/**
 * Checking subtitles is plain computing on the one thread that also answers every player. Work on many files hands the
 * thread back between them: prod 2026-12-26..28 stood still 329 times for 2.5 to 22 s, and downloads "timed out" meanwhile.
 */
import {PerformanceObserver} from 'node:perf_hooks';
const next=setImmediate;
let doing='';
const waiting:Array<{label:string;go:()=>void}>=[];
/** One piece of work per turn of the event loop: Node runs every queued callback of a turn before it looks at requests. */
function release():void {
  const first=waiting.shift();if(waiting.length)next(release);
  if(first){doing=first.label;first.go();}
}
/** Let waiting requests, timers and downloads run, then go on with `label`. */
export const breathe=(label:string):Promise<void>=>new Promise(go=>{if(waiting.push({label,go})===1)next(release);});
/** Work on many small things (reading release names): call it before each one, it breathes once `ms` have gone by. */
export function pacer(label:string,ms=20):()=>Promise<void>|undefined {
  let since=performance.now();
  return ()=>performance.now()-since<ms?undefined:breathe(label).then(()=>{since=performance.now();});
}
/** `Promise.all(items.map(work))` for computing: one after another, handing the thread back on the way. */
export async function mapPaced<T,R>(label:string,items:readonly T[],work:(item:T,index:number)=>Promise<R>|R):Promise<R[]> {
  const pause=pacer(label),out:R[]=[];
  for(const [i,item] of items.entries()){await pause();out.push(await work(item,i));}
  return out;
}
const EVERY_MS=500,LOG_MS=2000;
/** Logs `server_blocked` when the thread was held for 2 s or more, with the checking work that ran last. cpuMs far below ms:
 *  the thread waited for the disk, or other containers had the CPU. gcMs: how much of it was memory cleaning; heapMb: memory in use. */
export function watchBlocking(log:(line:string)=>void=console.warn):()=>void {
  let last=performance.now(),cpu=process.cpuUsage();
  let gcMs=0;
  const gc=new PerformanceObserver(list=>{for(const entry of list.getEntries())gcMs+=entry.duration;});gc.observe({entryTypes:['gc']});
  const timer=setInterval(()=>{
    const now=performance.now(),late=now-last-EVERY_MS,used=process.cpuUsage(cpu);last=now;cpu=process.cpuUsage();
    if(late>=LOG_MS){
      const after=doing||undefined,cpuMs=Math.round((used.user+used.system)/1000);
      // The cleaning that held the thread is reported a moment later.
      setTimeout(()=>{log(JSON.stringify({event:'server_blocked',ms:Math.round(late),cpuMs,gcMs:Math.round(gcMs),heapMb:Math.round(process.memoryUsage().heapUsed/1048576),after}));gcMs=0;},20).unref();
    }else gcMs=0;
    doing='';
  },EVERY_MS);
  timer.unref();
  return ()=>{clearInterval(timer);gc.disconnect();};
}
