import {runtimeLimit} from './runtime-settings.js';
/** The operator's setting is a ceiling, never an extension of a shorter stage. */
export function searchTimeoutMs(value?: number): number {
  const requested=Number.isFinite(value)&&value!>0?Math.max(50,Math.min(value!,30000)):undefined;
  const configured=runtimeLimit('searchTimeoutMs',requested??20000);
  return Math.min(requested??30000,configured);
}

export async function settleSearch<T>(run: () => Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(run),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Search timed out')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Bound a playback stage without discarding background work or its cache fill. */
export async function beforeDeadline<T>(task:Promise<T>,deadline:number,fallback:()=>T):Promise<T> {
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    return await Promise.race([task,new Promise<T>((resolve,reject)=>{timer=setTimeout(()=>{try{resolve(fallback());}catch(error){reject(error);}},Math.max(0,deadline-Date.now()));})]);
  } finally {if(timer)clearTimeout(timer);}
}

/** Incremental results: a slow source does not hold already useful rows hostage. */
export class SearchBatch<T> {
  readonly values:T[]=[];
  readonly pending:Promise<T[]>;
  completedAt=0;
  private listeners=new Set<()=>void>();
  constructor(tasks:Promise<T>[]) {
    this.pending=Promise.all(tasks.map(async task=>{
      const value=await task;this.values.push(value);for(const notify of this.listeners)notify();return value;
    })).then(values=>{this.completedAt=Date.now();for(const notify of this.listeners)notify();return values;});
  }
  async ready(enough:(values:T[])=>boolean,deadline:number,graceMs=1200):Promise<T[]> {
    if(this.completedAt)return this.pending;
    return new Promise(resolve=>{
      let grace:ReturnType<typeof setTimeout>|undefined;
      const finish=()=>{clearTimeout(limit);if(grace)clearTimeout(grace);this.listeners.delete(check);resolve([...this.values]);};
      const check=()=>{
        if(this.completedAt){finish();return;}
        if(!grace&&enough(this.values))grace=setTimeout(finish,graceMs);
      };
      const limit=setTimeout(finish,Math.max(0,deadline-Date.now()));
      this.listeners.add(check);check();
    });
  }
}
