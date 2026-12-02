import {expect,it} from 'vitest';
import {SupportDiagnostics} from '../src/support-diagnostics.js';
it('exports only allowlisted fields and keeps installations separate',()=>{
 const store=new SupportDiagnostics(),owner='a'.repeat(32);
 const report=store.record(owner,{event:'playback',mediaId:'tt1:1:1',timingStatus:'ready',searchMs:200,verificationMs:300,elapsedMs:600,verified:8,hasVideoDetails:true,hasVideoHash:false,fallbackUsed:true,selectionAttempts:2,...{apiKey:'private-secret',url:'https://secret.example',filename:'private.mkv',subtitle:'Private dialogue',token:owner}},'Stremio/5.0.1 secret=private-secret https://secret.example')!;
 expect(report).toMatchObject({event:'playback',timingStatus:'ready',app:{name:'Stremio',version:'5.0.1'},searchMs:200,verificationMs:300});expect(report.supportCode).toMatch(/^SS-[A-F0-9]{16}$/);
 expect(report).toMatchObject({hasVideoDetails:true,hasVideoHash:false,fallbackUsed:true,selectionAttempts:2});
 const json=JSON.stringify(report);for(const secret of ['private-secret','secret.example','private.mkv','Private dialogue',owner])expect(json).not.toContain(secret);
 expect(store.list('b'.repeat(32))).toEqual([]);
 expect(store.record(owner,{event:'failure',mediaId:'https://private.example/key',timingStatus:'unavailable'})?.mediaId).toBeUndefined();
 for(let i=0;i<15;i++)store.record(owner,{event:'selection',timingStatus:'unconfirmed'});expect(store.list(owner)).toHaveLength(10);
});


it('retains partial selection status independently of unconfirmed',()=>{
 const store=new SupportDiagnostics();const report=store.record('p'.repeat(32),{event:'selection',timingStatus:'partial'});expect(report?.timingStatus).toBe('partial');
});

it('separates reference, content checks and delivery without retaining arbitrary values',()=>{
 const store=new SupportDiagnostics(),owner='d'.repeat(32);
 const report=store.record(owner,{event:'selection',timingStatus:'unconfirmed',referenceSource:'hash',downloadStatus:'delivered',inspected:8,timingVerified:2,downloadFailures:3,quotaFailures:1,rateLimitFailures:2})!;
 expect(report).toMatchObject({referenceSource:'hash',downloadStatus:'delivered',inspected:8,timingVerified:2,downloadFailures:3,quotaFailures:1,rateLimitFailures:2});
 const failed=store.record(owner,{event:'failure',timingStatus:'unavailable',downloadStatus:'failed',failureReason:'download_quota',providerStatus:429})!;
 expect(failed).toMatchObject({downloadStatus:'failed',failureReason:'download_quota',providerStatus:429});
 const invalid=store.record(owner,{event:'failure',timingStatus:'unavailable',referenceSource:'https://private-key',failureReason:'private-key',downloadStatus:'private-key',providerStatus:200} as never)!;
 expect(JSON.stringify(invalid)).not.toContain('private-key');expect(invalid.providerStatus).toBeUndefined();
});
