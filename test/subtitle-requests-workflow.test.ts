import {afterEach,expect,it,vi} from 'vitest';
import {Readable} from 'node:stream';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MediaWorkflow} from '../src/media-workflow.js';
import {LibraryMetadata} from '../src/library-metadata.js';
import {AITranslationService} from '../src/ai/service.js';
import {AISubtitleHTTP} from '../src/ai-http.js';
import {ProviderHub} from '../src/providers.js';
import {loadConfig} from '../src/config.js';
import {TVDBMetadata} from '../src/tvdb-metadata.js';
import {SubtitleRequests} from '../src/subtitle-requests.js';

const owner='a'.repeat(32),helper='b'.repeat(32),dirs:string[]=[];
afterEach(async()=>{vi.restoreAllMocks();vi.useRealTimers();await Promise.all(dirs.splice(0).map(dir=>rm(dir,{recursive:true,force:true})));});
async function fixture(){
 const dir=await mkdtemp(join(tmpdir(),'subsyncer-request-http-'));dirs.push(dir);
 const config={...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),ai:{provider:'gemini' as const,apiKey:'private-ai-key',model:'test',targetLanguage:'ar',sourceLanguage:'en',sharePublic:true}};
 const metadata=new LibraryMetadata({apiKey:'private-metadata-key',fetch:async url=>{
  const path=new URL(String(url)).pathname;
  if(path.includes('/find/'))return Response.json({movie_results:[{id:5}],tv_results:[{id:7}]});
  return path.includes('/tv/')?Response.json({id:7,name:'Canonical series',external_ids:{imdb_id:'tt123'},poster_path:'/series.jpg'}):Response.json({id:5,title:'Canonical movie',imdb_id:'tt123',poster_path:'/movie.jpg'});
 }});
 const service=new AITranslationService({cacheDir:join(dir,'ai'),fetch:async()=>Response.json({candidates:[{content:{parts:[{text:'{"translations":[{"id":1,"text":"مرحبا"}]}'}]}}]})});
 const providers=new ProviderHub(),resolve=(id:string)=>[owner,helper].includes(id)?config:null,ai=new AISubtitleHTTP(config,providers,{service,resolve});
 const makeHandler=()=>new MediaWorkflow(config,providers,ai,resolve,{service,metadata,requestsDir:join(dir,'requests'),syncBudgetDir:join(dir,'sync')});
 const createArtifact=(mediaId='tt123',release='WEB.1080p',sharePublic=true,mediaType:'movie'|'series'='movie')=>service.translate({subtitle:'1\n00:00:01,000 --> 00:00:02,000\nHello\n',config:config.ai,scope:'helper-private-scope',sharePublic,metadata:{mediaId,mediaType,release}});
 return {dir,config,metadata,providers,ai,service,resolve,handler:makeHandler(),makeHandler,createArtifact};
}
async function call(handler:MediaWorkflow,path:string,method='GET',body?:unknown,headers:Record<string,string>={},raw=false){
 const req=Readable.from(body===undefined?[]:[raw?String(body):JSON.stringify(body)]) as unknown as IncomingMessage;req.method=method;req.headers={host:'subs.example',...headers};
 let status=0,text='';const res={writeHead:(code:number)=>status=code,setHeader:vi.fn(),end:(value?:string)=>text=value||''} as unknown as ServerResponse;
 expect(await handler.handle(req,res,new URL(path,'https://subs.example'))).toBe(true);return {status,data:JSON.parse(text)};
}

it('defaults to highest votes, filters request types and keeps latest shelves in chronological order',async()=>{
 const {handler,dir}=await fixture(),store=new SubtitleRequests(join(dir,'requests'));
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-10-13T10:00:00Z'));
 const older=store.create(owner,{mediaId:'tt123',type:'movie'},{type:'movie',title:'Older movie'}).request;
 vi.setSystemTime(new Date('2026-10-13T11:00:00Z'));
 const series=store.create(owner,{mediaId:'tt123:1:1',type:'series'},{type:'series',title:'A series'}).request;
 vi.setSystemTime(new Date('2026-10-13T12:00:00Z'));
 const newer=store.create(owner,{mediaId:'tt456',type:'movie'},{type:'movie',title:'Newer movie'}).request;
 store.vote(helper,older.id,true);
 const top=await call(handler,'/api/subtitles/requests');
 expect(top.data.items.map((row:any)=>row.id)).toEqual([older.id,newer.id,series.id]);
 expect(top.data.latest.movies.map((row:any)=>row.id)).toEqual([newer.id,older.id]);
 expect(top.data.latest.series.map((row:any)=>row.id)).toEqual([series.id]);
 expect((await call(handler,'/api/subtitles/requests?sort=latest')).data.items.map((row:any)=>row.id)).toEqual([newer.id,series.id,older.id]);
 const filtered=await call(handler,'/api/subtitles/requests?type=series&sort=latest');
 expect(filtered.data.items.map((row:any)=>row.id)).toEqual([series.id]);expect(filtered.data.latest.movies).toHaveLength(2);
 for(const query of ['type=anime','sort=rating'])expect((await call(handler,'/api/subtitles/requests?'+query)).status).toBe(400);
});

