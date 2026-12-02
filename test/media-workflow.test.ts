import {afterEach,it,expect,vi} from 'vitest';
import {Readable} from 'node:stream';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {MediaWorkflow} from '../src/media-workflow.js';
import {LibraryMetadata} from '../src/library-metadata.js';
import {AISubtitleHTTP} from '../src/ai-http.js';
import {AITranslationService} from '../src/ai/service.js';
import {ProviderHub} from '../src/providers.js';
import {loadConfig} from '../src/config.js';
const dirs:string[]=[];afterEach(async()=>{vi.restoreAllMocks();vi.unstubAllEnvs();vi.useRealTimers();await Promise.all(dirs.splice(0).map(d=>rm(d,{recursive:true,force:true})));});
const owner='a'.repeat(32),other='b'.repeat(32),subtitle='1\n00:00:01,000 --> 00:00:02,000\nمرحبا\n';
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
it('keeps manual delay and two-anchor edits free at zero allowance and scopes downloads',async()=>{
 const {VideoReader}=await import('../src/video-sync/range.js');
 const read=vi.spyOn(VideoReader.prototype,'read').mockRejectedValue(Error('Unavailable'));
 const {handler}=await fixture(),route=`/u/${owner}/api/subtitles/`;
 for(let n=0;n<3;n++)await call(handler,route+'sync','POST',{streamUrl:'https://store-1.tb-cdn.earth/file.mkv',subtitle});
 expect((await call(handler,route+'usage')).data.sync.remaining).toBe(0);
 const delay=await call(handler,route+'manual-sync','POST',{subtitle,offset:.5});
 expect(delay.status).toBe(200);expect(delay.data.syncRemaining).toBe(0);
 expect((await call(handler,delay.data.downloadUrl)).data).toContain('00:00:01,500 --> 00:00:02,500');
 expect((await call(handler,delay.data.downloadUrl.replace(owner,other))).status).toBe(404);
 const drift=await call(handler,route+'manual-sync','POST',{subtitle,anchors:[{subtitle:1,video:2.1},{subtitle:21,video:24.1}]});
 expect(drift.data.rate).toBeCloseTo(1.1);expect((await call(handler,drift.data.downloadUrl)).data).toContain('00:00:02,100 --> 00:00:03,200');
 for(const anchors of [[{subtitle:1,video:2},{subtitle:2,video:3}],[{subtitle:1,video:1},{subtitle:21,video:50}]])expect((await call(handler,route+'manual-sync','POST',{subtitle,anchors})).status).toBe(400);
 expect((await call(handler,route+'manual-sync','POST',{subtitle,offset:1},'https://foreign.example')).status).toBe(403);
 expect(read).toHaveBeenCalledTimes(3);
});
it('estimates an episode queue without starting work and skips public cached episodes',async()=>{
 const {handler,service,config,ai,providers}=await fixture();
 await service.translate({subtitle,config:config.ai,scope:'public',sharePublic:true,metadata:{mediaId:'tt123:1:1',mediaType:'series'}});
 const enqueue=vi.spyOn(ai,'enqueueTarget').mockReturnValue({id:'c'.repeat(32),statusUrl:'/ai/job/test.json'});
 const search=vi.spyOn(providers,'search');vi.spyOn(LibraryMetadata.prototype,'resolve').mockResolvedValue({id:'tt123',tmdbId:123,type:'series',title:'A series',seasons:[]});
 const targets=[1,2,3].map(n=>({mediaId:'tt123:1:'+n,type:'series'})),route=`/u/${owner}/api/subtitles/queue`;
 const preview=await call(handler,route,'POST',{action:'preview',targets});expect(preview.data).toMatchObject({estimatedAI:2,remaining:20});expect(preview.data.items.map((x:any)=>x.cached)).toEqual([true,false,false]);expect(enqueue).not.toHaveBeenCalled();expect(search).not.toHaveBeenCalled();
 const start=await call(handler,route,'POST',{action:'start',targets});expect(start.status).toBe(202);expect(start.data).toMatchObject({skipped:1,estimatedAI:2});expect(enqueue).toHaveBeenCalledTimes(2);expect(enqueue.mock.calls.map(c=>c[2].mediaId)).toEqual(['tt123:1:2','tt123:1:3']);
 for(const invalid of [[],[targets[0],targets[0]],[{mediaId:'tt123:1:-1',type:'series'}]])expect((await call(handler,route,'POST',{action:'start',targets:invalid})).status).toBe(400);
 vi.spyOn(ai,'usage').mockReturnValue({providerLimits:'Separate provider limits may also apply',enabled:true,limit:20,used:20,remaining:0,resetAt:'2026-10-14T00:00:00.000Z'});expect((await call(handler,route,'POST',{action:'start',targets})).status).toBe(400);expect(enqueue).toHaveBeenCalledTimes(2);
});
it('accepts reports only for accessible versions and checks origins before storing feedback',async()=>{
 const {handler,service,config}=await fixture();
 const item=await service.translate({subtitle,config:config.ai,scope:digest('subsyncer-install:'+owner),sharePublic:false});
 const body={id:item.id,kind:'translation',message:'Incorrect name'};
 expect((await call(handler,`/u/${other}/api/subtitles/report`,'POST',body)).status).toBe(400);
 expect((await call(handler,`/u/${owner}/api/subtitles/report`,'POST',body,'https://foreign.example')).status).toBe(403);
 expect((await call(handler,`/u/${owner}/api/subtitles/report`,'POST',body)).data).toEqual({reported:true});
 expect((await call(handler,`/u/${owner}/api/subtitles/report`,'POST',{...body,kind:'unknown'})).status).toBe(400);
});
async function fixture(options:{metadata?:LibraryMetadata}={}){vi.stubEnv('SYNC_DAILY_LIMIT','3');const dir=await mkdtemp(join(tmpdir(),'subsyncer-workflow-'));dirs.push(dir);const service=new AITranslationService({cacheDir:dir,fetch:async()=>Response.json({candidates:[{content:{parts:[{text:'{"translations":[{"id":1,"text":"مرحبا"}]}'}]}}]})});const config={...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),ai:{provider:'gemini' as const,apiKey:'secret',model:'test',targetLanguage:'ar',sourceLanguage:'en',sharePublic:true}};const providers=new ProviderHub(),resolve=(id:string)=>[owner,other].includes(id)?config:null;const ai=new AISubtitleHTTP(config,providers,{service,resolve,dailyLimit:20});const makeHandler=()=>new MediaWorkflow(config,providers,ai,resolve,{service,syncBudgetDir:join(dir,'sync-usage'),requestsDir:join(dir,'requests'),...options});return {service,config,ai,providers,handler:makeHandler(),makeHandler};}
async function call(handler:MediaWorkflow,path:string,method='GET',body?:unknown,origin?:string){const req=Readable.from(body?[JSON.stringify(body)]:[]) as unknown as IncomingMessage;req.method=method;req.headers={host:'subs.example',...(origin?{origin}:{})};let status=0,text='';const res={writeHead:(c:number)=>status=c,setHeader:vi.fn(),end:(s?:string)=>text=s||''} as unknown as ServerResponse;await handler.handle(req,res,new URL(path,'https://subs.example'));let data;try{data=JSON.parse(text);}catch{data=text;}return{status,data};}
it('groups public versions by title and protects private previews and version lists',async()=>{
 const {handler,service,config}=await fixture();
 const create=(mediaId:string,release:string,scope:string,sharePublic:boolean)=>service.translate({subtitle,config:config.ai,scope,sharePublic,metadata:{mediaId,mediaType:'movie',release}});
 await create('tt123','WEB.1080p','public',true);await create('tt123','BluRay.2160p','public',true);
 const privateItem=await create('tt123','private-release',digest('subsyncer-install:'+owner),false);
 const grouped=await service.groupedLatest();expect(grouped.items).toHaveLength(1);expect(grouped.items[0]?.versionCount).toBe(2);
 expect((await call(handler,'/api/subtitles/versions?mediaId=tt123')).data.items).toHaveLength(2);
 expect((await call(handler,`/u/${owner}/api/subtitles/versions?mediaId=tt123`)).data.items).toHaveLength(3);
 expect((await call(handler,'/api/subtitles/preview?id='+privateItem.id)).status).toBe(404);
 expect((await call(handler,`/u/${other}/api/subtitles/preview?id=`+privateItem.id)).status).toBe(404);
 expect((await call(handler,`/u/${owner}/api/subtitles/preview?id=`+privateItem.id)).data.text).toContain('مرحبا');
});
it('requires an installation, checks origins and rejects private, non-HTTPS or non-TorBox stream links',async()=>{
 const {handler}=await fixture();expect((await call(handler,'/api/subtitles/sources?mediaId=tt123')).status).toBe(428);
 expect((await call(handler,`/u/${owner}/api/subtitles/sync`,'POST',{streamUrl:'https://example.com/video.mkv'},'https://attacker.example')).status).toBe(403);
 for(const streamUrl of ['http://example.com/video.mkv','https://127.0.0.1/video.mkv','https://example.com/video.mkv','https://download.real-debrid.com/video.mkv'])expect((await call(handler,`/u/${owner}/api/subtitles/sync`,'POST',{streamUrl,subtitle})).status).toBe(400);
 expect((await call(handler,`/u/${owner}/api/subtitles/source-preview?token=unknown`)).status).toBe(400);
});

