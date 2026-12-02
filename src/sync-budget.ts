import {effectiveDailyLimit} from './runtime-settings.js';
import { bypassAppLimits } from './testing-limits.js';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export class DailySyncLimitError extends Error {
  constructor(readonly retryAt: number,limit=3) {
    super('Daily subtitle sync limit reached ('+limit+' attempts). Try again after midnight UTC.');
  }
}

/** Persistent per-install allowance. Synchronous reservations precede video work. */
export class SyncDailyBudget {
  constructor(private readonly dir: string) {}

  status(owner:string,now=Date.now()) {if(!/^[\w-]{32}$/.test(owner))throw Error('Invalid installation');const day=new Date(now).toISOString().slice(0,10),file=join(this.dir,createHash('sha256').update(owner).digest('hex')+'.json');let count=0;try{const saved=JSON.parse(readFileSync(file,'utf8'));if(!Number.isInteger(saved.count)||saved.count<0||!/^\d{4}-\d{2}-\d{2}$/.test(saved.day))throw Error('Invalid sync allowance');if(saved.day===day)count=saved.count;}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}const limit=effectiveDailyLimit('syncDailyLimit');return{limit,used:count,remaining:limit===0?Number.MAX_SAFE_INTEGER:Math.max(0,limit-count),...(limit===0||bypassAppLimits(owner)?{enforced:false}:{}),resetAt:new Date(Date.parse(day+'T00:00:00Z')+86400000).toISOString()};}

  reserve(owner: string, now = Date.now()): number {
    if (!/^[A-Za-z0-9_-]{32}$/.test(owner)) throw Error('Invalid installation');
    const day = new Date(now).toISOString().slice(0, 10);
    const file = join(this.dir, createHash('sha256').update(owner).digest('hex') + '.json');
    let count = 0;
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      if (!/^\d{4}-\d{2}-\d{2}$/.test(saved.day) || !Number.isInteger(saved.count) || saved.count < 0) {
        throw Error('Invalid sync allowance');
      }
      if (saved.day === day) count = saved.count;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const limit=effectiveDailyLimit('syncDailyLimit');
    if (limit > 0 && count >= limit && !bypassAppLimits(owner)) throw new DailySyncLimitError(Date.parse(day + 'T00:00:00Z') + 86400000,limit);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const temp = file + '.' + randomBytes(8).toString('hex') + '.tmp';
    try {
      writeFileSync(temp, JSON.stringify({ day, count: count + 1 }), { mode: 0o600, flag: 'wx' });
      renameSync(temp, file);
    } finally {
      try { unlinkSync(temp); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    return limit===0?Number.MAX_SAFE_INTEGER:Math.max(0, limit - count - 1);
  }
}