it('offers duplicate choices without following or voting until the viewer explicitly acts',async()=>{
 const {handler,service}=await fixture(),route=`/u/${helper}/api/subtitles/`,target={mediaId:'tt123:1:1',type:'series',specs:{resolution:'1080p'}};
 const existing=(await call(handler,`/u/${owner}/api/subtitles/requests`,'POST',target)).data.request;
 const checked=await call(handler,route+'requests?locale=ar','POST',{...target,checkExisting:true});
 expect(checked.status).toBe(409);expect(checked.data.code).toBe('request_exists');
 expect(checked.data.requests[0]).toMatchObject({id:existing.id,mediaId:target.mediaId,votes:1,hasVoted:false,isFollowing:false});
 expect((await call(handler,route+'requests?view=mine')).data.items).toEqual([]);
 expect((await service.latest()).items).toEqual([]);
 for(let i=0;i<2;i++)expect((await call(handler,route+'request-action','POST',{id:existing.id,action:'vote',value:true})).data.request).toMatchObject({votes:2,hasVoted:true});
 const followed=await call(handler,route+'requests','POST',{...target,checkExisting:false});
 expect(followed).toMatchObject({status:200,data:{created:false,request:{id:existing.id,isFollowing:true}}});
 expect((await call(handler,'/api/subtitles/requests')).data.items).toHaveLength(1);
 const different={...target,specs:{resolution:'2160p'}};
 expect((await call(handler,route+'requests','POST',{...different,checkExisting:true})).status).toBe(409);
 expect((await call(handler,route+'requests','POST',{...different,checkExisting:false})).status).toBe(201);
 expect((await call(handler,route+'requests','POST',{...target,mediaId:'tt123:1:2',checkExisting:true})).status).toBe(201);
 expect((await call(handler,route+'request-action','POST',{id:existing.id,action:'vote',value:'yes'})).status).toBe(400);
});
it('creates canonical public requests, persists duplicates and keeps Your requests private to the installation',async()=>{
 const {handler,makeHandler,dir}=await fixture(),body={type:'movie',mediaId:'tt123',release:'WEB.1080p',title:'Fake title',poster:'https://untrusted.example/image.jpg',apiKey:'extra-secret',owner};
 const created=await call(handler,`/u/${owner}/api/subtitles/requests`,'POST',body);expect(created.status).toBe(201);
 expect(created.data.request).toMatchObject({title:'Canonical movie',poster:'https://image.tmdb.org/t/p/w500/movie.jpg',status:'open',isMine:true});expect(created.data.request.downloadUrl).toBeUndefined();
 expect((await call(makeHandler(),`/u/${owner}/api/subtitles/requests`,'POST',{...body,release:'web.1080p'}))).toMatchObject({status:200,data:{request:{id:created.data.request.id}}});
 const board=await call(handler,'/api/subtitles/requests?view=public&locale=ar');expect(board.data.items).toHaveLength(1);expect(board.data.items[0].isMine).toBe(false);
 expect((await call(handler,`/u/${owner}/api/subtitles/requests?view=mine`)).data.items[0].isMine).toBe(true);expect((await call(handler,`/u/${helper}/api/subtitles/requests?view=mine`)).data.items).toEqual([]);
 for(const text of [JSON.stringify(created.data),JSON.stringify(board.data),await readFile(join(dir,'requests','requests.json'),'utf8')]){
  expect(text).not.toContain(owner);expect(text).not.toContain('private-ai-key');expect(text).not.toContain('private-metadata-key');expect(text).not.toContain('extra-secret');expect(text).not.toContain('Fake title');
 }
 expect(JSON.stringify(board.data)).not.toContain('ownerHash');
});