it('applies a verified offset and restricts the synced download to its installation',async()=>{
 const {VideoReader}=await import('../src/video-sync/range.js');
 const {VideoTimingService}=await import('../src/video-sync/service.js');
 const {parseTimeline}=await import('../src/verify/cues.js');
 const {applyShift}=await import('../src/shift/rewrite.js');
 const {handler,makeHandler}=await fixture();
 const read=vi.spyOn(VideoReader.prototype,'read').mockResolvedValue({bytes:Buffer.alloc(65536),size:1048576,url:'https://store-1.tb-cdn.earth/file.mkv'});
 let time=120,seed=7;const stamps=Array.from({length:80},()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;time+=2+seed%17;return time;});
 const fmt=(s:number)=>`${String(Math.floor(s/3600)).padStart(2,'0')}:${String(Math.floor(s/60)%60).padStart(2,'0')}:${String(s%60).padStart(2,'0')},000`;
 const source=stamps.map((s,i)=>`${i+1}\n${fmt(s)} --> ${fmt(s+1)}\nDialogue ${i}\n`).join('\n');
 const reference=vi.spyOn(VideoTimingService.prototype,'reference').mockResolvedValue({timeline:stamps,source:'embedded',method:'mkv-index',bytesRead:131072});
 const shifted=applyShift(source,{offset:2,rate:1});
 const result=await call(handler,`/u/${owner}/api/subtitles/sync`,'POST',{streamUrl:'https://store-1.tb-cdn.earth/file.mkv',subtitle:shifted});
 expect(result.status,result.data.err).toBe(200);expect(result.data.corrected).toBe(true);expect(result.data.offset).toBeCloseTo(-2);expect(result.data.syncRemaining).toBe(2);
 const req=Readable.from([]) as unknown as IncomingMessage;req.method='GET';req.headers={host:'subs.example'};let downloaded='';const res={writeHead:vi.fn(),setHeader:vi.fn(),end:(s:string)=>downloaded=s} as unknown as ServerResponse;
 await handler.handle(req,res,new URL(result.data.downloadUrl,'https://subs.example'));expect(parseTimeline(downloaded)).toEqual(stamps);
 expect((await call(handler,result.data.downloadUrl.replace(owner,other))).status).toBe(404);
 const persisted=makeHandler();
 expect((await call(persisted,result.data.downloadUrl)).status).toBe(404); // Unknown-quality outputs are temporary.
 expect((await call(persisted,`/u/${owner}/api/subtitles/activity`)).data.items[0]).toMatchObject({kind:'sync',status:'completed'});
 expect((await call(persisted,`/u/${other}/api/subtitles/activity`)).data.items).toEqual([]);
 const reused=await call(handler,`/u/${other}/api/subtitles/sync`,'POST',{streamUrl:'https://store-2.tb-cdn.earth/new-signed-link.mkv',subtitle:shifted});
 // Another install never gets this install's cached result (keyed by a forgeable video hash): it measures again.
 expect(reused.status,reused.data.err).toBe(200);expect(reused.data).toMatchObject({cacheHit:false,corrected:true,offset:-2});expect(reference).toHaveBeenCalledTimes(2);expect(reused.data.downloadUrl).toContain('/u/'+other+'/');
 read.mockRejectedValueOnce(Error('Unavailable')).mockRejectedValueOnce(Error('Unavailable'));for(let i=0;i<2;i++)expect((await call(handler,`/u/${owner}/api/subtitles/sync`,'POST',{streamUrl:'https://store-1.tb-cdn.earth/file.mkv',subtitle:shifted})).status).toBe(400);
 const exhausted=await call(handler,`/u/${owner}/api/subtitles/sync`,'POST',{streamUrl:'https://store-1.tb-cdn.earth/file.mkv',subtitle:shifted});expect(exhausted.data).toMatchObject({cacheHit:true,syncRemaining:0});expect(exhausted.status).toBe(200);expect(reference).toHaveBeenCalledTimes(2);
});

