import {afterEach,expect,it,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AISubtitleHTTP} from '../src/ai-http.js';
import {AITranslationService} from '../src/ai/service.js';
import {fitToSource} from '../src/ai/reuse.js';
import {cleanTitleIds,titleIdLookup,type TitleIds} from '../src/ai/title-ids.js';
import {parseAISubtitles} from '../src/ai/subtitles.js';
import {loadConfig,type Config} from '../src/config.js';
import {ProviderHub} from '../src/providers.js';

const dirs:string[]=[];
afterEach(()=>{vi.unstubAllEnvs();vi.restoreAllMocks();for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});
const A='a'.repeat(32),B='b'.repeat(32),MODEL='deepseek/deepseek-v4.1-flash-1214';
/** An episode's dialogue: uneven gaps, as real speech. `seed` = another episode, `shift` = another release of the same one. */
function episode({seed=7,shift=0,lines=400,word='Line'}:{seed?:number;shift?:number;lines?:number;word?:string}={}){
 const clock=(ms:number)=>[Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');
 let x=seed,at=20000;const out:string[]=[];
 for(let i=1;i<=lines;i++){x=(x*16807)%2147483647;at+=1800+x%(i%9?3200:14000);out.push(`${i}\n${clock(at+shift)} --> ${clock(at+shift+1400)}\n${word} number ${'abcdefghij'[i%10]}`);}
 return out.join('\n\n')+'\n';
}
const config=(builtin=true):Config=>({...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),ai:{provider:'openrouter',apiKey:'server-key',model:MODEL,sourceLanguage:'auto',targetLanguage:'ar',sharePublic:true,...(builtin?{builtin:true}:{})}});
const IDS:TitleIds={name:'Sample Show',year:2025,imdbId:'tt123',tmdbId:55,tvdbId:66};
function setup(builtin=true){
 const dir=mkdtempSync(join(tmpdir(),'ai-reuse-'));dirs.push(dir);const c=config(builtin);
 let hold:Promise<void>|undefined;const requests:string[]=[];
 const fetcher=vi.fn(async(_url:any,init?:RequestInit)=>{const body=String(init?.body);requests.push(body);await hold;
  const user=JSON.parse(body).messages.at(-1).content,cues=JSON.parse(user.slice(user.indexOf('{'))).cues;
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({translations:cues.map((cue:any)=>({id:cue.id,text:'هذا سطر مترجم من الحلقة'}))})}}]});});
 const service=new AITranslationService({cacheDir:dir,fetch:fetcher as unknown as typeof fetch,sleep:async()=>{},titleIds:async()=>IDS});
 const handler=new AISubtitleHTTP(c,new ProviderHub(),{service,resolve:()=>c,dailyLimit:0});
 const job=(owner:string,text:string,mediaId='tt123:1:2',release='R')=>{
  const [,season,number]=mediaId.split(':').map(Number),h=handler as any;
  const id=h.ticket(owner,c,{title:'Show',mediaId,mediaType:'series',season,episode:number,release,source:createHash('sha256').update(release+text).digest('hex')},async()=>text,'id:'+release);
  const made=h.jobs.get(id);made.sourceTrusted=true;return made;};
 const run=(j:any)=>(handler as any).run(j);
 const used=(owner:string)=>(handler as any).builtinBudget.status('install:'+owner).used;
 return {handler,service,requests,job,run,used,pause:()=>{let go!:()=>void;hold=new Promise(r=>{go=r;});return()=>{hold=undefined;go();};}};
}