it('localizes a saved Arabic request for each viewer without creating a translation',async()=>{
 const {handler,metadata,service}=await fixture();
 vi.spyOn(metadata,'resolve').mockImplementation(async(_media,locale)=>({id:'tt123',type:'movie',title:locale==='ar'?'عنوان عربي':'English title',poster:'https://image.tmdb.org/'+locale+'.jpg'}));
 await call(handler,`/u/${owner}/api/subtitles/requests?locale=ar`,'POST',{mediaId:'tt123',type:'movie'});
 expect((await call(handler,`/u/${helper}/api/subtitles/requests?locale=en`)).data.items[0]).toMatchObject({title:'English title',poster:'https://image.tmdb.org/en.jpg',status:'open'});
 expect((await call(handler,'/api/subtitles/requests?locale=ar')).data.items[0].title).toBe('عنوان عربي');
 expect((await service.latest()).items).toEqual([]);
});

it('excludes built-in Community entries from the English translation search',async()=>{
 const {handler,providers,ai}=await fixture();
 vi.spyOn(ai,'mediaMetadata').mockResolvedValue({id:'tt123',type:'movie',title:'Canonical movie'});
 const search=vi.spyOn(providers,'search').mockResolvedValue({errors:[],subtitles:[
  {id:'community:mobland',upstream:'community',lang:'en',url:'https://subtitle.example/community.srt'},
  {id:'subsource:1',upstream:'subsource',lang:'en',releaseName:'Movie.1080p.WEB-DL-FLUX',url:'https://subtitle.example/source.srt'}
 ]});
 const result=await call(handler,`/u/${helper}/api/subtitles/sources?mediaId=tt123&type=movie`);
 expect(result.status).toBe(200);expect(result.data.items).toHaveLength(1);expect(result.data.items[0].provider).toBe('subsource');expect(search.mock.calls[0]?.[0]?.communityToken).toBeUndefined();
});

it('checks saved installations, methods, origins, auth, request targets and request views',async()=>{
 const {handler,config}=await fixture(),target={mediaId:'tt123',type:'movie'};
 expect((await call(handler,'/api/subtitles/requests?view=mine')).status).toBe(428);expect((await call(handler,'/api/subtitles/requests','POST',target)).status).toBe(428);
 expect((await call(handler,`/u/${'c'.repeat(32)}/api/subtitles/requests`,'POST',target)).status).toBe(404);
 expect((await call(handler,`/u/${owner}/api/subtitles/requests`,'POST',target,{origin:'https://attacker.example'})).status).toBe(403);
 expect((await call(handler,'/api/subtitles/requests','DELETE')).status).toBe(405);expect((await call(handler,`/u/${owner}/api/subtitles/request-action`)).status).toBe(405);
 for(const body of [{mediaId:'tt123',type:'series'},{mediaId:'tt123:1:2',type:'movie'},{mediaId:'tt123:0:2',type:'series'},{mediaId:'tt123',type:'movie',release:'x'.repeat(241)},null])expect((await call(handler,`/u/${owner}/api/subtitles/requests`,'POST',body)).status).toBe(400);
 for(const query of ['view=unknown','view=public&locale=fr'])expect((await call(handler,'/api/subtitles/requests?'+query)).status).toBe(400);
 const malformed=await call(handler,`/u/${owner}/api/subtitles/requests`,'POST','private-api-key is not JSON',{},true);expect(malformed).toEqual({status:400,data:{err:'Send valid request JSON',code:'invalid_request'}});
 config.trustAuthProxy=true;expect((await call(handler,`/u/${owner}/api/subtitles/requests`,'POST',target)).status).toBe(401);expect((await call(handler,'/api/subtitles/requests')).status).toBe(200);
});

it('restricts cancellation to the requester and leaves cancelled requests in Your requests',async()=>{
 const {handler}=await fixture(),created=await call(handler,`/u/${owner}/api/subtitles/requests`,'POST',{mediaId:'tt123',type:'movie'}),id=created.data.request.id;
 expect((await call(handler,`/u/${helper}/api/subtitles/request-action`,'POST',{id,action:'cancel'})).status).toBe(403);
 expect((await call(handler,`/u/${owner}/api/subtitles/request-action`,'POST',{id,action:'cancel'}))).toMatchObject({status:200,data:{request:{status:'cancelled',isMine:true}}});
 expect((await call(handler,'/api/subtitles/requests')).data.items).toEqual([]);expect((await call(handler,`/u/${owner}/api/subtitles/requests?view=mine`)).data.items[0].status).toBe('cancelled');
 expect((await call(handler,`/u/${owner}/api/subtitles/request-action`,'POST',{id:'c'.repeat(32),action:'cancel'})).status).toBe(404);
});

