// AI subtitle sharing between servers (2026-12-15): a self-hosted sender, the hub's review queue and read-back.
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer,type Server} from 'node:http';
import {randomBytes} from 'node:crypto';
import type {AddressInfo} from 'node:net';
import {AITranslationService} from '../src/ai/service.js';
import {AIShareReceiver,AIShareSender,SHARE_REGISTRATIONS_PER_DAY} from '../src/ai/share.js';
import {parseAISubtitles,sha256,timingHash} from '../src/ai/subtitles.js';
import type {AIArtifact} from '../src/ai/types.js';
import {aiShare,saveRuntimeSettings} from '../src/runtime-settings.js';
import {AdMemory} from '../src/shift/ad-memory.js';

let dirs:string[]=[],servers:Server[]=[];
beforeEach(()=>{dirs=[];servers=[];});
afterEach(async()=>{vi.unstubAllEnvs();await Promise.all(servers.map(s=>new Promise(r=>s.close(r))));for(const d of dirs)rmSync(d,{recursive:true,force:true});});
const temp=(name:string)=>{const d=mkdtempSync(join(tmpdir(),name));dirs.push(d);return d;};

const clock=(t:number)=>{const ms=Math.round(t*1000);return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');};
const WORDS=['مرحبا','يا','صديقي','كيف','حالك','اليوم','نحن','ذاهبون','إلى','البيت','الآن','هل','تسمعني','جيدا','سنلتقي','غدا','في','المدينة'];
function arabicSrt(seed:number,lines=60){
 let s=seed;const pick=()=>{s=s*16807%2147483647;return WORDS[s%WORDS.length];};
 return Array.from({length:lines},(_,i)=>`${i+1}\n${clock(10+i*3)} --> ${clock(12+i*3)}\n${pick()} ${pick()} ${pick()} ${pick()}`).join('\n\n')+'\n';
}
async function localPublic(service:AITranslationService,srt:string,mediaId='tt1',extra:Partial<AIArtifact>={}):Promise<AIArtifact>{
 const cues=parseAISubtitles(srt);
 const a:AIArtifact={id:randomBytes(24).toString('base64url'),key:randomBytes(32).toString('hex'),srt,createdAt:Date.now(),provider:'gemini',model:'gemini-2.5-flash',sourceLanguage:'en',targetLanguage:'ar',public:true,
  metadata:{mediaId,mediaType:'movie',title:'Some Film',release:'Some.Film.2024.1080p.WEB-DL'},cueCount:cues.length,contentHash:sha256(srt),timingHash:timingHash(cues),scopeHash:sha256('public'),cacheHit:false,...extra};
 await (service as any).cache.put(a);return a;
}
/** A hub (receiver) on loopback and a self-hosted sender pointed at it. */
async function setup(options:{fetch?:typeof fetch;now?:()=>number}={}){
 const hubAds=new AdMemory(),homeAds=new AdMemory();
 const hub=new AITranslationService({cacheDir:temp('hub-ai-')}),home=new AITranslationService({cacheDir:temp('home-ai-')});
 const receiver=new AIShareReceiver(hub,{dir:temp('hub-share-'),enabled:()=>true,adStore:()=>hubAds});
 const server=createServer((req,res)=>{void receiver.handle(req,res,new URL(req.url??'/','http://x'),'203.0.113.9').then(done=>{if(!done){res.writeHead(404);res.end();}});});
 servers.push(server);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const url='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 const sender=new AIShareSender(home,{dir:temp('home-share-'),enabled:()=>true,url:()=>url,fetch:options.fetch,now:options.now,adStore:()=>homeAds});
 return {hub,home,receiver,sender,url,hubAds,homeAds};
}

it('sends a public AI subtitle to the hub, where it waits for review; approval makes it public there',async()=>{
 const bodies:string[]=[];
 const {hub,home,receiver,sender}=await setup({fetch:(async(input:any,init:any)=>{if(String(input).endsWith('/upload'))bodies.push(String(init.body));return fetch(input,init);}) as typeof fetch});
 const a=await localPublic(home,arabicSrt(7));
 expect(sender.enqueue(a)).toBe(true);await sender.kick();
 expect(sender.status()).toMatchObject({registered:true,sent:1,refused:0,queued:0,blocked:false});
 // Only what the hub needs: no ids, keys, scopes or hashes of this server.
 const sent=JSON.parse(bodies[0]!);
 expect(Object.keys(sent).sort()).toEqual(['metadata','model','provider','sourceLanguage','srt','targetLanguage']);
 expect(Object.keys(sent.metadata).sort()).toEqual(['mediaId','mediaType','release','title']);
 expect(await hub.publicForMedia('tt1','movie')).toEqual([]);
 const [row]=receiver.list();expect(row).toMatchObject({sent:1,accepted:1,refused:0,autoApprove:false,blocked:false});
 const pending=(await hub.latest({scope:undefined})).items;expect(pending).toEqual([]);
 const id=[...(receiver as any).servers.get(row!.id).files][0];
 expect(receiver.serverOf(id)).toBe(row!.id);
 const stored=await hub.lookup(id);expect(stored).toMatchObject({public:false,metadata:{source:'network',mediaId:'tt1'}});
 await hub.publishArtifact(id);
 const live=await hub.publicForMedia('tt1','movie');expect(live.map(x=>x.id)).toEqual([id]);expect(live[0]!.srt).toBe(stored!.srt);
});

it('auto-approve publishes at once; a duplicate and a non-Arabic file are refused and leave the queue',async()=>{
 const {hub,home,receiver,sender}=await setup();
 const first=await localPublic(home,arabicSrt(11));sender.enqueue(first);await sender.kick();
 receiver.update(receiver.list()[0]!.id,{autoApprove:true});
 const second=await localPublic(home,arabicSrt(12),'tt5');sender.enqueue(second);await sender.kick();
 expect((await hub.publicForMedia('tt5','movie')).length).toBe(1);
 // The same text again (another file id here) is a duplicate on the hub.
 const again=await localPublic(home,arabicSrt(12),'tt5',{key:randomBytes(32).toString('hex')});sender.enqueue(again);await sender.kick();
 const english=Array.from({length:40},(_,i)=>`${i+1}\n${clock(5+i*3)} --> ${clock(6+i*3)}\nHello there my friend number ${i}`).join('\n\n')+'\n';
 const bad=await localPublic(home,english,'tt6');sender.enqueue(bad);await sender.kick();
 expect(sender.status()).toMatchObject({sent:2,refused:2,queued:0});
 expect(receiver.list()[0]).toMatchObject({sent:4,accepted:2,refused:2});
});

it('never sends files read from the hub, private files, cache hits or OpenAI-compatible results; nothing when sharing is off',async()=>{
 const {home,sender}=await setup();
 const a=await localPublic(home,arabicSrt(21));
 expect(sender.enqueue({...a,public:false})).toBe(false);
 expect(sender.enqueue({...a,cacheHit:true})).toBe(false);
 expect(sender.enqueue({...a,provider:'compatible'})).toBe(false);
 expect(sender.enqueue({...a,metadata:{...a.metadata,source:'network'}})).toBe(false);
 const off=new AIShareSender(home,{enabled:()=>false});expect(off.enqueue(a)).toBe(false);
 expect(sender.status().queued).toBe(0);
});

it('a blocked server stops sending and reading; a wrong key is refused',async()=>{
 const {home,receiver,sender,url}=await setup();
 sender.enqueue(await localPublic(home,arabicSrt(31)));await sender.kick();
 receiver.update(receiver.list()[0]!.id,{blocked:true});
 sender.enqueue(await localPublic(home,arabicSrt(32),'tt2'));await sender.kick();
 expect(sender.status()).toMatchObject({blocked:true,queued:0,lastError:'The hub blocked this server'});
 expect(await sender.readBack('tt9','movie','ar')).toBe(0);
 const forged=await fetch(url+'/api/ai-share/media?mediaId=tt1&type=movie&lang=ar',{headers:{Authorization:'Bearer '+'a'.repeat(32)+'.'+'b'.repeat(43)}});
 expect(forged.status).toBe(401);
});

it('reads the hub\'s approved files for the title played, once per six hours, and keeps them as public files here',async()=>{
 const calls:string[]=[];
 const {hub,home,sender}=await setup({fetch:(async(input:any,init:any)=>{calls.push(String(input));return fetch(input,init);}) as typeof fetch});
 // A public file on the hub from someone else.
 await localPublic(hub,arabicSrt(41),'tt3');
 expect(await sender.readBack('tt3','movie','ar')).toBe(1);
 const kept=await home.publicForMedia('tt3','movie');
 expect(kept).toHaveLength(1);expect(kept[0]!.metadata.source).toBe('network');
 // Kept files are never sent back.
 expect(sender.enqueue(kept[0]!)).toBe(false);
 const reads=calls.filter(c=>c.includes('/media?')).length;
 expect(await sender.readBack('tt3','movie','ar')).toBe(0);
 expect(calls.filter(c=>c.includes('/media?')).length).toBe(reads);
});

it('read-back keeps only files for the title asked for',async()=>{
 const home=new AITranslationService({cacheDir:temp('home-only-')});
 const srt=arabicSrt(51);
 const fake=(async(input:any)=>{const u=String(input);
  if(u.endsWith('/register'))return new Response(JSON.stringify({server:'s'.repeat(32),key:'s'.repeat(32)+'.'+'k'.repeat(43)}),{status:201});
  return new Response(JSON.stringify({items:[{srt,provider:'gemini',model:'m',sourceLanguage:'en',targetLanguage:'ar',metadata:{mediaId:'tt999',mediaType:'movie'}}]}),{status:200});}) as typeof fetch;
 const sender=new AIShareSender(home,{enabled:()=>true,url:()=>'https://hub.example',fetch:fake});
 expect(await sender.readBack('tt4','movie','ar')).toBe(0);
 expect(await home.publicForMedia('tt999','movie')).toEqual([]);
});

it('limits new servers per address, and answers 404 when this server does not receive',async()=>{
 const {url}=await setup();
 for(let i=0;i<SHARE_REGISTRATIONS_PER_DAY;i++)expect((await fetch(url+'/api/ai-share/register',{method:'POST',body:'{}'})).status).toBe(201);
 expect((await fetch(url+'/api/ai-share/register',{method:'POST',body:'{}'})).status).toBe(429);
 const off=new AIShareReceiver(new AITranslationService({cacheDir:temp('off-')}),{enabled:()=>false});
 const res:any={status:0,writeHead(s:number){this.status=s;},end(){}};
 expect(await off.handle({} as any,res,new URL('http://x/api/ai-share/register'),'x')).toBe(true);expect(res.status).toBe(404);
});

it('the Self-host tick turns sharing on; a public server (SELF_HOST_FEATURES=false) never shares',()=>{
 vi.stubEnv('ADMIN_STATE_DIR',temp('admin-'));
 expect(aiShare()).toBe(false);
 vi.stubEnv('AI_SHARE','true');expect(aiShare()).toBe(true);
 saveRuntimeSettings({aiShare:false});expect(aiShare()).toBe(false);
 vi.stubEnv('SELF_HOST_FEATURES','false');expect(aiShare()).toBe(false);
 expect(()=>saveRuntimeSettings({aiShare:true})).toThrow(/locked/);
});

it('ads: a sharing server sends its AI-flagged lines and decisions once a day; the hub only lists them',async()=>{
 let offset=0;const {receiver,sender,hubAds,homeAds}=await setup({now:()=>Date.now()+offset});
 homeAds.aiAd('ترجمة وتعديل: فريق النجوم');homeAds.aiAd('Subtitles by MegaSubs Team');
 homeAds.decide('Visit BestSubs.example for more','block');homeAds.decide('Thank you for watching, my friend.','allow');
 await sender.syncAds();
 const list=receiver.adList();
 expect(list.map(r=>r.text).sort()).toEqual(['subtitles by megasubs team','thank you for watching, my friend.','visit bestsubs.example for more','ترجمة وتعديل: فريق النجوم'].sort());
 expect(list.find(r=>r.text.startsWith('visit'))).toMatchObject({servers:1,block:1,allow:0});
 expect(sender.status()).toMatchObject({adLines:4});
 // Nothing is removed on the hub until its admin decides.
 expect(hubAds.decision('Visit BestSubs.example for more')).toBeUndefined();
 // Within a day nothing is sent again.
 homeAds.aiAd('Another Team Credit Line');await sender.syncAds();expect(receiver.adList()).toHaveLength(4);
 // Next day only the new line goes.
 offset=25*3600000;await sender.syncAds();expect(receiver.adList()).toHaveLength(5);expect(sender.status().adLines).toBe(5);
});

it('ads: sharing servers read the hub\'s Block/Allow list; their own decisions win; a blocked server\'s lines stop counting',async()=>{
 const {receiver,sender,hubAds,homeAds}=await setup();
 hubAds.decide('Download more at SubsWorld.example','block');hubAds.decide('Okay, see you tomorrow then.','allow');hubAds.decide('Shared Team Signature Line','block');
 homeAds.decide('Shared Team Signature Line','allow');
 await sender.syncAds();
 expect(homeAds.decision('Download more at SubsWorld.example')).toBe('block');
 expect(homeAds.decision('Okay, see you tomorrow then.')).toBe('allow');
 expect(homeAds.decision('Shared Team Signature Line')).toBe('allow');
 expect(homeAds.hubList().find(r=>r.text==='shared team signature line')).toMatchObject({decision:'block',local:'allow'});
 expect(sender.status().hubDecisions).toBe(3);
 // The hub's own decision (block) and this server's allow are both kept; the server's allow went up as a vote.
 expect(receiver.adList().find(r=>r.text==='shared team signature line')).toMatchObject({allow:1});
 receiver.update(receiver.list()[0]!.id,{blocked:true});
 expect(receiver.adList()).toEqual([]);
});

it('ads: the hub refuses sound tags, empty and over-long lines and counts each server once per line',async()=>{
 const {receiver,url}=await setup();
 const reg=await (await fetch(url+'/api/ai-share/register',{method:'POST',body:'{}'})).json() as {key:string};
 const post=(body:unknown)=>fetch(url+'/api/ai-share/ads',{method:'POST',headers:{Authorization:'Bearer '+reg.key},body:JSON.stringify(body)});
 expect((await post({ai:[{text:'[music]'},{text:''},{text:'x'},{text:42},{text:'Real Ad Line Here'},{text:'Real Ad Line Here'}],decisions:[{text:'Real Ad Line Here',decision:'delete'}]})).status).toBe(200);
 expect(receiver.adList()).toEqual([expect.objectContaining({text:'real ad line here',servers:1,ai:1,block:0})]);
 for(let i=0;i<3;i++)await post({ai:[]});
 expect((await post({ai:[]})).status).toBe(429);
});