it('limits concurrent website sync attempts by UUID, persists counts and resets at midnight UTC',async()=>{
 const {VideoReader}=await import('../src/video-sync/range.js');
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-10-12T23:59:00Z'));
 const read=vi.spyOn(VideoReader.prototype,'read').mockRejectedValue(Error('Video unavailable'));
 const {handler,makeHandler}=await fixture(),body={streamUrl:'https://store-1.tb-cdn.earth/file.mkv',subtitle};
 for(const invalid of [{...body,streamUrl:'https://127.0.0.1/file.mkv'},{...body,subtitle:'not a subtitle'}]){
  expect((await call(handler,`/u/${owner}/api/subtitles/sync`,'POST',invalid)).status).toBe(400);
 }
 expect(read).not.toHaveBeenCalled();
 const results=await Promise.all(Array.from({length:4},()=>call(handler,`/u/${owner}/api/subtitles/sync`,'POST',body)));
 expect(results.filter(r=>r.status===400)).toHaveLength(3);
 expect(results.filter(r=>r.status===429)).toHaveLength(1);expect(read).toHaveBeenCalledTimes(4);
 expect(results.find(r=>r.status===429)?.data).toMatchObject({code:'daily_sync_limit',retryAt:'2026-10-13T00:00:00.000Z',syncRemaining:0});
 const restarted=makeHandler();
 expect((await call(restarted,`/u/${owner}/api/subtitles/sync`,'POST',body)).status).toBe(429);expect(read).toHaveBeenCalledTimes(5);
 expect((await call(restarted,`/u/${other}/api/subtitles/sync`,'POST',body)).data.err).toBe('Video unavailable');expect(read).toHaveBeenCalledTimes(6);
 vi.setSystemTime(new Date('2026-10-13T00:00:00Z'));
 expect((await call(restarted,`/u/${owner}/api/subtitles/sync`,'POST',body)).data.err).toBe('Video unavailable');expect(read).toHaveBeenCalledTimes(7);
});

