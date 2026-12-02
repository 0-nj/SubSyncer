import {expect,it,vi} from 'vitest';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {createApp} from '../src/server.js';
import {loadConfig} from '../src/config.js';
import {ProviderHub} from '../src/providers.js';
import {AISubtitleHTTP} from '../src/ai-http.js';
import {VideoTimingService} from '../src/video-sync/service.js';
import {fetchForRequest} from '../src/upstream/fetch.js';
import * as outbound from '../src/public-fetch.js';
vi.mock('../src/upstream/fetch.js',()=>({fetchForRequest:vi.fn()}));

it('refreshes an unconfirmed list immediately when background video confirmation finishes',async()=>{
 const base=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example',LANG_PREF:'en'});
 const providers=new ProviderHub(),ai=new AISubtitleHTTP(base,providers,{resolve:()=>base});
 let time=10,seed=314159;
 const timeline=Array.from({length:90},()=>{seed=seed*16807%2147483647;time+=2+seed%500/100;return time;});
 const clock=(n:number)=>{const ms=Math.round(n*1000);return '00:'+String(Math.floor(ms/60000)).padStart(2,'0')+':'+String(Math.floor(ms/1000)%60).padStart(2,'0')+','+String(ms%1000).padStart(3,'0');};
 const body=timeline.map((t,i)=>`${i+1}\n${clock(t)} --> ${clock(t+1)}\nHello there ${i}`).join('\n\n');
 const hint={videoHash:'0123456789abcdef'};
 const reference={timeline,source:'embedded' as const,method:'mkv-index' as const,bytesRead:100};
 let ready=false;
 vi.spyOn(ai,'mediaMetadata').mockResolvedValue(null);
 vi.spyOn(ai,'shared').mockResolvedValue({subtitles:[],localSubtitles:new Map()});
 vi.spyOn(outbound,'remoteFetch').mockImplementation(async()=>new Response(body));
 vi.mocked(fetchForRequest).mockResolvedValue({subtitles:[{id:'one',lang:'en',url:'https://cdn.example/one.srt'}],ok:[],failed:[],resolvedPath:null});
 vi.spyOn(VideoTimingService.prototype,'cached').mockImplementation(()=>ready?{extras:hint,reference,status:'ready'}:null);
 vi.spyOn(VideoTimingService.prototype,'peek').mockImplementation(()=>ready?reference:null);
 const prepare=vi.spyOn(VideoTimingService.prototype,'prepare').mockResolvedValue({extras:hint,reference:null,status:'timeout'});
 const server=createServer(createApp(base,{providers,ai}));
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const url='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/subtitles/movie/tt43/videoHash='+hint.videoHash+'.json';
 const fetchRows=async()=>{const response=await fetch(url);expect(response.status).toBe(200);return await response.json() as {subtitles:Array<{id:string}>};};
 try {
  const first=await fetchRows();expect(first.subtitles).toHaveLength(1);expect(first.subtitles[0]!.id).toContain('timing unconfirmed');
  ready=true;
  const confirmed=await fetchRows();expect(confirmed.subtitles).toHaveLength(1);expect(confirmed.subtitles[0]!.id).toContain('in sync');
  expect(vi.mocked(fetchForRequest)).toHaveBeenCalledTimes(4);expect(prepare).toHaveBeenCalledTimes(1);
  expect(await fetchRows()).toEqual(confirmed);expect(vi.mocked(fetchForRequest)).toHaveBeenCalledTimes(4);
 }finally{vi.restoreAllMocks();await new Promise<void>(r=>server.close(()=>r()));}
});

it('expires the unconfirmed list promptly after a temporary timing failure',async()=>{
 const base=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example',LANG_PREF:'en'});
 const providers=new ProviderHub(),ai=new AISubtitleHTTP(base,providers,{resolve:()=>base});
 const hint={videoHash:'0123456789abcdef'};
 let time=10,seed=21;
 const timeline=Array.from({length:90},()=>{seed=seed*16807%2147483647;time+=2+seed%500/100;return time;});
 const clock=(n:number)=>{const ms=Math.round(n*1000);return '00:'+String(Math.floor(ms/60000)).padStart(2,'0')+':'+String(Math.floor(ms/1000)%60).padStart(2,'0')+','+String(ms%1000).padStart(3,'0');};
 const body=timeline.map((t,i)=>`${i+1}\n${clock(t)} --> ${clock(t+1)}\nHello there ${i}`).join('\n\n');
 const reference={timeline,source:'embedded' as const,method:'mkv-index' as const,bytesRead:100};
 vi.spyOn(ai,'mediaMetadata').mockResolvedValue(null);vi.spyOn(ai,'shared').mockResolvedValue({subtitles:[],localSubtitles:new Map()});
 vi.spyOn(outbound,'remoteFetch').mockImplementation(async()=>new Response(body));
 vi.mocked(fetchForRequest).mockResolvedValue({subtitles:[{id:'one',lang:'en',url:'https://cdn.example/one.srt'}],ok:[],failed:[],resolvedPath:null});
 vi.spyOn(VideoTimingService.prototype,'cached').mockReturnValue(null);vi.spyOn(VideoTimingService.prototype,'peek').mockReturnValue(null);
 vi.spyOn(VideoTimingService.prototype,'retryDelayMs').mockReturnValue(25);
 const prepare=vi.spyOn(VideoTimingService.prototype,'prepare').mockResolvedValueOnce({extras:hint,reference:null,status:'unavailable'}).mockResolvedValue({extras:hint,reference,status:'ready'});
 const server=createServer(createApp(base,{providers,ai}));await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const url='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/subtitles/movie/tt44/videoHash='+hint.videoHash+'.json';
 try{
  const first=await fetch(url).then(r=>r.json()) as {subtitles:Array<{id:string}>};expect(first.subtitles[0]!.id).toContain('timing unconfirmed');
  await new Promise(r=>setTimeout(r,50));
  const second=await fetch(url).then(r=>r.json()) as {subtitles:Array<{id:string}>};expect(second.subtitles[0]!.id).toContain('in sync');expect(prepare).toHaveBeenCalledTimes(2);
 }finally{vi.restoreAllMocks();await new Promise<void>(r=>server.close(()=>r()));}
});
