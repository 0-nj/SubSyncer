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
 for(let i=0;i<15;i++)store.record(owner,{event:'selection',timingStatus:'unconfirmed'});expect(store.list(owner)).toHaveLength(17); // every report of the last 24 hours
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

it('every code is found by itself for 24 hours, with settings (no keys), sources and logged problems; deleting the install drops them',async()=>{
 const {mkdtempSync}=await import('node:fs');const {tmpdir}=await import('node:os');const {join}=await import('node:path');
 const {supportSettings}=await import('../src/support-settings.js');
 const dir=mkdtempSync(join(tmpdir(),'support-')),store=new SupportDiagnostics(dir),owner='e'.repeat(32);
 const config={language:'ro',resultLocale:'en',upstreams:['https://opensubtitles-v3.strem.io','https://addon.example/secret-token-abcdefghijklmnopqrstuvwxyz/manifest.json'],subsroApiKey:'SECRET-SUBSRO',subdlApiKey:'',realdebridApiKey:'SECRET-RD',streamAddons:['https://aio.example/stremio/SECRET-AIO/manifest.json'],aiEnabled:true,aiProvider:'gemini',aiApiKey:'SECRET-AI',aiModel:'gemini-2.5-flash'} as never;
 const codes=[];for(let i=0;i<30;i++)codes.push(store.record(owner,{event:'playback',timingStatus:'unavailable'},'Stremio/5.0.1',{settings:supportSettings(config),sources:[{name:'Subs.ro',status:'error',rows:0,problem:'Subs.ro rejected the key; check it in setup'}],trail:[{event:'source_search_failed',source:'Subs.ro',status:400}]})!.supportCode);
 const found=store.lookup(codes[0]!.toLowerCase()) as any;
 expect(found.settings).toMatchObject({language:'ro',sources:['Subs.ro'],sync:['Real-Debrid'],streamAddons:['aio.example'],addons:['addon.example'],ai:{enabled:true,provider:'gemini'}});
 expect(found.sources[0].problem).toContain('rejected the key');expect(found.trail[0]).toMatchObject({source:'Subs.ro',status:400});expect(found.install).toMatch(/^[\w-]+$/);
 const json=JSON.stringify(found);for(const secret of ['SECRET','secret-token',owner])expect(json).not.toContain(secret);
 expect(store.lookup('SS-0000000000000000')).toBeUndefined();expect(store.lookup('nonsense')).toBeUndefined();
 expect(store.lookup(codes[0]!,Date.now()+25*3600000)).toBeUndefined();
 store.prune(Date.now()+25*3600000);expect(new SupportDiagnostics(dir).lookup(codes[29]!)).toBeUndefined();
 const again=store.record(owner,{event:'playback',timingStatus:'ready'})!.supportCode;expect(store.lookup(again)).toBeDefined();
 store.forget(owner);expect(store.lookup(again)).toBeUndefined();
});

it('lists one install\'s codes of the last 24 hours, newest first, and fills the install of rows saved before the column', async () => {
 const {mkdtempSync}=await import('node:fs');const {tmpdir}=await import('node:os');const {join}=await import('node:path');const {DatabaseSync}=await import('node:sqlite');
 const {adminUserId}=await import('../src/admin-id.js');
 const dir=mkdtempSync(join(tmpdir(),'support-list-')),owner='f'.repeat(32),other='g'.repeat(32);
 // Old layout (no install column) with one row in it.
 const first=new SupportDiagnostics(dir);const old=first.record(owner,{event:'playback',timingStatus:'ready'})!.supportCode;
 const db=new DatabaseSync(join(dir,'codes','codes.sqlite'));db.exec('DROP INDEX codes_install');db.exec('ALTER TABLE codes DROP COLUMN install');db.close();
 const store=new SupportDiagnostics(dir);
 const a=store.record(owner,{event:'selection',timingStatus:'corrected'})!.supportCode;store.record(other,{event:'playback',timingStatus:'ready'});
 const list=store.listInstall(adminUserId(owner));
 expect(new Set(list.map(r=>r.supportCode))).toEqual(new Set([a,old]));
 expect(list.every(r=>r.install===adminUserId(owner))).toBe(true);
 expect(store.listInstall('not-an-id')).toEqual([]);
 expect(store.listInstall(adminUserId(owner),Date.now()+25*3600000)).toEqual([]);
});
