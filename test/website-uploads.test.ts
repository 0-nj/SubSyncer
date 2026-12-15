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


// Website translations (Translate page, Queue) are saved as uploads: private, listed in the admin Uploads tab until an
// admin publishes them. A translation that answers a public request stays public (2026-12-15).
const providerRow={id:'subsource:1',upstream:'subsource',origin:'first-party' as const,lang:'en',releaseName:'Series.S01E01.WEB-DL',url:'https://subs.example/file/'+'s'.repeat(32)+'.srt'};
const english='1\n00:00:01,000 --> 00:00:02,000\nHello\n';
async function translateFromWebsite(request?:string){
 const f=await fixture();
 vi.spyOn(f.providers,'search').mockResolvedValue({errors:[],subtitles:[providerRow]});
 vi.spyOn(f.ai,'sourceContent').mockResolvedValue(english);
 vi.spyOn(f.ai as any,'loadSource').mockResolvedValue(english);
 const id=request?(await call(f.handler,`/u/${owner}/api/subtitles/requests`,'POST',{mediaId:'tt123:1:1',type:'series'})).data.request.id:undefined;
 const results=await call(f.handler,`/u/${helper}/api/subtitles/sources?mediaId=tt123:1:1&type=series${id?'&request='+id:''}`);
 expect(results.status,results.data.err).toBe(200);
 return {...f,token:results.data.items[0].token as string};
}
async function finished(f:Awaited<ReturnType<typeof fixture>>){
 const job=()=>[...(f.ai as any).jobs.values()][0];
 await vi.waitFor(()=>expect(job()?.status).toBe('completed'),{timeout:10000});
 return (await f.service.lookup(job().resultId))!;
}
it('keeps a Translate page translation of a provider subtitle private and labelled as an upload',async()=>{
 const f=await translateFromWebsite();
 const started=await call(f.handler,`/u/${helper}/api/subtitles/translate-source`,'POST',{token:f.token});expect(started.status).toBe(202);
 const job=[...(f.ai as any).jobs.values()][0];expect(job.website).toBe(true);
 void (f.ai as any).run(job).catch(()=>{});
 const artifact=await finished(f);
 expect(artifact).toMatchObject({public:false,metadata:{source:'upload',mediaId:'tt123:1:1'}});
 expect(await f.service.publicForMedia('tt123:1:1','series')).toEqual([]);
},15000);
it('answers a Translate page job with an existing public file instead of a new private copy',async()=>{
 const f=await fixture();
 const shared=await f.service.translate({subtitle:english,config:f.config.ai,scope:'someone-else',sharePublic:true,metadata:{mediaId:'tt123:1:1',mediaType:'series'}});
 expect(shared.public).toBe(true);
 const service=f.service as any;
 const result=await service.translate({subtitle:english,config:f.config.ai,scope:'helper-scope',sharePublic:true,keepPrivate:true,metadata:{mediaId:'tt123:1:1',mediaType:'series'}});
 expect(result).toMatchObject({id:shared.id,public:true,cacheHit:true});
 const fresh=await service.translate({subtitle:'1\n00:00:01,000 --> 00:00:02,000\nBye\n',config:f.config.ai,scope:'helper-scope',sharePublic:true,keepPrivate:true,metadata:{mediaId:'tt123:1:1',mediaType:'series'}});
 expect(fresh.public).toBe(false);
},15000);
it('keeps a translation that answers a public request public',async()=>{
 const f=await translateFromWebsite('request');
 expect((await call(f.handler,`/u/${helper}/api/subtitles/translate-source`,'POST',{token:f.token})).status).toBe(202);
 const job=[...(f.ai as any).jobs.values()][0];expect(job.website).toBeUndefined();
 const artifact=await finished(f);expect(artifact.public).toBe(true);expect(artifact.metadata.source).not.toBe('upload');
},15000);
it('marks Queue jobs as website uploads',async()=>{
 const f=await fixture();
 const id=f.ai.enqueueTarget(helper,f.config,{mediaId:'tt123:1:1',mediaType:'series',title:'Series',season:1,episode:1},undefined,true).id;
 expect((f.ai as any).jobs.get(id).website).toBe(true);
 expect((f.ai as any).jobs.get(f.ai.enqueueTarget(helper,f.config,{mediaId:'tt123:1:2',mediaType:'series',title:'Series',season:1,episode:2}).id).website).toBeUndefined();
});
