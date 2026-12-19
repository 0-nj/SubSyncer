import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,readdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {SelectionRecheck,type SelectionInput} from '../src/selection-recheck.js';
import {SelectionStore} from '../src/selection-store.js';
import {PrivateRecords} from '../src/private-records.js';
import {VideoTimingService} from '../src/video-sync/service.js';
import {ProviderHub} from '../src/providers.js';
import {loadConfig} from '../src/config.js';

// 2026-12-19, "no Arabic subtitle" for Dune: Part Two: links evicted after 27 minutes (410), an OpenSubtitles 401 on the
// picked file although the list had other checked Arabic files (502).
const config={...loadConfig({PUBLIC_MODE:'true'}),torboxApiKey:'k'};
const srt=(word:string)=>Array.from({length:40},(_,i)=>`${i+1}\n00:${String(i).padStart(2,'0')}:01,000 --> 00:${String(i).padStart(2,'0')}:03,000\n${word} ${i}`).join('\n\n');
const input:SelectionInput={owner:'a'.repeat(32),mediaId:'tt15239678',type:'movie',extras:{},original:'',sourceUrl:'https://subs.example/file/1.srt',fallback:{offset:0,rate:1,flags:''},filename:'Dune.srt',language:'ar',
 alternatives:[{original:srt('مرحبا'),filename:'Checked.srt',language:'ar'},{original:srt('أهلا'),filename:'Other.srt',language:'ar'}]};
const id=(path:string)=>path.split('/')[2]!.replace('.srt','');
const dirs:string[]=[],temp=()=>{const dir=mkdtempSync(join(tmpdir(),'links-'));dirs.push(dir);return dir;};
const timing=()=>{const t=new VideoTimingService();vi.spyOn(t,'cached').mockReturnValue(null);vi.spyOn(t,'prepare').mockResolvedValue({extras:{},reference:null,status:'unavailable'});return t;};
afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers();for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});

it('keeps far more than the former 1,000 links and stores a shared text once',()=>{
 const store=new SelectionStore<{n:number}>(temp()),text=srt('مرحبا');
 const ids=Array.from({length:3000},(_,n)=>store.put('key'+n,{n},['',text])!);
 expect(new Set(ids).size).toBe(3000);
 expect(store.get(ids[0]!)).toEqual({value:{n:0},texts:['',text]});
 expect((store as unknown as {bytes:number}).bytes).toBeLessThan(3000*200);
});
it('drops the oldest links first when full, and never the text of a newer link',()=>{
 vi.useFakeTimers();vi.spyOn(console,'warn').mockImplementation(()=>{});
 const store=new SelectionStore<{n:number}>(undefined,40_000),shared=srt('مشترك'),ids:string[]=[];
 for(let n=0;n<400;n++){ids.push(store.put('key'+n,{n},[shared])!);vi.advanceTimersByTime(1000);}
 expect(store.has(ids[0]!)).toBe(false);expect(store.get(ids[399]!)?.texts).toEqual([shared]);
 const kept=ids.map(x=>store.has(x));expect(kept.indexOf(true)).toBe(kept.lastIndexOf(false)+1);
});
it('a list handed out again gets a full day from then',()=>{
 vi.useFakeTimers();const store=new SelectionRecheck(timing(),()=>config),path=store.ticket(input)!;
 vi.advanceTimersByTime(23*3600000);expect(store.ticket(input)).toBe(path);
 vi.advanceTimersByTime(23*3600000);expect(store.get(id(path))?.alternatives).toHaveLength(2);
 vi.advanceTimersByTime(3600001);expect(store.get(id(path))).toBeUndefined();
});
it('moves links saved one file each into the shared store',()=>{
 const dir=temp(),old='O'.repeat(32);
 new PrivateRecords<unknown>(dir).put(old,{...input,key:'k1',expires:Date.now()+3600000});
 new PrivateRecords<unknown>(dir).put('E'.repeat(32),{...input,key:'k2',expires:Date.now()-1});
 const store=new SelectionRecheck(timing(),()=>config,dir);
 expect(store.get(old)).toMatchObject({filename:'Dune.srt',alternatives:input.alternatives});expect(store.ownerOf(old)).toBe(input.owner);
 expect(store.get('E'.repeat(32))).toBeUndefined();expect(readdirSync(dir).filter(f=>f.endsWith('.bin'))).toEqual([]);
});
it('serves a checked file of the same list when every download is refused, for a minute only',async()=>{
 vi.useFakeTimers({toFake:['Date']});const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});let status=401;
 const store=new SelectionRecheck(timing(),()=>config,undefined,undefined,async()=>status===200?{verification:{ok:true,status:200},timeline:[],blocked:false,content:srt('الملف')} as never:{verification:{ok:false,status:502,providerStatus:status},timeline:[],blocked:false} as never);
 const link=id(store.ticket({...input,backupUrls:['https://subs.example/file/2.srt']})!);
 const first=await store.download(link);
 expect(first?.body).toContain('مرحبا');expect(first).toMatchObject({fallbackUsed:true});
 expect(warn.mock.calls.flat().join()).toContain('"event":"selection_alternative_served"');
 status=200;vi.setSystemTime(Date.now()+61000);
 expect((await store.download(link))?.body).toContain('الملف');
});
it('still reports the failure when there is no other file',async()=>{
 const store=new SelectionRecheck(timing(),()=>config,undefined,undefined,async()=>({verification:{ok:false,status:502,providerStatus:401},timeline:[],blocked:false}) as never);
 await expect(store.download(id(store.ticket({...input,alternatives:[]})!))).rejects.toMatchObject({status:401});
});