it('records running and failed syncs with localized titles while keeping video URLs private',async()=>{
 const {VideoReader}=await import('../src/video-sync/range.js');
 let reject!:(error:Error)=>void;
 vi.spyOn(VideoReader.prototype,'read').mockImplementation(()=>new Promise((_resolve,fail)=>{reject=fail;}));
 const metadata=new LibraryMetadata();vi.spyOn(metadata,'resolve').mockImplementation(async(_query,locale)=>({id:'tt123',type:'series',title:locale==='ar'?'أرض العصابات':'MobLand'}));
 const {handler,makeHandler}=await fixture({metadata}),route=`/u/${owner}/api/subtitles/`;
 const pending=call(handler,route+'sync','POST',{streamUrl:'https://store-1.tb-cdn.earth/file.mkv?signature=private-secret',subtitle,mediaId:'tt123:1:1',type:'series'});
 await vi.waitFor(()=>expect(reject).toBeTypeOf('function'));
 const running=await call(handler,route+'activity?locale=en');
 expect(running.data.items[0]).toMatchObject({kind:'sync',status:'running',title:'MobLand',mediaId:'tt123:1:1'});
 reject(Error('Failed private-secret at https://video.example/file.mkv'));
 expect((await pending).status).toBe(400);
 const restarted=makeHandler(),failed=await call(restarted,route+'activity?locale=ar');
 expect(failed.data.items[0]).toMatchObject({kind:'sync',status:'failed',title:'أرض العصابات'});
 expect(JSON.stringify(failed.data)).not.toContain('private-secret');expect(JSON.stringify(failed.data)).not.toContain('video.example');
 expect((await call(restarted,`/u/${other}/api/subtitles/activity`)).data.items).toEqual([]);
 expect((await call(handler,route+'activity','POST')).status).toBe(405);
});

it('shares the website allowance between uploaded and cached subtitles',async()=>{
 const {VideoReader}=await import('../src/video-sync/range.js');
 const read=vi.spyOn(VideoReader.prototype,'read').mockRejectedValue(Error('Video unavailable'));
 const {handler,service,config}=await fixture();
 const item=await service.translate({subtitle,config:config.ai,scope:'public',sharePublic:true});
 const body={streamUrl:'https://store-1.tb-cdn.earth/file.mkv'};
 for(const input of [{subtitle},{subtitleId:item.id},{subtitle}]){
  expect((await call(handler,`/u/${owner}/api/subtitles/sync`,'POST',{...body,...input})).data.err).toBe('Video unavailable');
 }
 expect((await call(handler,`/u/${owner}/api/subtitles/sync`,'POST',{...body,subtitleId:item.id})).status).toBe(429);
 expect(read).toHaveBeenCalledTimes(4);
});

it('switches public series metadata to TVDB instead of silently returning TMDB episodes',async()=>{
 const {TVDBMetadata}=await import('../src/tvdb-metadata.js');
 const {LibraryMetadata}=await import('../src/library-metadata.js');
 const order=vi.spyOn(TVDBMetadata.prototype,'series').mockResolvedValue({provider:'tvdb',tvdbId:359274,seasons:[{number:1,name:'Season 1'}]});
 const episodes=vi.spyOn(TVDBMetadata.prototype,'episodes').mockResolvedValue([{number:3,name:'TVDB-specific episode'}]);
 const tmdb=vi.spyOn(LibraryMetadata.prototype,'episodes').mockResolvedValue([{number:3,name:'TMDB episode'}]);
 const {handler}=await fixture();expect((await call(handler,'/api/subtitles/series-order?imdbId=tt10233448')).data.tvdbId).toBe(359274);expect(order).toHaveBeenCalledWith('tt10233448','en');
 expect((await call(handler,'/api/subtitles/episodes?provider=tvdb&id=359274&season=1')).data.items).toEqual([{number:3,name:'TVDB-specific episode'}]);expect(episodes).toHaveBeenCalledWith(359274,1,'en');expect(tmdb).not.toHaveBeenCalled();
 expect((await call(handler,'/api/subtitles/episodes?provider=unknown&id=1&season=1')).status).toBe(400);
});

