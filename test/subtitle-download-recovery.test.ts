import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync,readdirSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {ProviderHub} from '../src/providers.js';
import {loadConfig} from '../src/config.js';
import {createApp} from '../src/server.js';
import {buildShiftPath} from '../src/shift/route.js';
import {resultFormatPresets,resultFormatExamples} from '../src/label/formats.js';
import {formatResultLabel} from '../src/label/label.js';

const srt=Array.from({length:6},(_,i)=>`${i+1}\n00:00:${String(i*5+1).padStart(2,'0')},000 --> 00:00:${String(i*5+3).padStart(2,'0')},000\n،مرحبا ${i+1}\n`).join('\n');
const config=()=>({...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),wyzieApiKey:'private-test-key'});
const tokenOf=(url:string)=>new URL(url).pathname.split('/')[2]!.replace('.srt','');
afterEach(()=>vi.restoreAllMocks());
async function issue(hub:ProviderHub){return (await hub.search(config(),'movie','tt1')).subtitles[0]!;}
const sourceFetch=(async(url:unknown)=>String(url).includes('/search?')?new Response(JSON.stringify([{id:1,language:'ar',url:'https://cdn.example/movie.srt'}])):new Response(srt)) as typeof fetch;

it('keeps downloaded ticket URLs usable across hub/server restarts without upstream requests',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'subsyncer-download-'));try{
  const first=new ProviderHub(sourceFetch,dir),row=await issue(first),token=tokenOf(row.url);
  expect(await first.download(token)).toBe(srt);
  const fetchAfterRestart=vi.fn(async()=>{throw Error('No public network request expected');});
  const restored=new ProviderHub(fetchAfterRestart as typeof fetch,dir);
  expect(await restored.download(token)).toBe(srt);expect(fetchAfterRestart).not.toHaveBeenCalled();
  const file=readdirSync(join(dir,'tickets')).find(n=>n.endsWith('.bin'))!;
  expect(readFileSync(join(dir,'tickets',file)).includes(Buffer.from('private-test-key'))).toBe(false);
  expect(await restored.download('unknown')).toBeNull();
  vi.spyOn(Date,'now').mockReturnValue(Date.now()+8*86400000);
  expect(await restored.download(token)).toBeNull();
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('serves local shifted downloads after restart and reports expired tickets as 410 rather than 502',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'subsyncer-repair-'));let server:ReturnType<typeof createServer>|undefined;
 try{
  const first=new ProviderHub(sourceFetch,dir),row=await issue(first);await first.download(tokenOf(row.url));
  const fetchAfterRestart=vi.fn(async()=>{throw Error('No Cloudflare or provider request expected');});
  const restored=new ProviderHub(fetchAfterRestart as typeof fetch,dir);
  server=createServer(createApp(config(),{providers:restored}));await new Promise<void>(r=>server!.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  const shifted=await fetch(origin+buildShiftPath({url:row.url,offset:0,rate:1,flags:'hrdna'}));
  expect(shifted.status).toBe(200);expect(shifted.headers.get('content-type')).toContain('application/x-subrip');expect(shifted.headers.get('content-disposition')).toMatch(/^attachment;/);
  const body=await shifted.text();expect(body).toContain('\u202bمرحبا ١،\u202c');expect(body).toContain('00:00:01,000 --> 00:00:03,000');expect(fetchAfterRestart).not.toHaveBeenCalled();
  const missing='https://subs.example/file/'+ 'x'.repeat(32)+'.srt';
  for(const path of [new URL(missing).pathname,buildShiftPath({url:missing,offset:0,rate:1,flags:'hrdna'})]){
   const response=await fetch(origin+path);expect(response.status).toBe(410);expect(await response.json()).toMatchObject({code:'subtitle_ticket_expired'});
  }
 }finally{if(server)await new Promise<void>(r=>server!.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
});

it('does not restore another account or episode under the original ticket URL',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'subsyncer-ticket-isolation-'));try{
  const first=new ProviderHub(sourceFetch,dir),one=await issue(first);await first.download(tokenOf(one.url));
  const second=new ProviderHub((async(url:unknown)=>String(url).includes('/search?')?new Response(JSON.stringify([{id:1,language:'ar',url:'https://cdn.example/another.srt'}])):new Response(srt.replace(/مرحبا/g,'أخرى'))) as typeof fetch,dir);
  const two=(await second.search({...config(),wyzieApiKey:'another-key'},'movie','tt2')).subtitles[0]!;await second.download(tokenOf(two.url));
  expect(two.url).not.toBe(one.url);expect(await second.download(tokenOf(one.url))).toBe(srt);expect(await second.download(tokenOf(two.url))).toContain('أخرى');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('renders Arabic title/quality presets in Arabic while preserving original filenames',()=>{
 const examples=resultFormatExamples(),sample=examples.ar![0]!;
 const preset=resultFormatPresets.find(p=>p.id==='arabic-title')!;
 expect(preset.locale).toBe('ar');
 const preview=preset.format.replace(/\{(\w+)\}/g,(_,field:string)=>sample.fields[field]!);
 expect(preview).toContain('فيلم توضيحي');expect(preview).toContain('ويب ديل');expect(preview).toContain('2160p');expect(preview).toContain('تمت المزامنة');expect(preview).not.toContain('٨٠%');expect(preview.replace(/\b\d{3,4}p\b/g,'')).not.toMatch(/[A-Za-z]/);
 const c={raw:{id:'one',lang:'ar',url:'',fileName:'Original.2160p.WEB-DL.srt'},parsed:{parser:'none' as const,confidence:0,sdh:false,dub:false},score:0,reasons:[],releaseText:''};
 expect(formatResultLabel(c,0,1,'ar','{filename}')).toBe('Original.2160p.WEB-DL.srt');
});
