// Regression tests from the 2026-11-06 security audit (were proofs of the bug; now assert the fix).
import {afterEach,expect,it,vi} from 'vitest';
import {scryptSync,randomBytes,createHash} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {AdminAuth} from '../src/admin-auth.js';
import {clientAddress} from '../src/request-rate.js';
import {bypassAppLimits} from '../src/testing-limits.js';
afterEach(()=>vi.unstubAllEnvs());
const mk=()=>{const salt=randomBytes(16).toString('hex'),secret=randomBytes(32).toString('hex'),passwordHash=salt+':'+scryptSync('right-password',Buffer.from(salt,'hex'),64).toString('hex');return new AdminAuth(false,{username:'operator',passwordHash,sessionSecret:secret});};
const req=(ip:string)=>({socket:{remoteAddress:ip},headers:{}} as unknown as IncomingMessage);
it('HAUTH-1 global lockout blocks the correct password from a fresh address',async()=>{
 const auth=mk(),headers:Record<string,string>={},res={setHeader:(k:string,v:string)=>{headers[k]=v;}} as unknown as ServerResponse;
 // 4 attacker addresses x 10 wrong passwords = 40 (per-address cap 12 never reached)
 for(let a=0;a<4;a++)for(let i=0;i<10;i++)expect(await auth.login(req('198.51.100.'+(a+1)),res,{username:'x',password:'wrong'})).toBe('invalid');
 const r=await auth.login(req('203.0.113.77'),res,{username:'operator',password:'right-password'});
 // Past the global cap the login slows down but still lets the right password in.
 expect(r).toBe('ok');expect(headers['Set-Cookie']).toBeDefined();
 expect(await auth.login(req('203.0.113.78'),res,{username:'x',password:'wrong'})).toBe('limited');
});
it('HAUTH-2 overlong X-Forwarded-For falls back to the trusted proxy peer address',()=>{
 const trusted=new Set(['172.18.0.2']);
 const r=(xff:string)=>({socket:{remoteAddress:'172.18.0.2'},headers:{'x-forwarded-for':xff}} as unknown as IncomingMessage);
 const normal=clientAddress(r('1.2.3.4, 203.0.113.9'),trusted),long=clientAddress(r('1.'.repeat(1100)+'1, 203.0.113.9'),trusted);
 expect(normal).toBe('203.0.113.9');expect(long).toBe('203.0.113.9');
});
it('HAUTH-3 bypass list entries with spaces/uppercase are ignored',()=>{
 const owner='A'.repeat(32),h=createHash('sha256').update(owner).digest('hex');
 vi.stubEnv('TEST_LIMIT_BYPASS_INSTALL_HASHES','0000, '+h);
 const spaced=bypassAppLimits(owner);
 vi.stubEnv('TEST_LIMIT_BYPASS_INSTALL_HASHES',h.toUpperCase());
 const upper=bypassAppLimits(owner);
 vi.stubEnv('TEST_LIMIT_BYPASS_INSTALL_HASHES',h);
 const exact=bypassAppLimits(owner);
 expect([spaced,upper,exact]).toEqual([true,true,true]);
});