it('serves curated recommendations publicly and per installation using validated metadata parameters',async()=>{
 const fetcher=vi.fn<typeof fetch>(async()=>Response.json({results:[{id:2,name:'Related series',overview:'A story',vote_count:50,poster_path:'/poster.jpg',api_key:'private-key'}]}));
 const metadata=new LibraryMetadata({apiKey:'private-key',fetch:fetcher}),{handler}=await fixture({metadata});
 const publicResult=await call(handler,'/api/subtitles/recommendations?type=series&id=1&locale=ar');
 expect(publicResult.status).toBe(200);expect(publicResult.data.items).toMatchObject([{tmdbId:2,type:'series',description:'A story'}]);
 const installation=await call(handler,`/u/${owner}/api/subtitles/recommendations?type=series&id=1&locale=ar`);
 expect(installation.data).toEqual(publicResult.data);expect(fetcher).toHaveBeenCalledTimes(1);
 expect(JSON.stringify(publicResult.data)).not.toContain('private-key');
 expect((await call(handler,`/u/${'c'.repeat(32)}/api/subtitles/recommendations?type=series&id=1`)).status).toBe(404);
 expect((await call(handler,'/api/subtitles/recommendations?type=series&id=1','POST')).status).toBe(405);
});

it('rejects malformed recommendation requests before accessing the provider',async()=>{
 const fetcher=vi.fn<typeof fetch>(),{handler}=await fixture({metadata:new LibraryMetadata({apiKey:'key',fetch:fetcher})});
 for(const query of ['type=tv&id=1','type=movie','type=movie&id=0','type=movie&id=-1','type=movie&id=1.5','type=movie&id=1e3','type=movie&id=9007199254740992','type=movie&id=1&locale=fr']){
  expect((await call(handler,'/api/subtitles/recommendations?'+query)).status).toBe(400);
 }
 expect(fetcher).not.toHaveBeenCalled();
});

it('returns meaningful recommendation unavailability responses without upstream credentials',async()=>{
 const unconfigured=await fixture({metadata:new LibraryMetadata({})});
 expect(await call(unconfigured.handler,'/api/subtitles/recommendations?type=movie&id=1')).toEqual({status:503,data:{err:'Recommendations are not configured on this server',code:'metadata_unavailable'}});
 const unavailable=await fixture({metadata:new LibraryMetadata({apiKey:'private-key',fetch:async()=>{throw Error('https://api.themoviedb.org?api_key=private-key');}})});
 expect(await call(unavailable.handler,'/api/subtitles/recommendations?type=movie&id=1')).toEqual({status:503,data:{err:'Recommendations unavailable; try again later',code:'metadata_unavailable'}});
});

it('serves filtered discovery feeds publicly and per installation with provider pagination',async()=>{
 const fetcher=vi.fn<typeof fetch>(async()=>Response.json({results:[{id:2,title:'Related movie',vote_count:50,genre_ids:[18]}],total_pages:4}));
 const {handler}=await fixture({metadata:new LibraryMetadata({apiKey:'private-key',fetch:fetcher})});
 const route='/api/subtitles/discover?type=movie&genre=18&year=2020&page=2&sort=rating&locale=ar';
 const publicResult=await call(handler,route);expect(publicResult.status).toBe(200);expect(publicResult.data).toMatchObject({items:[{tmdbId:2,type:'movie',genres:['دراما']}],nextPage:3});
 expect((await call(handler,`/u/${owner}`+route)).data).toEqual(publicResult.data);expect(fetcher).toHaveBeenCalledTimes(1);expect(JSON.stringify(publicResult.data)).not.toContain('private-key');
 expect((await call(handler,`/u/${'c'.repeat(32)}`+route)).status).toBe(404);expect((await call(handler,route,'POST')).status).toBe(405);
});