it('a file of another release fits after a move; another episode or a cut without a scene does not',async()=>{
 const source=episode({shift:4200});
 expect(await fitToSource(episode(),source)).toMatchObject({moved:true});
 expect(parseAISubtitles((await fitToSource(episode(),source))!.body)[0]!.start).toBe(parseAISubtitles(source)[0]!.start);
 expect(await fitToSource(source,source)).toMatchObject({moved:false});
 expect(await fitToSource(episode({seed:99}),source)).toBeNull();
 const blocks=source.trim().split('\n\n');
 expect(await fitToSource([...blocks.slice(0,120),...blocks.slice(260)].join('\n\n')+'\n',source)).toBeNull();
});
it('two releases of one episode picked together are translated and charged once, each on its own times',async()=>{
 const s=setup(),go=s.pause();
 const first=s.run(s.job(A,episode(),undefined,'one'));await vi.waitFor(()=>expect(s.requests.length).toBeGreaterThan(0));
 const other=episode({shift:4200,word:'Other'}),secondJob=s.job(A,other,undefined,'two'),second=s.run(secondJob);
 await new Promise(r=>setTimeout(r,300));const paid=s.requests.length;go();
 const [a,b]=await Promise.all([first,second]);
 const before=s.requests.length;expect(before).toBeGreaterThanOrEqual(paid);
 expect(s.requests.some(r=>r.includes('Other number'))).toBe(false);
 expect(s.used(A)).toBe(1);expect(b.id).not.toBe(a.id);expect(b.public).toBe(false);
 expect(parseAISubtitles(b.srt)[0]!.start-parseAISubtitles(a.srt)[0]!.start).toBe(4200);
 expect(await s.service.lookup(secondJob.resultId)).toMatchObject({srt:b.srt});
});
it('a third release takes the finished file, from another install too; another episode is translated',async()=>{
 const s=setup();const a=await s.run(s.job(A,episode(),undefined,'one')),n=s.requests.length;expect(a.public).toBe(true);
 const b=await s.run(s.job(B,episode({word:'Other'}),undefined,'two'));
 expect(b.id).toBe(a.id);expect(s.requests.length).toBe(n);expect(s.used(B)).toBe(0);
 await s.run(s.job(B,episode({seed:99}),'tt123:1:3','three'));expect(s.requests.length).toBeGreaterThan(n);expect(s.used(B)).toBe(1);
});
it('a wrong-timed file of the same episode is translated anew',async()=>{
 const s=setup();await s.run(s.job(A,episode(),undefined,'one'));const n=s.requests.length;
 await s.run(s.job(A,episode({seed:99}),undefined,'two'));expect(s.requests.length).toBeGreaterThan(n);expect(s.used(A)).toBe(2);
});
it('when the translation it waited for fails, the waiting job does its own',async()=>{
 const s=setup(),h=s.handler as any,real=s.service.translate.bind(s.service);let fail!:(e:Error)=>void;
 vi.spyOn(s.service,'translate').mockImplementationOnce(()=>new Promise((_,reject)=>{fail=reject;})).mockImplementation(real);
 const first=s.run(s.job(A,episode(),undefined,'one')).catch((e:Error)=>e);await vi.waitFor(()=>expect(fail).toBeTypeOf('function'),{timeout:8000});
 const second=s.run(s.job(A,episode({shift:4200}),undefined,'two'));await new Promise(r=>setTimeout(r,300));expect(s.used(A)).toBe(0);
 fail(Error('down'));expect(await first).toBeInstanceOf(Error);expect((await second).srt).toContain('مترجم');expect(s.used(A)).toBe(1);
 expect(h.making.runs.size).toBe(0);
},20000);
it("an install's own key translates what it is told",async()=>{
 const s=setup(false);await s.run(s.job(A,episode(),undefined,'one'));const n=s.requests.length;
 await s.run(s.job(A,episode({shift:4200}),undefined,'two'));expect(s.requests.length).toBeGreaterThan(n);
});
it('keeps the name and the three ids with a finished file, and the cache key as it was',async()=>{
 const s=setup();const a=await s.run(s.job(A,episode(),undefined,'one'));
 expect((await s.service.lookup(a.id))!.metadata).toMatchObject({...IDS,title:'Show',mediaId:'tt123:1:2',season:1,episode:2});
 const again=await s.service.translate({subtitle:episode(),config:config().ai!,scope:'x',metadata:{...a.metadata},sharePublic:true});
 expect(again.cacheHit).toBe(true);
});
it('fills in files stored without them, every episode of the title, and leaves the rest alone',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'ai-ids-'));dirs.push(dir);const input=(mediaId:string,seed:number)=>({srt:episode({seed,lines:30}).replace(/Line number \w/g,'هذا سطر مترجم'),provider:'openrouter',model:MODEL,sourceLanguage:'auto',targetLanguage:'ar',metadata:{mediaId,mediaType:'series' as const}});
 const old=new AITranslationService({cacheDir:dir});const one=await old.importShared(input('tt123:1:1',3) as any,'x',false),two=await old.importShared(input('tt123:1:2',4) as any,'x',false);
 expect(one.metadata.name).toBeUndefined();
 const ask=vi.fn(async()=>IDS),service=new AITranslationService({cacheDir:dir,titleIds:ask}),stop=service.startTitleBackfill(5);
 await vi.waitFor(async()=>{for(const f of [one,two])expect((await service.lookup(f.id))!.metadata).toMatchObject(IDS);});stop();
 expect(ask).toHaveBeenCalledOnce();expect((await service.lookup(one.id))!).toMatchObject({srt:one.srt,key:one.key,createdAt:one.createdAt,public:false});
});
it('looks ids up at TMDB, then TVDB for a film, and never trusts a strange value',async()=>{
 vi.stubEnv('TMDB_API_KEY','k');
 const fetcher=vi.fn(async(url:any)=>String(url).includes('/find/')?Response.json({movie_results:[{id:9}]}):Response.json({title:'Film',release_date:'1999-01-01',external_ids:{imdb_id:'tt5'}}));
 const look=titleIdLookup(fetcher as any,{configured:true,remoteId:async()=>77} as any);
 expect(await look('tt5','movie')).toEqual({name:'Film',year:1999,imdbId:'tt5',tmdbId:9,tvdbId:77});
 expect(cleanTitleIds({name:'see https://x.y',year:5,imdbId:'nm1',tmdbId:-1,tvdbId:'x'})).toEqual({});
});
