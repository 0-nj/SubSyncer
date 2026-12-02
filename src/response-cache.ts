/** Byte-bounded LRU cache; identical simultaneous misses share one computation. */
export class ResponseCache {
  private entries = new Map<string, { body: string; expires: number; bytes: number }>();
  private pending = new Map<string, Promise<string>>();
  private bytes = 0;
  constructor(private readonly maxEntries = 2000, private readonly maxBytes = 32_000_000) {}

  set(key:string,body:string,ttlMs:number):void {
    const previous=this.entries.get(key);if(previous){this.bytes-=previous.bytes;this.entries.delete(key);}
    const bytes=Buffer.byteLength(body);if(ttlMs<=0||bytes>this.maxBytes)return;
    while(this.entries.size>=this.maxEntries||this.bytes+bytes>this.maxBytes){
      const oldest=this.entries.keys().next().value;if(oldest===undefined)break;
      this.bytes-=this.entries.get(oldest)!.bytes;this.entries.delete(oldest);
    }
    this.entries.set(key,{body,bytes,expires:Date.now()+ttlMs});this.bytes+=bytes;
  }

  async getOrLoad(key: string, load: () => Promise<{ body: string; ttlMs: number }>): Promise<string> {
    const hit = this.entries.get(key);
    if (hit) {
      this.entries.delete(key);
      if (hit.expires > Date.now()) {
        this.entries.set(key, hit);
        return hit.body;
      }
      this.bytes -= hit.bytes;
    }
    const inFlight = this.pending.get(key);
    if (inFlight) return inFlight;
    const task = Promise.resolve().then(load).then(({ body, ttlMs }) => {
      this.set(key,body,ttlMs);
      return body;
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, task);
    return task;
  }
}
