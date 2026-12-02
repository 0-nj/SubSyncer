import {describe,expect,it} from 'vitest';
import {beforeDeadline} from '../src/search-readiness.js';

describe('beforeDeadline',()=>{
  it('rejects when the timeout fallback throws',async()=>{
    const pending=new Promise<string>(()=>{});
    const failure=new Error('subtitle_download_timeout');
    await expect(beforeDeadline(pending,Date.now(),()=>{throw failure;})).rejects.toBe(failure);
  });

  it('returns completed work before the deadline',async()=>{
    await expect(beforeDeadline(Promise.resolve('ready'),Date.now()+1000,()=> 'fallback')).resolves.toBe('ready');
  });
});
