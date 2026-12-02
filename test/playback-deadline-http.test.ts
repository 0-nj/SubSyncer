import {mockNetwork} from './mock-network.js';
import {expect,it,vi} from 'vitest';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {createApp} from '../src/server.js';
import {loadConfig} from '../src/config.js';
import {ProviderHub} from '../src/providers.js';
import {AISubtitleHTTP} from '../src/ai-http.js';

it('returns HTTP before AIO times out even if a dependency never settles',async()=>{
 const base=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'});
 const providers=new ProviderHub();
 const ai=new AISubtitleHTTP(base,providers,{resolve:()=>base});
 const shared=vi.spyOn(ai,'shared').mockResolvedValue({subtitles:[],localSubtitles:new Map()});
 const transport=globalThis.fetch;
 mockNetwork(async(url:Parameters<typeof fetch>[0],init?:RequestInit):Promise<Response>=>String(url).startsWith('http://127.0.0.1:')?transport(url,init):new Promise(()=>{}));
 base.opensubtitlesApiKey='test-key';
 const metadata=vi.spyOn(ai,'mediaMetadata').mockResolvedValue(null);
 const server=createServer(createApp(base,{providers,ai}));
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 try {
  const start=Date.now();
  const response=await fetch('http://127.0.0.1:'+(server.address() as AddressInfo).port+'/subtitles/movie/tt1/videoHash=0123456789abcdef.json');
  const body=await response.json() as {subtitles:unknown[];providerErrors:string[]};
  expect(response.status).toBe(200);expect(Date.now()-start).toBeLessThan(25000);
  expect(body.subtitles).toEqual([]);expect(body.providerErrors).toContain('Playback deadline reached; retry shortly');
 } finally {shared.mockRestore();metadata.mockRestore();vi.unstubAllGlobals();await new Promise<void>(r=>server.close(()=>r()));}
},27000);
