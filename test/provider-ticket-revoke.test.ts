import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Readable} from 'node:stream';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {loadConfig} from '../src/config.js';
import {UserConfigStore,validateUserConfig,applyUserConfig} from '../src/user-config.js';
import {createApp} from '../src/server.js';
import {ProviderHub} from '../src/providers.js';
import {mockNetwork} from './mock-network.js';

// A keyed /file ticket spends its install's own key: it must stop once that install is deleted or re-keyed.
afterEach(()=>vi.restoreAllMocks());
const dir=()=>mkdtempSync(join(tmpdir(),'ticket-revoke-'));
async function call(app:any,path:string,method='GET'){
 const req=Readable.from([]) as unknown as IncomingMessage;req.method=method;req.url=path;req.headers={host:'subs.example','user-agent':'Player/1.0'};
 Object.defineProperty(req,'socket',{value:{remoteAddress:'203.0.113.9'}});
 let status=0,body='';
 const res={setHeader:()=>{},writeHead:(s:number)=>{status=s;},end:(s?:string)=>{body=s??'';}} as unknown as ServerResponse;
 await app(req,res);return {status,body};
}
const SRT=Array.from({length:6},(_,i)=>`${i+1}\n00:00:0${i},000 --> 00:00:0${i},900\nline ${i}\n`).join('\n');
function setup(){
 const seen:string[]=[];
 const fetcher=vi.fn(async(input:any)=>{const u=String(input);
  if(u.startsWith('https://api.subdl.com/'))return Response.json({subtitles:[{url:'/subtitle/xyz-9.zip',language:'ar',release_name:'Film.2021'}]});
  if(u.startsWith('https://dl.subdl.com/')){seen.push(u.replace(/^https:\/\/dl\.subdl\.com/,''));return new Response(SRT);}
  return Response.json({subtitles:[]});});
 mockNetwork(fetcher);
 const base=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example',CONFIG_DIR:join(dir(),'configs')});
 const store=new UserConfigStore(dir()),saved=validateUserConfig({subdlApiKey:'DUMMY-KEY-A'});
 const who=store.save(saved);
 const providers=new ProviderHub(fetcher as any,dir());
 const app=createApp(base,{users:store,providers});
 // As the server's playback route builds it: the install's settings plus installOwner.
 const search=async()=>{const r=await providers.search({...applyUserConfig(base,saved),installOwner:who},'movie','tt0000002');return new URL(r.subtitles[0]!.url).pathname;};
 return {seen,base,store,who,providers,app,search};
}
it('deleting the install stops its /file links from calling the provider',async()=>{
 const f=setup();const path=await f.search();
 expect((await call(f.app,'/api/config/'+f.who,'DELETE')).status).toBe(200);
 expect((await call(f.app,path,'HEAD')).status).toBe(410);
 expect((await call(f.app,path)).status).toBe(410);
 expect(f.seen).toEqual([]);
});
it('replacing the install key stops links made with the old key; the install keeps working',async()=>{
 const f=setup();const path=await f.search();
 f.store.save(validateUserConfig({subdlApiKey:"DUMMY-KEY-B"}),f.who);
 expect((await call(f.app,path)).status).toBe(410);
 expect(f.seen).toEqual([]);
});
it('a live install still downloads, and a stored copy is still served after deletion',async()=>{
 const f=setup();const path=await f.search();
 const first=await call(f.app,path);
 expect(first.status).toBe(200);expect(f.seen).toEqual(['/subtitle/xyz-9.zip?api_key=DUMMY-KEY-A']);
 await call(f.app,'/api/config/'+f.who,'DELETE');
 const again=await call(f.app,path);
 expect(again.status).toBe(200);expect(f.seen).toHaveLength(1);
});
it('ProviderHub.forget drops the install\'s tickets',async()=>{
 const f=setup();const path=await f.search();const token=path.split('/')[2]!.replace('.srt','');
 expect(await f.providers.hasTicket(token)).toBe(true);
 f.providers.forget(f.who);
 expect(await f.providers.hasTicket(token)).toBe(false);
});
it('the playback route binds the keyed rows it lists to the install',async()=>{
 const f=setup();
 const listed=await call(f.app,'/u/'+f.who+'/subtitles/movie/tt0000002.json');
 expect(listed.status).toBe(200);
 // The list shows /select links; the ProviderHub ticket behind them must carry the install.
 const tickets=[...((f.providers as any).tickets as Map<string,{owner?:string;source:string}>).values()].filter(t=>t.source==='subdl');
 expect(tickets.length).toBeGreaterThan(0);
 expect(tickets.every(t=>t.owner===f.who)).toBe(true);
 await call(f.app,'/api/config/'+f.who,'DELETE');
 expect([...((f.providers as any).tickets as Map<string,{owner?:string}>).values()].some(t=>t.owner===f.who)).toBe(false);
});
