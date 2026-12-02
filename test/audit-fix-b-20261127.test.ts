// Regression tests for the 2026-11-27 audit fixes (agent b): shared sync library and shared video timing
// keyed by the forgeable OpenSubtitles video hash need a second install; only human rows we built may be shared.
import {afterEach,describe,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync,writeFileSync,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {SharedSyncLibrary,type SharedSyncInput} from '../src/shared-sync.js';
import {PrivateRecords} from '../src/private-records.js';
import {SelectionRecheck,type SelectionInput} from '../src/selection-recheck.js';
import {VideoTimingService} from '../src/video-sync/service.js';
import {videoHash,type VideoReader} from '../src/video-sync/range.js';
import {MediaWorkflow} from '../src/media-workflow.js';
import {AISubtitleHTTP} from '../src/ai-http.js';
import {AITranslationService} from '../src/ai/service.js';
import {ProviderHub} from '../src/providers.js';
import {loadConfig} from '../src/config.js';

const dirs:string[]=[];
const directory=()=>{const dir=mkdtempSync(join(tmpdir(),'audit-fix-b-'));dirs.push(dir);return dir;};
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();vi.useRealTimers();for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});

const stamp=(t:number)=>{const ms=Math.round(t*1000);return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');};
let clock=10,seed=314159;const timeline=Array.from({length:90},()=>{seed=seed*16807%2147483647;clock+=2+seed%500/100;return clock;});
const srt=(offset=0,text='حوار عربي')=>timeline.map((t,i)=>`${i+1}\n${stamp(t+offset)} --> ${stamp(t+offset+1)}\n${text} ${i}`).join('\n\n');
const config=()=>loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example',VERIFY:'false'});
const row:Omit<SharedSyncInput,'owner'>={mediaId:'tt123',mediaType:'movie',videoHash:'0123456789abcdef',release:'Movie.2026.1080p.WEB-DL.mkv',body:srt(),agreement:1,corrected:true,offset:-2,rate:1};
const visible=(library:SharedSyncLibrary,hash=row.videoHash)=>library.shared(config(),{id:row.mediaId,type:'movie'},hash).subtitles;

describe('shared sync library: a row from one install is pending until another agrees',()=>{
 it('does not serve one install\'s row to anyone, even when it republishes or uses the same TorBox account',()=>{
  const library=new SharedSyncLibrary(directory());
  const first=library.publish({...row,owner:'install-a',account:'torbox-1'})!;
  expect(first.pending).toBe(true);
  expect(visible(library)).toEqual([]);expect(library.forMedia(row.mediaId)).toEqual([]);expect(library.latest('movie')).toEqual([]);expect(library.all()).toEqual([]);
  expect(library.get(first.id)).toBeUndefined();expect(library.get(first.id,{pending:true})?.body).toBe(row.body);expect(library.revision()).toBe(0);
  expect(library.publish({...row,owner:'install-a',account:'torbox-1'})?.pending).toBe(true);
  // A second install on the same TorBox account is the same video source, not a second opinion.
  expect(library.publish({...row,owner:'install-b',account:'torbox-1'})?.pending).toBe(true);
  expect(visible(library)).toEqual([]);
  const shared=library.publish({...row,owner:'install-c',account:'torbox-2'})!;
  expect(shared.pending).toBeUndefined();expect(visible(library)).toHaveLength(1);expect(library.get(shared.id)?.body).toBe(row.body);
 });
 it('accepts an agreeing shift from another install (offset within 0.3 s, rate within 0.001) and refuses a different one',()=>{
  const library=new SharedSyncLibrary(directory());
  library.publish({...row,owner:'install-a'});
  expect(library.publish({...row,owner:'install-b',body:srt(0,'نص آخر'),offset:-3,rate:1})?.pending).toBe(true);
  expect(library.publish({...row,owner:'install-c',body:srt(0,'نص ثالث'),offset:-2,rate:1.01})?.pending).toBe(true);
  expect(visible(library)).toEqual([]);
  const agreeing=library.publish({...row,owner:'install-d',body:srt(0,'نص رابع'),offset:-1.8,rate:1.0005})!;
  expect(agreeing.pending).toBeUndefined();expect(visible(library).map(r=>r.id)).toEqual(['shared-sync:'+agreeing.id]);
 });
 it('does not let the first writer win silently: an equal-agreement conflict needs more installs to replace the shared row',()=>{
  const library=new SharedSyncLibrary(directory()),log=vi.spyOn(console,'log').mockImplementation(()=>{});
  library.publish({...row,owner:'honest-1'});const honest=library.publish({...row,owner:'honest-2'})!;expect(honest.pending).toBeUndefined();
  const forged={...row,body:srt(0,'نص مزور'),offset:20};
  expect(library.publish({...forged,owner:'forger-1'})?.pending).toBe(true);
  expect(library.publish({...forged,owner:'forger-2'})?.pending).toBe(true);
  expect(log).toHaveBeenCalledWith(expect.stringContaining('shared_sync_conflict'));
  expect(visible(library).map(r=>r.id)).toEqual(['shared-sync:'+honest.id]);
  // A third install agreeing with the challenger outweighs the two behind the shared row.
  const third=library.publish({...forged,owner:'forger-3'})!;expect(third.pending).toBeUndefined();
  expect(visible(library).map(r=>r.id)).toEqual(['shared-sync:'+third.id]);
 });
 it('lets a corroborated higher agreement replace the shared row but not a single install\'s',()=>{
  const library=new SharedSyncLibrary(directory());
  library.publish({...row,owner:'a',agreement:.8});const low=library.publish({...row,owner:'b',agreement:.8})!;
  const better={...row,body:srt(0,'أفضل'),offset:5,agreement:.95};
  expect(library.publish({...better,owner:'c'})?.pending).toBe(true);expect(visible(library).map(r=>r.id)).toEqual(['shared-sync:'+low.id]);
  const replaced=library.publish({...better,owner:'d'})!;expect(visible(library).map(r=>r.id)).toEqual(['shared-sync:'+replaced.id]);
 });
 it('stores only salted owner and account digests',()=>{
  const dir=directory(),library=new SharedSyncLibrary(dir);library.publish({...row,owner:'secret-install-token',account:'secret-torbox-key'});
  const db=new DatabaseSync(join(dir,'library.sqlite'));const saved=db.prepare('SELECT ownerDigest,accountDigest,metadata FROM files').get()!;db.close();
  const plain=(s:string)=>createHash('sha256').update(s).digest('hex');
  expect(saved.ownerDigest).toMatch(/^[a-f0-9]{64}$/);expect(saved.ownerDigest).not.toBe(plain('secret-install-token'));expect(saved.accountDigest).not.toBe(plain('secret-torbox-key'));
  expect(JSON.stringify(saved)).not.toMatch(/secret-install-token|secret-torbox-key/);
 });
 it('requires a publisher',()=>{
  const library=new SharedSyncLibrary(directory());
  expect(()=>library.publish({...row} as SharedSyncInput)).toThrow();
 });
});

const machine=['القرف المقدس','أنا لا أعطي القرف','ط ط ط','حوار تجريبي'].map((text,i)=>`${i+1}\n00:00:${50+i},000 --> 00:00:${50+i},900\n${text}\n`).join('\n');
describe('stored rows are re-checked against the current publish rules',()=>{
 it('retires stored machine translations and invalid files once, and keeps owner-less legacy rows shared',()=>{
  const dir=directory();mkdirSync(dir,{recursive:true});
  // A library written by the previous release (no owner/pending columns, no schema version).
  const db=new DatabaseSync(join(dir,'library.sqlite'));
  db.exec(`CREATE TABLE files(id TEXT PRIMARY KEY,mediaId TEXT NOT NULL,mediaType TEXT NOT NULL,videoHash TEXT NOT NULL,createdAt REAL NOT NULL,agreement REAL NOT NULL,bytes INTEGER NOT NULL,metadata TEXT NOT NULL,retiredUntil REAL);
   CREATE TABLE state(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL);INSERT INTO state VALUES(1,3);`);
  const put=(id:string,body:string,videoHash:string,releaseDetails='Movie.2026.1080p.WEB-DL.mkv')=>{
   const metadata={id,mediaId:'tt123',mediaType:'movie',videoHash,release:'Movie.srt',agreement:1,createdAt:Date.now()-1000,corrected:true,releaseDetails,bytes:Buffer.byteLength(body),contentHash:createHash('sha256').update(body).digest('hex')};
   writeFileSync(join(dir,id+'.srt'),body);db.prepare('INSERT INTO files VALUES(?,?,?,?,?,?,?,?,NULL)').run(id,'tt123','movie',videoHash,metadata.createdAt,1,metadata.bytes,JSON.stringify(metadata));
  };
  put('a'.repeat(64),srt(),'0000000000000001','/home/user/Downloads/Movie.2026.1080p.WEB-DL.mkv');put('b'.repeat(64),machine,'0000000000000002');put('c'.repeat(64),'not a subtitle','0000000000000003');
  db.close();
  const library=new SharedSyncLibrary(dir);
  expect(library.all().map(f=>f.id)).toEqual(['a'.repeat(64)]);expect(library.get('b'.repeat(64))).toBeUndefined();
  expect(library.get('a'.repeat(64))?.releaseDetails).toBe('Movie.2026.1080p.WEB-DL.mkv');
  expect(visible(library,'0000000000000001')).toHaveLength(1);
  // The pass runs once: a later row is not re-scanned on every start, and the kept row stays.
  expect(new SharedSyncLibrary(dir).all()).toHaveLength(1);
 });
 it('imports legacy encrypted records only when they pass the publish checks, without directory paths',()=>{
  const dir=directory(),records=new PrivateRecords(dir);
  const file=(id:string,body:string,videoHash:string)=>({id,mediaId:'tt123',mediaType:'movie' as const,videoHash,release:'Movie.srt',releaseDetails:'C:\\Users\\me\\Movie.2026.2160p.WEB-DL.mkv',body,agreement:1,createdAt:Date.now()-1000,corrected:true});
  records.put('d'.repeat(64),file('d'.repeat(64),srt(),'0000000000000004'));records.put('e'.repeat(64),file('e'.repeat(64),machine,'0000000000000005'));records.put('f'.repeat(64),file('f'.repeat(64),'garbage','0000000000000006'));
  const library=new SharedSyncLibrary(dir);
  expect(library.all().map(f=>f.id)).toEqual(['d'.repeat(64)]);expect(library.get('d'.repeat(64))?.releaseDetails).toBe('Movie.2026.2160p.WEB-DL.mkv');
  expect(new PrivateRecords(dir).ids()).toEqual([]);
 });
});

describe('/select shares only the delivered body when that file is our own human row',()=>{
 const owner='a'.repeat(32),reference={timeline,source:'embedded' as const,method:'mkv-index' as const,bytesRead:100,trusted:true};
 const base:SelectionInput={owner,mediaId:'tt1',type:'movie',extras:{filename:'Video.mkv',videoHash:'0123456789abcdef'},original:srt(5),shareable:true,fallback:{offset:0,rate:1,flags:'a'},filename:'Movie.srt',language:'ar'};
 const store=(load?:(url:string)=>Promise<any>)=>{
  const timing=new VideoTimingService();vi.spyOn(timing,'cached').mockReturnValue({extras:base.extras,reference,status:'ready'});
  return new SelectionRecheck(timing,()=>({...loadConfig({PUBLIC_MODE:'true'}),torboxApiKey:'k'}),undefined,undefined,load?(url)=>load(url):undefined);
 };
 const id=(path:string)=>path.split('/')[2]!.replace('.srt','');
 const failing=async(url:string)=>url.includes('picked')?{verification:{ok:false,status:502}}:{verification:{ok:true,status:200},content:srt(5,'نص احتياطي')};
 it('a backup from the install\'s own addon is not shareable, an own backup is',async()=>{
  const ticket={...base,original:'',sourceUrl:'https://p.example/picked.srt',backupUrls:['https://addon.example/backup.srt']};
  const s1=store(failing),r1=await s1.download(id(s1.ticket(ticket)!));
  expect(r1).toMatchObject({timingStatus:'corrected',shareable:false});expect(r1!.body).toContain('نص احتياطي');
  const s2=store(failing),r2=await s2.download(id(s2.ticket({...ticket,shareableBackups:['https://addon.example/backup.srt']})!));
  expect(r2).toMatchObject({timingStatus:'corrected',shareable:true});
  // A shareable list never adds URLs that are not backups.
  const s3=store(failing);expect(s3.get(id(s3.ticket({...ticket,shareableBackups:['https://other.example/x.srt']})!))?.shareableBackups).toBeUndefined();
 });
 it('an alternative served in place of the picked file carries its own flag',async()=>{
  const incompatible=timeline.map((t,i)=>`${i+1}\n${stamp(t+(i<45?3:-7))} --> ${stamp(t+(i<45?3:-7)+1)}\nحوار مختلف ${i}`).join('\n\n');
  const s=store(),served=await s.download(id(s.ticket({...base,original:incompatible,alternatives:[{original:srt(5,'نص إضافة'),filename:'Addon.srt',language:'ar'}]})!));
  expect(served).toMatchObject({timingStatus:'corrected',fallbackUsed:true,shareable:false});
  const own=store(),ok=await own.download(id(own.ticket({...base,original:incompatible,alternatives:[{original:srt(5,'نص مزود'),filename:'Own.srt',language:'ar',shareable:true}]})!));
  expect(ok).toMatchObject({timingStatus:'corrected',fallbackUsed:true,shareable:true});
  const picked=store(),direct=await picked.download(id(picked.ticket(base)!));
  expect(direct).toMatchObject({timingStatus:'corrected',shareable:true});
  const unflagged=store(),plain=await unflagged.download(id(unflagged.ticket({...base,shareable:undefined})!));
  expect(plain).toMatchObject({timingStatus:'corrected',shareable:false});
 });
});

describe('website sync: trust and per-install results',()=>{
 const owner='a'.repeat(32);
 const setup=()=>{
  const dir=directory();vi.stubEnv('CONFIG_DIR',join(dir,'configs'));
  const service=new AITranslationService({cacheDir:dir}),cfg=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'});
  const providers=new ProviderHub(),resolve=(id:string)=>id===owner?cfg:null,ai=new AISubtitleHTTP(cfg,providers,{service,resolve,dailyLimit:20});
  const wyzieFallback={downloadOwned:vi.fn(async()=>srt())};
  const handler=new MediaWorkflow(cfg,providers,ai,resolve,{service,syncBudgetDir:join(dir,'sync-usage'),requestsDir:join(dir,'requests'),syncLibrary:new SharedSyncLibrary(join(dir,'shared-sync')),wyzieFallback} as any);
  return {handler,service,cfg};
 };
 it('treats only our own human provider rows and library files as shareable',async()=>{
  const {handler,service,cfg}=setup(),source=(handler as any);
  const trust=async(raw:Record<string,unknown>)=>{const token='t'.repeat(31)+Math.random().toString(36).slice(2,3);source.sources.set(token,{owner,config:cfg,raw:{id:'x',lang:'ar',url:'https://subs.example/file/x.srt',...raw},media:{id:'tt1',type:'movie'},expires:Date.now()+60000,body:srt()});return (await source.subtitleSource(owner,cfg,{sourceToken:token})).trusted;};
  expect(await trust({origin:'first-party'})).toBe(true);
  expect(await trust({origin:'builtin'})).toBe(true);
  expect(await trust({origin:'user-addon'})).toBe(false);
  expect(await trust({})).toBe(false);
  expect(await trust({origin:'first-party',machineTranslated:true})).toBe(false);
  expect(await trust({origin:'builtin',sharedAi:true})).toBe(false);
  expect(await trust({origin:'builtin',source:'Embedded text'})).toBe(false);
  // Public AI translations and Wyzie AI files are not human subtitles: never for the shared library.
  vi.spyOn(service,'lookup').mockResolvedValue({public:true,srt:srt(),metadata:{mediaId:'tt1'},scopeHash:''} as any);
  expect((await source.subtitleSource(owner,cfg,{subtitleId:'f'.repeat(32)})).trusted).toBe(false);
  expect((await source.subtitleSource(owner,cfg,{subtitleId:'wyzie:abc'})).trusted).toBe(false);
 });
});

it('keeps anonymous browse metadata lookups apart from install-holder lookups',()=>{
 const dir=directory(),cfg=loadConfig({PUBLIC_MODE:'true'}),providers=new ProviderHub(),service=new AITranslationService({cacheDir:dir});
 const handler=new MediaWorkflow(cfg,providers,new AISubtitleHTTP(cfg,providers,{service,resolve:()=>null}),()=>null,{service,syncBudgetDir:join(dir,'u'),requestsDir:join(dir,'r'),syncLibrary:new SharedSyncLibrary(join(dir,'s'))} as any) as any;
 expect(handler.browseMetadata).toBeDefined();expect(handler.browseMetadata).not.toBe(handler.metadata);
});

describe('shared video timing needs two TorBox accounts',()=>{
 const SIZE=1000000,HEAD=Buffer.alloc(65536),TAIL=Buffer.alloc(65536);HEAD.writeBigUInt64LE(42n);TAIL.writeBigUInt64LE(13n);
 const HASH=videoHash(SIZE,HEAD,TAIL),hint={filename:'Example.mkv',videoSize:SIZE,videoHash:HASH};
 const cfg=(key:string)=>({...loadConfig({PUBLIC_MODE:'true',AUTO_SHIFT:'true'}),torboxApiKey:key});
 const good=Array.from({length:70},(_,i)=>i*11+10),forged=good.map(t=>t+7);
 const make=(dir:string,timelines:Record<string,number[]>,extra:Record<string,unknown>={})=>{
  let current='';
  const read=vi.fn(async(from:number)=>({bytes:from===0?HEAD:TAIL,size:SIZE,url:'https://cdn.torbox.app/'+current}));
  const reader=()=>({read,close:vi.fn(),bytesRead:131072}) as unknown as VideoReader;
  const files=vi.fn(async(config:{torboxApiKey?:string})=>{current=config.torboxApiKey??'';return [{url:'https://cdn.torbox.app/'+current,name:'Example.mkv',size:SIZE,source:'torbox' as const}];});
  const indexed=vi.fn(async()=>[{order:0,codec:'S_TEXT/UTF8',language:'eng',forced:false,durationSeconds:800,cues:(timelines[current]??good).map(t=>({start:t*1000,end:t*1000+1000,text:''}))}]);
  return {files,service:()=>new VideoTimingService({cacheDir:dir,reader,findFiles:files as any,indexed,sample:vi.fn(async()=>null),...extra})};
 };
 it('one account\'s read (possibly a forged file) is never served to another install',async()=>{
  const dir=directory(),f=make(dir,{attacker:forged});
  expect(await f.service().reference(cfg('attacker'),hint,'movie','tt1')).toMatchObject({timeline:forged,trusted:true});
  const victim=await f.service().reference(cfg('victim'),hint,'movie','tt2');
  expect(victim).toMatchObject({timeline:good});expect(f.files).toHaveBeenCalledTimes(2);
  // Disagreeing reads are not shared either: a third install reads its own file.
  expect(f.service().peek({...cfg('x'),torboxApiKey:undefined},hint,'movie','tt1')).toBeNull();
  expect(await f.service().reference(cfg('third'),hint,'movie','tt1')).toMatchObject({timeline:good});expect(f.files).toHaveBeenCalledTimes(3);
  // victim and third agree: now shared with everyone, and the forged timeline never is.
  expect(f.service().peek({...cfg('x'),torboxApiKey:undefined},hint,'movie','tt1')).toMatchObject({timeline:good});
  expect(f.service().peek(cfg('attacker'),hint,'movie','tt1')).toMatchObject({timeline:good});
 });
 it('a shared reference is not served for a reported size it was not read at',async()=>{
  const dir=directory(),f=make(dir,{});
  await f.service().reference(cfg('a'),hint,'movie','tt1');await f.service().reference(cfg('b'),hint,'movie','tt1');
  expect(f.service().peek(cfg('c'),hint,'movie','tt1')).toMatchObject({timeline:good,videoSize:SIZE});
  expect(f.service().peek(cfg('c'),{...hint,videoSize:SIZE*3},'movie','tt1')).toBeNull();
 });
 it('background sampling keeps its result with the account that read it',async()=>{
  const dir=directory(),sampled=Array.from({length:80},(_,i)=>60+i*40);
  const read=vi.fn(async(from:number)=>({bytes:from===0?HEAD:TAIL,size:SIZE,url:'https://cdn.torbox.app/x'}));
  const reader=()=>({read,close:vi.fn(),bytesRead:131072,remainingBytes:32*1024*1024-131072}) as unknown as VideoReader;
  const files=vi.fn(async()=>[{url:'https://cdn.torbox.app/x',name:'Example.mkv',size:SIZE,source:'torbox' as const}]);
  const sample=vi.fn((async(_r:unknown,_u:string,_s:number,_d:number,options?:{budgetBytes?:number;onBudget?:(e:number,d:number)=>void})=>{if(options?.budgetBytes!==undefined){options.onBudget?.(800_000_000,6780);return null;}return sampled;}) as never);
  const report=vi.fn(),service=new VideoTimingService({cacheDir:dir,reader,findFiles:files,indexed:vi.fn(async()=>[]),sample,onDiagnostic:report,backgroundSampling:true});
  expect(await service.reference(cfg('attacker'),hint,'movie','tt1')).toBeNull();
  await vi.waitFor(()=>expect(report).toHaveBeenCalledWith(expect.objectContaining({event:'video_timing_ready',background:true})));
  expect(service.peek(cfg('attacker'),hint,'movie','tt1')).toMatchObject({timeline:sampled});
  expect(service.peek(cfg('victim'),hint,'movie','tt1')).toBeNull();
  expect(new VideoTimingService({cacheDir:dir}).peek({...cfg('x'),torboxApiKey:undefined},hint,'movie','tt1')).toBeNull();
 });
});