it('validates discovery types, numeric filters, language and sorting before fetching',async()=>{
 const fetcher=vi.fn<typeof fetch>(),{handler}=await fixture({metadata:new LibraryMetadata({apiKey:'key',fetch:fetcher})});
 for(const query of ['','type=tv','type=movie&genre=0','type=movie&genre=1.5','type=movie&genre=18,28','type=movie&genre=9007199254740992',
  'type=movie&year=1899',`type=movie&year=${new Date().getUTCFullYear()+2}`,'type=movie&year=2020.5','type=movie&page=0','type=movie&page=501','type=movie&page=1e2','type=movie&page=',
  'type=movie&sort=title','type=movie&locale=fr'])expect((await call(handler,'/api/subtitles/discover?'+query)).status).toBe(400);
 expect(fetcher).not.toHaveBeenCalled();
});

it('reports sanitized discovery availability errors instead of successful empty results',async()=>{
 const unconfigured=await fixture({metadata:new LibraryMetadata({})});
 expect(await call(unconfigured.handler,'/api/subtitles/discover?type=series')).toEqual({status:503,data:{err:'Browse is not configured on this server',code:'metadata_unavailable'}});
 const unavailable=await fixture({metadata:new LibraryMetadata({apiKey:'private-key',fetch:async()=>{throw Error('api_key=private-key');}})});
 expect(await call(unavailable.handler,'/api/subtitles/discover?type=movie')).toEqual({status:503,data:{err:'Browse unavailable; try again later',code:'metadata_unavailable'}});
});

it('syncs dense SubtitleCat timings despite incidental competing onset matches',async()=>{
 const {VideoReader}=await import('../src/video-sync/range.js');
 const {VideoTimingService}=await import('../src/video-sync/service.js');
 const {align,isAmbiguous,parseTimeline}=await import('../src/verify/cues.js');
 const times=JSON.parse(await readFile(new URL('./fixtures/crow-girl-s01e01-timing.json',import.meta.url),'utf8')) as {target:{start:number;end:number}[];reference:{start:number;end:number}[]};
 expect(times.target).toHaveLength(680);
 const onset=align(times.target.map(c=>c.start),times.reference.map(c=>c.start),{matchTolerance:.5});
 // The incidental matches are 0.999/1.001 tilts of the true fit that cross it mid-file: same timing, not rivals.
 expect(onset.runnerUp!/onset.agreement).toBeLessThan(.5);
 expect(isAmbiguous(onset)).toBe(false);
 const fmt=(seconds:number)=>{const ms=Math.round(seconds*1000);return `${String(Math.floor(ms/3600000)).padStart(2,'0')}:${String(Math.floor(ms/60000)%60).padStart(2,'0')}:${String(Math.floor(ms/1000)%60).padStart(2,'0')},${String(ms%1000).padStart(3,'0')}`;};
 const source=times.target.map((c,i)=>`${i+1}\n${fmt(c.start)} --> ${fmt(c.end)}\nDialogue ${i}\n`).join('\n');
 vi.spyOn(VideoReader.prototype,'read').mockResolvedValue({bytes:Buffer.alloc(65536),size:1048576,url:'https://store-1.tb-cdn.earth/file.mkv'});
 vi.spyOn(VideoTimingService.prototype,'reference').mockResolvedValue({timeline:times.reference.map(c=>c.start),cues:times.reference,source:'embedded',method:'mkv-index',bytesRead:455039});
 const {handler}=await fixture();
 const result=await call(handler,`/u/${owner}/api/subtitles/sync`,'POST',{streamUrl:'https://store-1.tb-cdn.earth/file.mkv',subtitle:source});
 expect(result.status,result.data.err).toBe(200);
 expect(result.data).toMatchObject({corrected:true,agreement:1});
 expect(result.data.offset).toBeCloseTo(-5.44,1);
 const downloaded=await call(handler,result.data.downloadUrl);
 const timeline=parseTimeline(downloaded.data);
 expect(timeline).toHaveLength(680);
 expect(timeline[0]).toBeCloseTo(50.62-5.438786,2);
 expect(timeline.at(-1)).toBeCloseTo(times.target.at(-1)!.start*result.data.rate+result.data.offset,2);
});