it('rejects private and mismatched translations and allows another installed helper to fulfill with a matching public artifact',async()=>{
 const {handler,makeHandler,createArtifact}=await fixture(),created=await call(handler,`/u/${owner}/api/subtitles/requests`,'POST',{mediaId:'tt123',type:'movie',release:'WEB.1080p'}),id=created.data.request.id;
 const privateItem=await createArtifact('tt123','WEB.1080p',false);expect((await call(handler,`/u/${helper}/api/subtitles/request-action`,'POST',{id,action:'fulfill',subtitleId:privateItem.id}))).toMatchObject({status:400,data:{code:'subtitle_unavailable'}});
 for(const artifact of [await createArtifact('tt999'),await createArtifact('tt123','BluRay.2160p'),await createArtifact('tt123:1:2','WEB.1080p',true,'series')]){
  expect((await call(handler,`/u/${helper}/api/subtitles/request-action`,'POST',{id,action:'fulfill',subtitleId:artifact.id}))).toMatchObject({status:409,data:{code:'subtitle_mismatch'}});
 }

 const publicItem=await createArtifact(),fulfilled=await call(handler,`/u/${helper}/api/subtitles/request-action`,'POST',{id,action:'fulfill',subtitleId:publicItem.id});
 expect(fulfilled).toMatchObject({status:200,data:{request:{status:'fulfilled',downloadUrl:'/ai/download/'+publicItem.id+'.srt',isMine:false}}});
 const board=await call(makeHandler(),'/api/subtitles/requests');expect(board.data.items).toEqual([]);expect((await call(makeHandler(),`/u/${owner}/api/subtitles/requests?view=mine`)).data.items[0]).toMatchObject({status:'fulfilled',downloadUrl:'/ai/download/'+publicItem.id+'.srt'});
 expect((await call(handler,`/u/${owner}/api/subtitles/request-action`,'POST',{id,action:'cancel'})).status).toBe(409);
});

it('creates episode targets and returns metadata unavailability without publishing an unverified request',async()=>{
 const {handler,metadata}=await fixture();
 expect(await call(handler,`/u/${owner}/api/subtitles/requests`,'POST',{mediaId:'tt123:2:3',type:'series'})).toMatchObject({status:201,data:{request:{title:'Canonical series',season:2,episode:3}}});
 vi.spyOn(metadata,'resolve').mockResolvedValue(null);
 expect(await call(handler,`/u/${owner}/api/subtitles/requests`,'POST',{mediaId:'tt999',type:'movie'})).toEqual({status:503,data:{err:'Movie or series details are unavailable; try again later',code:'metadata_unavailable'}});
 expect((await call(handler,'/api/subtitles/requests')).data.items).toHaveLength(1);
});

it('ranks English results for request tags, passes a filename hint and offers the closest remaining episode when exact is unavailable',async()=>{
 const {handler,providers,ai,config}=await fixture();
 vi.spyOn(ai,'mediaMetadata').mockResolvedValue({id:'tt123',type:'series',title:'Canonical series'});
 const names=['Series.S01E02.2160p.WEB-DL.x265','Series.S01E02.1080p.BluRay.x265','Series.S01E03.1080p.BluRay.x265','Series.S01E02.720p.BluRay.x264'];
 const search=vi.spyOn(providers,'search').mockResolvedValue({errors:[],subtitles:names.map((release,index)=>({id:'source-'+index,lang:'en',url:'https://subtitle.example/'+index+'.srt',releaseName:release,title:release,source:'Test provider'}))});
 const created=await call(handler,`/u/${owner}/api/subtitles/requests`,'POST',{mediaId:'tt123:1:2',type:'series',specs:{resolution:'1080p',source:'Blu-ray',codec:'x265'}}),id=created.data.request.id;
 const result=await call(handler,`/u/${helper}/api/subtitles/sources?mediaId=tt123:1:2&type=series&request=${id}`);
 expect(result.status,result.data.err).toBe(200);expect(result.data.items[0]).toMatchObject({release:names[1],match:'exact',recommended:true});expect(result.data.items).toHaveLength(3);
 expect(search.mock.calls[0]?.[3]?.filename).toContain('S01E02.1080p.Blu-ray.x265');
 search.mockResolvedValue({errors:[],subtitles:[{id:'closest',lang:'en',url:'https://subtitle.example/closest.srt',releaseName:names[3]}]});
 const closest=await call(handler,`/u/${helper}/api/subtitles/sources?mediaId=tt123:1:2&type=series&request=${id}`);
 expect(closest.data.items[0]).toMatchObject({release:names[3],match:'closest',recommended:true});
 config.ai.sharePublic=false;
 vi.spyOn(ai,'sourceContent').mockResolvedValue('1\n00:00:01,000 --> 00:00:02,000\nHello\n');
 const offer=vi.spyOn(ai,'offer').mockReturnValue([{id:'ai-fixture',lang:'ar',url:'https://subs.example/ai/download/test.srt'}]);
 expect((await call(handler,`/u/${helper}/api/subtitles/translate-source`,'POST',{token:closest.data.items[0].token})).status).toBe(202);
 expect(offer.mock.calls[0]?.[1]?.ai?.sharePublic).toBe(true);expect(config.ai.sharePublic).toBe(false);
 expect((await call(handler,`/u/${helper}/api/subtitles/sources?mediaId=tt123:1:3&type=series&request=${id}`)).status).toBe(409);
});

