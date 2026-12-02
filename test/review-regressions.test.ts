import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Readable} from 'node:stream';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {SharedSyncLibrary} from '../src/shared-sync.js';
import {SubtitleBodyCache} from '../src/subtitle-body-cache.js';
import {PrivateRecords} from '../src/private-records.js';
import {readJsonBody} from '../src/request-body.js';
import {cleanupCues} from '../src/shift/cleanup.js';
import {fixOverlaps,renderCues} from '../src/shift/overlap.js';
import {parseAISubtitles} from '../src/ai/subtitles.js';
import {inspectContent} from '../src/verify/fetch.js';
import {applyShift} from '../src/shift/rewrite.js';
import {AdminAuth} from '../src/admin-auth.js';
import {scryptSync} from 'node:crypto';
import {AISubtitleHTTP} from '../src/ai-http.js';
import {AITranslationService} from '../src/ai/service.js';
import {ProviderHub} from '../src/providers.js';
import {loadConfig} from '../src/config.js';

const dirs:string[]=[];
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});
const directory=()=>{const dir=mkdtempSync(join(tmpdir(),'subsyncer-review-test-'));dirs.push(dir);return dir;};
const body='1\n00:00:10,000 --> 00:00:12,000\nمرحبا\n';
const input={mediaId:'tt123',mediaType:'movie' as const,videoHash:'0123456789abcdef',release:'Movie.1080p.WEB-DL.mkv',body,agreement:.9,corrected:true};
// Two installs agree, so the row is shared (one install alone leaves it pending).
const share=(library:SharedSyncLibrary,value:typeof input)=>{library.publish({...value,owner:'install-1'});return library.publish({...value,owner:'install-2'});};

it('stores shared bodies and metadata on disk and loads only requested bodies into the byte cache',()=>{
 const dir=directory(),cache=new SubtitleBodyCache(1000),library=new SharedSyncLibrary(dir,{cache});
 const saved=share(library,input)!;expect(existsSync(join(dir,saved.id+'.srt'))).toBe(true);
 expect(readFileSync(join(dir,saved.id+'.srt'),'utf8')).toBe(body);
 expect(library.all()[0]).not.toHaveProperty('body');
 const db=new DatabaseSync(join(dir,'library.sqlite'));const record=db.prepare('SELECT metadata FROM files WHERE id=?').get(saved.id)!;
 expect(JSON.parse(String(record.metadata))).toMatchObject({id:saved.id,bytes:Buffer.byteLength(body)});expect(String(record.metadata)).not.toContain('مرحبا');db.close();
 const freshCache=new SubtitleBodyCache(1000),reopened=new SharedSyncLibrary(dir,{cache:freshCache});
 expect(freshCache.sizeBytes).toBe(0);expect(reopened.latest('movie')[0]?.id).toBe(saved.id);expect(freshCache.sizeBytes).toBe(0);
 expect(reopened.get(saved.id)?.body).toBe(body);expect(freshCache.sizeBytes).toBe(Buffer.byteLength(body));
});

it('migrates encrypted shared subtitles without changing existing download IDs',()=>{
 const dir=directory(),seed=share(new SharedSyncLibrary(directory()),input)!;
 new PrivateRecords(dir).put(seed.id,seed);
 const library=new SharedSyncLibrary(dir);
 expect(library.get(seed.id)).toEqual(seed);expect(new PrivateRecords(dir).get(seed.id)).toBeUndefined();
 expect(new SharedSyncLibrary(dir).get(seed.id)).toEqual(seed);
});

it('evicts oldest disk files and their cache entries when the configured disk budget is reached',()=>{
 const dir=directory(),cache=new SubtitleBodyCache(1000),library=new SharedSyncLibrary(dir,{maxBytes:Buffer.byteLength(body)*2,cache});
 let at=Date.now();vi.spyOn(Date,'now').mockImplementation(()=>at++);
 const one=share(library,input)!;const two=share(library,{...input,videoHash:'0000000000000002'})!;
 const three=share(library,{...input,videoHash:'0000000000000003'})!;
 expect(library.get(one.id)).toBeUndefined();expect(existsSync(join(dir,one.id+'.srt'))).toBe(false);
 expect(library.get(two.id)).toBeDefined();expect(library.get(three.id)).toBeDefined();expect(cache.sizeBytes).toBeLessThanOrEqual(Buffer.byteLength(body)*2);
});

it('bounds cached UTF-8 bytes and evicts the least recently used subtitle',()=>{
 const cache=new SubtitleBodyCache(8);cache.set('one','مرح');cache.set('two','ab');expect(cache.sizeBytes).toBe(8);
 cache.get('one');cache.set('three','xy');expect(cache.get('two')).toBeUndefined();expect(cache.get('one')).toBe('مرح');
 cache.set('oversized','x'.repeat(9));expect(cache.get('oversized')).toBeUndefined();expect(cache.sizeBytes).toBeLessThanOrEqual(8);
});