it('publishes successful title syncs for other viewers, Discover and version downloads',async()=>{
 const {VideoReader}=await import('../src/video-sync/range.js');
 const {VideoTimingService}=await import('../src/video-sync/service.js');
 vi.spyOn(VideoReader.prototype,'read').mockResolvedValue({bytes:Buffer.alloc(65536),size:1048576,url:'https://video.example/Movie.2160p.WEB-DL.mkv'});
 let start=20,seed=17;const stamps=Array.from({length:80},()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;start+=2+seed%17;return start;});
 const fmt=(s:number)=>`${String(Math.floor(s/3600)).padStart(2,'0')}:${String(Math.floor(s/60)%60).padStart(2,'0')}:${String(s%60).padStart(2,'0')},000`;
 const source=stamps.map((s,i)=>`${i+1}\n${fmt(s+2)} --> ${fmt(s+3)}\nحوار عربي ${i}\n`).join('\n');
 vi.spyOn(VideoTimingService.prototype,'reference').mockResolvedValue({timeline:stamps,source:'embedded',method:'mkv-index',bytesRead:131072,trusted:true});
 const {handler,makeHandler,config}=await fixture();
 // A raw upload, or any subtitle on a link the server cannot vouch for, stays private.
 const upload=await call(handler,`/u/${owner}/api/subtitles/sync`,'POST',{streamUrl:'https://store-1.tb-cdn.earth/file.mkv',subtitle:source,mediaId:'tt123',type:'movie'});
 expect(upload.status,upload.data.err).toBe(200);expect(upload.data.shared).toBe(false);
 // A provider subtitle (a search result token) synced against a TorBox-served video is shared.
 const token='p'.repeat(32);(handler as any).sources.set(token,{owner,config,raw:{id:'subdl:1',lang:'ar',url:'https://subs.example/file/'+'q'.repeat(32)+'.srt',origin:'first-party'},media:{id:'tt123',type:'movie'},expires:Date.now()+60000,body:source});
 const untrustedLink=await call(handler,`/u/${owner}/api/subtitles/sync`,'POST',{streamUrl:'https://video.example/file.mkv',sourceToken:token,mediaId:'tt123',type:'movie'});
 expect(untrustedLink.status).toBe(400);expect(untrustedLink.data.err).toBe('Paste a TorBox video link');
 const result=await call(handler,`/u/${owner}/api/subtitles/sync`,'POST',{streamUrl:'https://store-1.tb-cdn.earth/file.mkv',sourceToken:token,mediaId:'tt123',type:'movie'});
 // Changed on purpose (2026-11-27 audit): one install's sync waits until a second install's agreeing sync of the same video.
 expect(result.status,result.data.err).toBe(200);expect(result.data.shared).toBe(false);
 expect((await call(makeHandler(),'/api/subtitles/sync-latest?type=movie')).data.items).toEqual([]);
 const token2='r'.repeat(32);(handler as any).sources.set(token2,{owner:other,config,raw:{id:'subdl:1',lang:'ar',url:'https://subs.example/file/'+'q'.repeat(32)+'.srt',origin:'first-party'},media:{id:'tt123',type:'movie'},expires:Date.now()+60000,body:source});
 const second=await call(handler,`/u/${other}/api/subtitles/sync`,'POST',{streamUrl:'https://store-1.tb-cdn.earth/file.mkv',sourceToken:token2,mediaId:'tt123',type:'movie'});
 expect(second.status,second.data.err).toBe(200);expect(second.data.shared).toBe(true);result.data.sharedDownloadUrl=second.data.sharedDownloadUrl;
 const restored=makeHandler();
 const publicFile=await call(restored,result.data.sharedDownloadUrl);expect(publicFile.status).toBe(200);expect(publicFile.data).toContain('00:00:');
 const privateFile=await call(restored,result.data.downloadUrl);expect(privateFile.status).toBe(200);expect(privateFile.data).toContain('حوار عربي');
 const latest=await call(restored,'/api/subtitles/sync-latest?type=movie');expect(latest.data.items).toHaveLength(1);expect(JSON.stringify(latest.data)).not.toContain(owner);expect(JSON.stringify(latest.data)).not.toContain('video.example');
 const versions=await call(restored,`/u/${other}/api/subtitles/versions?mediaId=tt123`);expect(versions.data.items[0]).toMatchObject({provider:'SubSyncer Sync',downloadUrl:result.data.sharedDownloadUrl});
 const preview=await call(restored,'/api/subtitles/preview?id='+versions.data.items[0].id);expect(preview.status).toBe(200);expect(preview.data.cueCount).toBe(80);
 expect((await call(restored,'/api/subtitles/sync-latest?type=series')).data.items).toEqual([]);
 expect((await call(restored,result.data.sharedDownloadUrl,'POST',{})).status).toBe(405);
 expect((await call(restored,result.data.downloadUrl.replace(owner,other))).status).toBe(404);
},15000);
it('does not save or reuse an already-aligned website sync result',async()=>{
 const {VideoReader}=await import('../src/video-sync/range.js');const {VideoTimingService}=await import('../src/video-sync/service.js');
 vi.spyOn(VideoReader.prototype,'read').mockResolvedValue({bytes:Buffer.alloc(65536),size:1048576,url:'https://video.example/Movie.2160p.WEB-DL.mkv'});
 let time=20,seed=17;const timeline=Array.from({length:80},()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;time+=2+seed%17;return time;});
 const fmt=(s:number)=>`${String(Math.floor(s/3600)).padStart(2,'0')}:${String(Math.floor(s/60)%60).padStart(2,'0')}:${String(s%60).padStart(2,'0')},000`;
 const subtitle=timeline.map((s,i)=>`${i+1}\n${fmt(s)} --> ${fmt(s+1)}\nحوار عربي ${i}\n`).join('\n');
 const reference=vi.spyOn(VideoTimingService.prototype,'reference').mockResolvedValue({timeline,source:'embedded',method:'mkv-index',bytesRead:131072});
 const {handler}=await fixture();for(let i=0;i<2;i++){const result=await call(handler,`/u/${owner}/api/subtitles/sync`,'POST',{streamUrl:'https://store-1.tb-cdn.earth/file.mkv',subtitle,mediaId:'tt123',type:'movie'});expect(result.status,result.data.err).toBe(200);expect(result.data).toMatchObject({corrected:false,cacheHit:false,shared:false});expect(result.data.downloadUrl).toBeUndefined();}
 expect(reference).toHaveBeenCalledTimes(2);expect((await call(handler,'/api/subtitles/sync-latest?type=movie')).data.items).toEqual([]);
});

