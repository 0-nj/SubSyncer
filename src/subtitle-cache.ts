import { mkdir, stat, readFile, writeFile, rename, unlink, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { WorkLimiter } from './work-limit.js';
import { ProviderError } from './provider-error.js';

const UNUSABLE_TTL_MS = 30 * 86400000;

/** Provider/credential/language/episode keys are hashes; cached files hold no keys or URLs. */
export class SubtitleDiskCache {
  private writes = new WorkLimiter(1, 192);
  constructor(private dir?: string, private maxBytes = 256_000_000, private ttlMs = 7 * 86400000) {}
  async has(key: string): Promise<boolean> {
    if (!this.dir || !/^[a-f0-9]{64}$/.test(key)) return false;
    try { const info=await stat(join(this.dir,key+'.srt'));return info.size<=2_000_000 && Date.now()-info.mtimeMs<this.ttlMs; } catch { return false; }
  }
  async getCooldown(account: string): Promise<ProviderError | undefined> {
    if (!this.dir || !/^[a-f0-9]{64}$/.test(account)) return undefined;
    try {
      const data=JSON.parse(await readFile(join(this.dir,account+'.quota.json'),'utf8'));
      if(!['download_quota','local_daily_limit'].includes(data.code) || !Number.isInteger(data.status) || data.status<400 || data.status>599 || !Number.isFinite(data.retryAt) || data.retryAt<=Date.now() || data.retryAt>Date.now()+48*3600000)return undefined;
      return new ProviderError(data.status,data.code,data.retryAt);
    } catch { return undefined; }
  }
  async setCooldown(account: string,error:ProviderError): Promise<void> {
    if(!this.dir || !/^[a-f0-9]{64}$/.test(account) || !error.retryAt)return;
    try {await this.writes.run(async()=>{
      await mkdir(this.dir!,{recursive:true,mode:0o700});
      const file=join(this.dir!,account+'.quota.json'),temp=file+'.'+randomBytes(8).toString('hex')+'.tmp';
      try {await writeFile(temp,JSON.stringify({status:error.status,code:error.code,retryAt:error.retryAt}),{mode:0o600,flag:'wx'});await rename(temp,file);}finally{await unlink(temp).catch(()=>{});}
    });}catch{}
  }
  async get(key: string): Promise<string | undefined> {
    return (await this.getWithTimestamp(key))?.body;
  }
  async getWithTimestamp(key: string): Promise<{body:string;createdAt:number}|undefined> {
    if (!this.dir || !/^[a-f0-9]{64}$/.test(key)) return undefined;
    const file = join(this.dir, key + '.srt');
    try {
      const info = await stat(file);
      if (info.size > 2_000_000 || Date.now() - info.mtimeMs >= this.ttlMs) { await unlink(file); return undefined; }
      return {body:await readFile(file, 'utf8'),createdAt:info.mtimeMs};
    } catch { return undefined; }
  }
  /** Uploads that hold no subtitle (an archive with only a read-me); the mark has no content. */
  async isUnusable(key: string): Promise<boolean> {
    if (!this.dir || !/^[a-f0-9]{64}$/.test(key)) return false;
    try { return Date.now() - (await stat(join(this.dir, key + '.none'))).mtimeMs < UNUSABLE_TTL_MS; } catch { return false; }
  }
  async markUnusable(key: string): Promise<void> {
    if (!this.dir || !/^[a-f0-9]{64}$/.test(key)) return;
    try {
      await this.writes.run(async () => {
        await mkdir(this.dir!, { recursive: true, mode: 0o700 });
        await writeFile(join(this.dir!, key + '.none'), '', { mode: 0o600 });
        const marks = (await readdir(this.dir!)).filter(name => /^[a-f0-9]{64}\.none$/.test(name));
        if (marks.length <= 20000) return;
        const dated = await Promise.all(marks.map(async name => ({ name, at: await stat(join(this.dir!, name)).then(i => i.mtimeMs, () => 0) })));
        dated.sort((a, b) => a.at - b.at);
        for (const { name } of dated.slice(0, marks.length - 20000)) await unlink(join(this.dir!, name)).catch(() => {});
      });
    } catch { /* A lost mark only means the upload is tried again. */ }
  }
  async set(key: string, body: string): Promise<void> {
    if (!this.dir || !/^[a-f0-9]{64}$/.test(key) || Buffer.byteLength(body) > Math.min(2_000_000, this.maxBytes)) return;
    try {
      await this.writes.run(async () => {
        await mkdir(this.dir!, { recursive: true, mode: 0o700 });
        const file = join(this.dir!, key + '.srt');
        const temp = file + '.' + randomBytes(8).toString('hex') + '.tmp';
        try { await writeFile(temp, body, { mode: 0o600, flag: 'wx' }); await rename(temp, file); }
        finally { await unlink(temp).catch(() => {}); }
        const entries = [];
        for (const name of await readdir(this.dir!)) {
          if (!/^[a-f0-9]{64}\.srt$/.test(name)) continue;
          const path = join(this.dir!, name);
          try { const info = await stat(path); entries.push({ path, bytes: info.size, at: info.mtimeMs }); } catch {}
        }
        entries.sort((a, b) => a.at - b.at);
        let bytes = entries.reduce((n, e) => n + e.bytes, 0);
        let count=entries.length;
        for (const e of entries) {
          if (Date.now() - e.at < this.ttlMs && bytes <= this.maxBytes && count<=4096) break;
          await unlink(e.path).catch(() => {}); bytes -= e.bytes;count--;
        }
      });
    } catch { /* Disk caching must not prevent successful subtitle playback. */ }
  }
}
