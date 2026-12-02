// Regression tests from the 2026-11-06 security audit (were proofs of the bug; now assert the fix).
import {afterEach,it,expect,vi} from 'vitest';
import {Readable} from 'node:stream';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MediaWorkflow} from '../src/media-workflow.js';
import {AISubtitleHTTP} from '../src/ai-http.js';
import {AITranslationService} from '../src/ai/service.js';
import {ProviderHub} from '../src/providers.js';
import {loadConfig} from '../src/config.js';
import {SharedSyncLibrary} from '../src/shared-sync.js';
const dirs:string[]=[];afterEach(async()=>{vi.restoreAllMocks();vi.unstubAllEnvs();await Promise.all(dirs.splice(0).map(d=>rm(d,{recursive:true,force:true})));});
const owner='a'.repeat(32);
async function call(handler:MediaWorkflow,path:string,method='GET',body?:unknown){const req=Readable.from(body?[JSON.stringify(body)]:[]) as unknown as IncomingMessage;req.method=method;req.headers={host:'subs.example'};let status=0,text='';const res={writeHead:(c:number)=>status=c,setHeader:vi.fn(),end:(s?:string)=>text=s||''} as unknown as ServerResponse;await handler.handle(req,res,new URL(path,'https://subs.example'));let data;try{data=JSON.parse(text);}catch{data=text;}return{status,data};}
it('ISO-3: website sync publishes a trusted subtitle of one title under any caller-chosen mediaId',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'iso-target-'));dirs.push(dir);vi.stubEnv('CONFIG_DIR',join(dir,'configs'));
 const service=new AITranslationService({cacheDir:dir});
 const config={...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'})};
 const providers=new ProviderHub(),resolve=(id:string)=>id===owner?config:null;
 const ai=new AISubtitleHTTP(config,providers,{service,resolve,dailyLimit:20});
 const library=new SharedSyncLibrary(join(dir,'shared-sync'));
 const handler=new MediaWorkflow(config,providers,ai,resolve,{service,syncBudgetDir:join(dir,'sync-usage'),requestsDir:join(dir,'requests'),syncLibrary:library} as any);
 const {VideoReader}=await import('../src/video-sync/range.js');const {VideoTimingService}=await import('../src/video-sync/service.js');
 vi.spyOn(VideoReader.prototype,'read').mockResolvedValue({bytes:Buffer.alloc(65536),size:1048576,url:'https://store-1.tb-cdn.earth/Other.Movie.2160p.WEB-DL.mkv'});
 let time=20,seed=17;const timeline=Array.from({length:80},()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;time+=2+seed%17;return time;});
 const fmt=(s:number)=>`${String(Math.floor(s/3600)).padStart(2,'0')}:${String(Math.floor(s/60)%60).padStart(2,'0')}:${String(s%60).padStart(2,'0')},000`;
 const body=timeline.map((s,i)=>`${i+1}\n${fmt(s+3)} --> ${fmt(s+4)}\nحوار فيلم آخر ${i}\n`).join('\n');
 vi.spyOn(VideoTimingService.prototype,'reference').mockResolvedValue({timeline,source:'embedded',method:'mkv-index',bytesRead:131072});
 // A legitimate library file for movie tt0000111 (some other video hash).
 const seedRow={mediaId:'tt0000111',mediaType:'movie' as const,videoHash:'1111111111111111',release:'Movie.A.mkv',body,agreement:.9,corrected:true};library.publish({...seedRow,owner:'seed-install-1'});const seedFile=library.publish({...seedRow,owner:'seed-install-2'})!;
 const result=await call(handler,`/u/${owner}/api/subtitles/sync`,'POST',{streamUrl:'https://store-1.tb-cdn.earth/Other.Movie.2160p.WEB-DL.mkv',subtitleId:'sync:'+seedFile.id,mediaId:'tt9999999',type:'movie'});
 const forVictimTitle=library.forMedia('tt9999999','movie');
 expect(forVictimTitle.length).toBe(0);
 const candidates=await library.candidates(config as any,{id:'tt9999999',type:'movie'},{filename:'Victim.Title.2160p.WEB-DL.mkv',videoHash:'2222222222222222'});
 expect(candidates.subtitles.length).toBe(0);
});