it('bounds all three Auto source searches within the shared full-search budget',async()=>{
 const {handler,ai,providers}=await fixture();
 vi.spyOn(ai,'mediaMetadata').mockResolvedValue({title:'Example',originalLanguage:'zh'} as any);
 const search=vi.spyOn(providers,'search').mockImplementation(()=>new Promise(()=>{}));
 vi.useFakeTimers();
 const result=call(handler,`/u/${owner}/api/subtitles/sources?mediaId=tt123&mode=full`);
 await vi.advanceTimersByTimeAsync(45001);
 expect((await result).data.items).toEqual([]);expect(search).toHaveBeenCalledTimes(3);
 expect(search.mock.calls.map(([c])=>c.langPref.length?c.langPref[0]:'broad')).toEqual(['en','zh','broad']);
});

it('preserves the exact playback fingerprint in external AI fallback search and checks timing before translation',async()=>{
 const {handler,config,ai}=await fixture();
 const {VideoTimingService}=await import('../src/video-sync/service.js');
 let seed=314159,at=10;const times=Array.from({length:100},()=>{seed=seed*16807%2147483647;at+=2+seed%500/100;return at;});
 const fmt=(n:number)=>{const ms=Math.round(n*1000),pad=(v:number,w=2)=>String(v).padStart(w,'0');return `${pad(Math.floor(ms/3600000))}:${pad(Math.floor(ms/60000)%60)}:${pad(Math.floor(ms/1000)%60)},${pad(ms%1000,3)}`;};
 const source=times.map((t,i)=>`${i+1}\n${fmt(t+1)} --> ${fmt(t+2)}\nDialogue ${i}\n`).join('\n');
 const extras={filename:'Example.S01E01.1080p.WEB-DL-TEST.mkv',videoHash:'0123456789abcdef',videoSize:123456789};
 const prepare=vi.spyOn(VideoTimingService.prototype,'prepare').mockResolvedValue({extras,reference:{source:'embedded',method:'mkv-index',bytesRead:4096,timeline:times,cues:times.map(t=>({start:t,end:t+1}))},status:'ready'} as any);
 const search=vi.spyOn(handler as any,'searchSources').mockResolvedValue([{subtitles:[{id:'english',url:'https://cdn.example/english.srt',lang:'eng',releaseName:extras.filename}],ok:[],failed:[]},{subtitles:[],errors:[]}]);
 vi.spyOn(LibraryMetadata.prototype,'resolve').mockResolvedValue({title:'Example',originalLanguage:'en'} as any);
 (handler as any).readLocal=async()=>source;
 const load=vi.spyOn(ai,'sourceContent').mockImplementation(async url=>{
  const {parseShiftPath,rewriteSubtitle}=await import('../src/shift/route.js');
  const shift=parseShiftPath(new URL(url).pathname);return shift?rewriteSubtitle(source,shift):source;
 });
 const found=await (handler as any).queueSource({...config,upstreamBases:[],maxResults:8},{mediaId:'tt123:1:1',type:'series',extras}),text=found.subtitle;
 // The mocked row carries no provenance, so the translation would stay private.
 expect(found.trusted).toBe(false);
 expect(prepare).toHaveBeenCalledWith(expect.anything(),extras,'series','tt123:1:1');
 expect(search.mock.calls[0]?.[3]).toEqual(extras);
 expect(search.mock.calls[0]?.[4]).toContain('videoHash=0123456789abcdef');
 expect(search.mock.calls[0]?.[4]).toContain(encodeURIComponent(extras.filename));
 expect(load).toHaveBeenCalled();
 const cues=(await import('../src/ai/subtitles.js')).parseAISubtitles(text);
 expect(cues[0]?.start).toBeCloseTo(times[0]!*1000,0);
});