function openSubtitles(){
 let logins=0,refuse:(token:string)=>boolean=()=>false;const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
 const hub=new ProviderHub((async(url:string,init?:RequestInit)=>{const u=String(url),token=String((init?.headers as Record<string,string>)?.Authorization??'');
  if(u.endsWith('/login'))return json({token:'t'+(++logins)});
  if(u.includes('/subtitles?'))return json({data:[{attributes:{language:'ar',release:'Dune',files:[{file_id:7,file_name:'Dune.srt'}]}}]});
  if(u.endsWith('/download'))return refuse(token)?json({message:'invalid token'},401):json({link:'https://dl.example/7.srt'});
  if(u.startsWith('https://dl.example/'))return new Response(srt('الملف'));
  return json({},404);}) as typeof fetch);
 const c={...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),publicUrl:'https://subs.example',langPref:['ar'],opensubtitlesApiKey:'key',opensubtitlesUsername:'u',opensubtitlesPassword:'p'};
 const row=async()=>{const found=(await hub.search(c as never,'movie','tt15239678')).subtitles.find(s=>s.upstream==='opensubtitles-api')!;return found.url.split('/').pop()!.replace('.srt','');};
 return {hub,row,logins:()=>logins,refuse:(f:(token:string)=>boolean)=>{refuse=f;}};
}
it('logs in to OpenSubtitles again when a kept login is refused for a download',async()=>{
 vi.useFakeTimers({toFake:['Date']});vi.spyOn(console,'log').mockImplementation(()=>{});
 const os=openSubtitles(),token=await os.row();expect(os.logins()).toBe(1);
 os.refuse(t=>t==='Bearer t1');vi.setSystemTime(Date.now()+3600000);
 expect(await os.hub.download(token)).toContain('الملف');expect(os.logins()).toBe(2);
});
it('does not keep logging in to an account that is refused',async()=>{
 vi.useFakeTimers({toFake:['Date']});vi.spyOn(console,'warn').mockImplementation(()=>{});
 const os=openSubtitles(),token=await os.row();os.refuse(()=>true);
 await expect(os.hub.download(token)).rejects.toMatchObject({status:401});expect(os.logins()).toBe(1);
 vi.setSystemTime(Date.now()+3600000);
 await expect(os.hub.download(token)).rejects.toMatchObject({status:401});
 await expect(os.hub.download(token)).rejects.toMatchObject({status:401});expect(os.logins()).toBe(2);
});