it('preserves Arabic and emoji when each UTF-8 byte arrives in a separate request chunk',async()=>{
 const input={title:'مرحبا 🌍',subtitle:'الرقم 2026'},bytes=Buffer.from(JSON.stringify(input));
 expect(await readJsonBody(Readable.from([...bytes].map(b=>Buffer.from([b]))) as IncomingMessage,bytes.length)).toEqual(input);
 await expect(readJsonBody(Readable.from([bytes]) as IncomingMessage,bytes.length-1)).rejects.toThrow('Request too large');
});

it('preserves numeric dialogue during default cleanup and overlap repair',()=>{
 const content='1\n00:00:10,000 --> 00:00:12,000\n2026\n\n2\n00:00:11,000 --> 00:00:13,000\nمرحبا\n';
 const clean=cleanupCues(content,{removeHearingImpaired:true,fixUppercase:true,fixOcr:true}).content;
 expect(parseAISubtitles(clean)[0]?.text).toBe('2026');
 expect(parseAISubtitles(fixOverlaps(clean).content).some(c=>c.text.includes('2026'))).toBe(true);
});

it('verifies and shifts short WebVTT timestamps without changing clock times in dialogue',()=>{
 const vtt='WEBVTT\n\n00:10.000 --> 00:12.000\nMeet at 00:10:00.000\n';
 expect(inspectContent(Buffer.from(vtt)).verification.ok).toBe(true);
 const shifted=applyShift(vtt,{offset:2.5,rate:1});expect(parseAISubtitles(shifted)[0]?.start).toBe(12500);expect(shifted).toContain('Meet at 00:10:00.000');
 const cleaned=cleanupCues(shifted,{removeHearingImpaired:true,fixUppercase:true,fixOcr:true}).content;
 expect(cleaned.startsWith('WEBVTT\n\n')).toBe(true);expect(parseAISubtitles(cleaned)[0]?.start).toBe(12500);
 expect(renderCues([{start:1.9996,end:59.9996,text:'Test'}],false)).toContain('00:00:02,000 --> 00:01:00,000');
});

it('isolates admin failures by verified client IP behind a configured proxy',async()=>{
 vi.stubEnv('REQUEST_TRUSTED_PROXIES','127.0.0.1');
 const salt='a'.repeat(32),passwordHash=salt+':'+scryptSync('password',Buffer.from(salt,'hex'),64).toString('hex');
 const auth=new AdminAuth(false,{username:'admin',passwordHash,sessionSecret:'b'.repeat(64)});
 const req=(ip:string)=>({socket:{remoteAddress:'127.0.0.1'},headers:{'x-forwarded-for':ip}} as unknown as IncomingMessage);
 for(let i=0;i<12;i++)await auth.login(req('8.8.8.8'),{} as ServerResponse,{username:'wrong'});
 expect(await auth.login(req('8.8.8.8'),{} as ServerResponse,{username:'wrong'})).toBe('limited');
 expect(await auth.login(req('1.1.1.1'),{setHeader(){}} as unknown as ServerResponse,{username:'admin',password:'password'})).toBe('ok');
});

it('counts every queued job beyond the five displayed rows and reserves concurrent batch admission',async()=>{
 const dir=directory(),owner='a'.repeat(32),config={...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),ai:{provider:'gemini' as const,apiKey:'test-key',model:'gemini-test',sourceLanguage:'auto',targetLanguage:'ar',sharePublic:true}};
 const service=new AITranslationService({cacheDir:join(dir,'artifacts')});let finish!:()=>void;const hold=new Promise<void>(r=>finish=r);
 vi.spyOn(service,'translate').mockImplementation(async()=>{await hold;return{id:'x'.repeat(32),key:'a'.repeat(64),srt:body,createdAt:Date.now(),provider:'gemini',model:'gemini-test',sourceLanguage:'en',targetLanguage:'ar',public:true,metadata:{},cueCount:1,contentHash:'a'.repeat(64),timingHash:'a'.repeat(64),scopeHash:'a'.repeat(64),cacheHit:false};});
 const handler=new AISubtitleHTTP(config,new ProviderHub(),{service,resolve:()=>config,stateDir:join(dir,'state')});
 const jobs=Array.from({length:8},(_,i)=>handler.enqueue(owner,config,body,{title:'Job '+i}));
 expect(handler.activity(owner)).toHaveLength(5);expect(handler.activeCount(owner)).toBe(8);
 const release=handler.reserveQueue(owner,2,10);expect(()=>handler.reserveQueue(owner,1,10)).toThrow('queued jobs');release();
 const next=handler.reserveQueue(owner,1,10);next();
 finish();await vi.waitFor(()=>expect(handler.activeCount(owner)).toBe(0));
 const records=new PrivateRecords(join(dir,'state','jobs'));expect(records.get(jobs[0]!.id)).toBeDefined();
 const later=Date.now()+8*86400000;vi.spyOn(Date,'now').mockReturnValue(later);
 handler.enqueue(owner,config,body,{title:'Next week'});expect(records.get(jobs[0]!.id)).toBeUndefined();
 await vi.waitFor(()=>expect(handler.activeCount(owner)).toBe(0));
});
