// Regression tests from the 2026-11-06 security audit (were proofs of the bug; now assert the fix).
import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {createHash,randomBytes} from 'node:crypto';
import type {AddressInfo} from 'node:net';
import {createApp} from '../src/server.js';
import {loadConfig} from '../src/config.js';
import {UserConfigStore,validateUserConfig} from '../src/user-config.js';
import {ProviderHub} from '../src/providers.js';
import {VideoTimingService} from '../src/video-sync/service.js';
import {fetchForRequest} from '../src/upstream/fetch.js';
import {SharedSyncLibrary} from '../src/shared-sync.js';
import {AITranslationService} from '../src/ai/service.js';
import {parseAISubtitles,sha256,timingHash} from '../src/ai/subtitles.js';
import type {AIArtifact} from '../src/ai/types.js';
vi.mock('../src/upstream/fetch.js',()=>({fetchForRequest:vi.fn()}));
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();});

it('ISO-2: an install private AI upload is published to the public sync library by list-time automatic sync',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'iso-own-'));vi.stubEnv('CONFIG_DIR',join(dir,'configs'));vi.stubEnv('AI_CACHE_DIR',join(dir,'ai'));
 const users=new UserConfigStore(join(dir,'configs'));
 const owner=users.save(validateUserConfig({torboxApiKey:'owner-torbox',resultLocale:'en'}));
 const base=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),providers=new ProviderHub(),library=new SharedSyncLibrary();
 vi.spyOn(providers,'search').mockResolvedValue({subtitles:[],errors:[]});
 vi.mocked(fetchForRequest).mockResolvedValue({subtitles:[],ok:[],failed:[],resolvedPath:null});
 let t=10,seed=314159;const timeline=Array.from({length:90},()=>{seed=seed*16807%2147483647;t+=2+seed%500/100;return t;});
 const clock=(t:number)=>{const ms=Math.round(t*1000);return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');};
 const srt=timeline.map((t,i)=>`${i+1}\n${clock(t+5)} --> ${clock(t+6)}\nنص خاص مرفوع من المستخدم PRIVATE-UPLOAD ${i}`).join('\n\n')+'\n';
 // A private upload result (public:false) in the owner's own scope, as /api/ai/translate leaves it.
 const service=new AITranslationService({cacheDir:join(dir,'ai')});const cues=parseAISubtitles(srt);
 const scope=createHash('sha256').update('subsyncer-install:'+owner).digest('hex');
 const artifact:AIArtifact={id:randomBytes(24).toString('base64url'),key:randomBytes(32).toString('hex'),srt,createdAt:Date.now(),provider:'gemini',model:'auto',sourceLanguage:'auto',targetLanguage:'ar',public:false,
  metadata:{mediaId:'tt1',mediaType:'movie',title:'My.Private.Upload.srt',source:'upload'},cueCount:cues.length,contentHash:sha256(srt),timingHash:timingHash(cues),scopeHash:sha256(scope),cacheHit:false};
 await (service as any).cache.put(artifact);
 expect((await service.ownForMedia(scope,'tt1','movie')).length).toBe(1);
 expect(await service.publicForMedia('tt1','movie')).toEqual([]);
 const extras={filename:'Popular.Movie.2160p.WEB-DL.mkv',videoHash:'0123456789abcdef'};
 const reference={timeline,source:'embedded' as const,method:'mkv-index' as const,bytesRead:100,trusted:true};
 vi.spyOn(VideoTimingService.prototype,'cached').mockImplementation(()=>({extras,reference,status:'ready'}));
 vi.spyOn(VideoTimingService.prototype,'peek').mockImplementation(()=>reference);
 vi.spyOn(VideoTimingService.prototype,'prepare').mockResolvedValue({extras,reference,status:'ready'});
 vi.spyOn(VideoTimingService.prototype,'reference').mockResolvedValue(reference);
 const server=createServer(createApp(base,{users,providers,syncLibrary:library}));
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 try{
  const list=await fetch(origin+'/u/'+owner+'/subtitles/movie/tt1/videoHash='+extras.videoHash+'.json',{headers:{'User-Agent':'Stremio/5.0.1'}}).then(r=>r.json()) as {subtitles:Array<{url:string;id:string}>};
  for(const s of list.subtitles){const u=new URL(s.url);const r=await fetch(origin+u.pathname+u.search,{headers:{'User-Agent':'Stremio/5.0.1'}});await r.text();}
  const published=library.all();
  // A private upload stays private: it is never auto-published to the shared library.
  expect(published).toHaveLength(0);
 }finally{await new Promise<void>(r=>server.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
},30000);
