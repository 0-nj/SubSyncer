export class WorkDeadlineError extends Error {
  constructor(){super('Work deadline exceeded');this.name='TimeoutError';}
}
/** Admission refused because every slot and queue place is taken: callers may degrade instead of failing. */
export class WorkQueueFullError extends Error {
  constructor(){super('Work queue full');this.name='WorkQueueFullError';}
}
/** FIFO admission. Expired queued work is removed before it can consume resources. */
export class WorkLimiter {
  private active = 0;
  private waiting: Array<() => void> = [];
  constructor(private readonly limit: number, private readonly queueLimit: number) {
    if (!Number.isInteger(limit) || limit < 1 || queueLimit < 0) throw Error('Invalid work limit');
  }
  async run<T>(work: () => Promise<T>,options:{deadline?:number}={}): Promise<T> {
    const deadline=options.deadline??Infinity;
    if(Date.now()>=deadline)throw new WorkDeadlineError();
    if (this.active >= this.limit) {
      if (this.waiting.length >= this.queueLimit) throw new WorkQueueFullError();
      await new Promise<void>((resolve,reject)=>{
        let timer:ReturnType<typeof setTimeout>|undefined;
        const admit=()=>{if(timer)clearTimeout(timer);resolve();};
        this.waiting.push(admit);
        if(Number.isFinite(deadline))timer=setTimeout(()=>{
          const index=this.waiting.indexOf(admit);
          if(index<0)return;
          this.waiting.splice(index,1);reject(new WorkDeadlineError());
        },Math.max(0,deadline-Date.now()));
      });
    } else this.active++;
    try { if(Date.now()>=deadline)throw new WorkDeadlineError();return await work(); }
    finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
}

export function workLimit(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 128 ? n : fallback;
}
