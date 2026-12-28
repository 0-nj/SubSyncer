/**
 * Checking subtitles is plain computing on the one thread that also answers every player. Work on many files hands the
 * thread back between them: prod 2026-12-26..28 stood still 329 times for 2.5 to 22 s, and downloads "timed out" meanwhile.
 */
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
const EVERY_MS=500,LOG_MS=2000;
/** Logs `server_blocked` when the thread was held for 2 s or more, with the checking work that ran last. cpuMs far below ms:
 *  the server was busy with something else (disk, other containers), not with our work. */
export function watchBlocking(log:(line:string)=>void=console.warn):()=>void {
  let last=performance.now(),cpu=process.cpuUsage();
  const timer=setInterval(()=>{
    const now=performance.now(),late=now-last-EVERY_MS,used=process.cpuUsage(cpu);last=now;cpu=process.cpuUsage();
    if(late>=LOG_MS)log(JSON.stringify({event:'server_blocked',ms:Math.round(late),cpuMs:Math.round((used.user+used.system)/1000),after:doing||undefined}));
    doing='';
  },EVERY_MS);
  timer.unref();
  return ()=>clearInterval(timer);
}