it('accepts explicit closest fulfillment from the requester through HTTP and publishes its match status',async()=>{
 const {handler,createArtifact}=await fixture(),created=await call(handler,`/u/${owner}/api/subtitles/requests`,'POST',{mediaId:'tt123',type:'movie',release:'Movie.1080p.BluRay'}),id=created.data.request.id;
 const artifact=await createArtifact('tt123','Movie.720p.WEB-DL');
 expect((await call(handler,`/u/${helper}/api/subtitles/request-action`,'POST',{id,action:'fulfill',subtitleId:artifact.id})).status).toBe(409);
 expect((await call(handler,`/u/${helper}/api/subtitles/request-action`,'POST',{id,action:'fulfill',subtitleId:artifact.id,allowClosest:true})).status).toBe(409);
 expect((await call(handler,`/u/${owner}/api/subtitles/request-action`,'POST',{id,action:'fulfill',subtitleId:artifact.id,allowClosest:true}))).toMatchObject({status:200,data:{request:{status:'fulfilled',match:'closest'}}});
});

it('verifies series identity before enriching TVDB episodes with Arabic text from the same air date',async()=>{
 const {config,providers,ai,resolve,service,metadata,dir}=await fixture();
 const tvdb=new TVDBMetadata({apiKey:'key',fetch:async url=>{
  const path=String(url);if(path.endsWith('/login'))return Response.json({data:{token:'token'}});
  if(path.includes('/search/remoteid/'))return Response.json({data:[{series:{id:81189}}]});
  if(path.endsWith('/extended'))return Response.json({data:{defaultSeasonType:1,seasons:[{number:1,type:{id:1}}]}});
  return Response.json({data:{episodes:[{id:1,seasonNumber:1,number:7,name:'Pilot',overview:'English overview',aired:'2008-01-20',image:'/banners/episodes/81189/photo.jpg'}]},links:{next:null}});
 }});
 vi.spyOn(metadata,'resolve').mockResolvedValue({id:'tt123',tmdbId:1396,type:'series',title:'Series'});
 const fallback=vi.spyOn(metadata,'episodes').mockResolvedValue([{number:1,name:'حلقة تجريبية',description:'قصة عربية',airDate:'2008-01-20'}]);
 const handler=new MediaWorkflow(config,providers,ai,resolve,{tvdb,metadata,service,requestsDir:join(dir,'requests'),syncBudgetDir:join(dir,'sync')});
 const response=await call(handler,'/api/subtitles/episodes?id=81189&season=1&provider=tvdb&locale=ar&imdbId=tt123');
 expect(response).toMatchObject({status:200,data:{items:[{number:7,name:'حلقة تجريبية',description:'قصة عربية',image:'https://artworks.thetvdb.com/banners/episodes/81189/photo.jpg'}]}});
 expect(fallback).toHaveBeenCalledTimes(1);
 expect((await call(handler,'/api/subtitles/episodes?id=999&season=1&provider=tvdb&locale=ar&imdbId=tt123')).data.items[0].name).toBe('Pilot');
 expect(fallback).toHaveBeenCalledTimes(1);
});

it('removes an already-translated episode from public requests and preserves the completion in private history',async()=>{
 const {handler,createArtifact}=await fixture();
 const created=await call(handler,`/u/${owner}/api/subtitles/requests`,'POST',{mediaId:'tt123:1:1',type:'series',specs:{resolution:'2160p',codec:'x265'}});
 await createArtifact('tt123:1:2','Series.S01E02.1080p.WEB-DL',true,'series');
 await createArtifact('tt123:1:1','Series.S01E01.1080p.WEB-DL',false,'series');
 expect((await call(handler,'/api/subtitles/requests')).data.items).toHaveLength(1);
 const artifact=await createArtifact('tt123:1:1','Series.S01.1080p.WEB-DL.H264-FLUX',true,'series');
 expect((await call(handler,'/api/subtitles/requests')).data.items).toEqual([]);
 const mine=await call(handler,`/u/${owner}/api/subtitles/requests?view=mine`);
 expect(mine.data.items[0]).toMatchObject({id:created.data.request.id,status:'fulfilled',match:'closest',downloadUrl:'/ai/download/'+artifact.id+'.srt'});
 const latest=await handler['service'].groupedLatest({language:'ar',mediaType:'series'});
 expect(latest.items.some(item=>item.metadata.mediaId==='tt123:1:1')).toBe(true);
});

it('closes a help request on the server even when the browser never polls the job',async()=>{
 const {handler,providers,ai}=await fixture();
 const created=await call(handler,`/u/${owner}/api/subtitles/requests`,'POST',{mediaId:'tt123:1:1',type:'series'});
 // Provider rows are this server's own download tickets, which makes them eligible for the shared catalog.
 vi.spyOn(providers,'search').mockResolvedValue({errors:[],subtitles:[{id:'subsource:1',upstream:'subsource',origin:'first-party',lang:'en',releaseName:'Series.S01E01.WEB-DL',url:'https://subs.example/file/'+'s'.repeat(32)+'.srt'}]});
 vi.spyOn(ai,'sourceContent').mockResolvedValue('1\n00:00:01,000 --> 00:00:02,000\nHello\n');
 const downloaded=vi.spyOn(ai as any,'loadSource').mockResolvedValue('1\n00:00:01,000 --> 00:00:02,000\nHello\n');
 const results=await call(handler,`/u/${helper}/api/subtitles/sources?mediaId=tt123:1:1&type=series&request=${created.data.request.id}`);
 expect((await call(handler,`/u/${helper}/api/subtitles/translate-source`,'POST',{token:results.data.items[0].token})).status).toBe(202);
 await vi.waitFor(()=>expect(ai.activity(helper)[0]?.status).toBe('completed'));
 // Read persisted state directly: the board's reconciliation must not be what completes this job.
 expect(handler['requests'].get(created.data.request.id).status).toBe('fulfilled');
 expect(downloaded).toHaveBeenCalledTimes(1);
},15000);


it('renders a completed Arabic request in the viewer language while preserving its saved history and read state',async()=>{
 const {handler,metadata,createArtifact}=await fixture();
 vi.spyOn(metadata,'resolve').mockImplementation(async(_media,locale)=>({id:'tt123',type:'series',title:locale==='ar'?'أرض العصابات':'MobLand',poster:'https://image.tmdb.org/'+locale+'.jpg'}));
 const created=await call(handler,`/u/${owner}/api/subtitles/requests?locale=ar`,'POST',{mediaId:'tt123:1:1',type:'series'});
 const artifact=await createArtifact('tt123:1:1','MobLand.S01E01.WEB-DL',true,'series');
 await call(handler,`/u/${helper}/api/subtitles/request-action`,'POST',{id:created.data.request.id,action:'fulfill',subtitleId:artifact.id});
 const english=await call(handler,`/u/${owner}/api/subtitles/inbox?locale=en`);
 expect(english.data.items[0]).toMatchObject({title:'MobLand',poster:'https://image.tmdb.org/en.jpg',mediaId:'tt123:1:1',read:false,downloadUrl:'/ai/download/'+artifact.id+'.srt'});
 expect((await call(handler,`/u/${owner}/api/subtitles/inbox?locale=ar`)).data.items[0].title).toBe('أرض العصابات');
 await call(handler,`/u/${owner}/api/subtitles/request-action`,'POST',{id:created.data.request.id,action:'read'});
 expect((await call(handler,`/u/${owner}/api/subtitles/inbox?locale=en`)).data.items[0]).toMatchObject({title:'MobLand',read:true});
 expect(handler['requests'].get(created.data.request.id).title).toBe('أرض العصابات');
 expect((await call(handler,`/u/${helper}/api/subtitles/inbox?locale=en`)).data.items).toEqual([]);
});
