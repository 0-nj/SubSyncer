import {beforeEach,it,expect,vi} from 'vitest';
const state=vi.hoisted(()=>({address:'8.8.8.8',status:200,location:undefined as string|undefined,declared:undefined as string|undefined,body:Buffer.from('ok'),read:false,requests:[] as Array<{url:string;options:any}>}));
vi.mock('node:dns/promises',()=>({lookup:vi.fn(async(host:string)=>[{address:host==='private.example'?'127.0.0.1':state.address,family:state.address.includes(':')?6:4}])}));
vi.mock('node:https',async()=>{
 const {EventEmitter}=await import('node:events'),{Readable}=await import('node:stream');
 return {request:vi.fn((url:URL,options:any,callback:any)=>{
  state.requests.push({url:url.href,options});const index=state.requests.length;
  const req=new EventEmitter() as any;req.write=()=>{};req.destroy=()=>{};
  req.end=()=>queueMicrotask(()=>{
   const res=new Readable({read(){state.read=true;this.push(state.body);this.push(null);}}) as any;
   res.statusCode=state.location&&index===1?302:state.status;
   res.headers={...(state.location&&index===1?{location:state.location}:{}),...(state.declared?{'content-length':state.declared}:{})};callback(res);
  });return req;
 })};
});
vi.mock('node:http',async()=>({request:(await import('node:https')).request}));
import {publicFetch,remoteFetch,isPublicAddress} from '../src/public-fetch.js';
beforeEach(()=>{state.address='8.8.8.8';state.status=200;state.location=undefined;state.declared=undefined;state.body=Buffer.from('ok');state.read=false;state.requests=[];});
it.each(['127.0.0.1','10.1.2.3','::1','::ffff:127.0.0.1','64:ff9b::a9fe:a9fe','64:ff9b:1::a00:1','2002:7f00:1::','2001:db8::1','198.51.100.1'])('rejects private or translation/reserved address %s',ip=>expect(isPublicAddress(ip)).toBe(false));
it.each(['','false','true'])('blocks hostname-based internal fetches when PUBLIC_MODE=%s',async mode=>{
 const previous=process.env.PUBLIC_MODE;process.env.PUBLIC_MODE=mode;
 try{await expect(remoteFetch('https://private.example/sub.srt')).rejects.toThrow('Unsafe remote address');expect(state.requests).toHaveLength(0);}
 finally{if(previous===undefined)delete process.env.PUBLIC_MODE;else process.env.PUBLIC_MODE=previous;}
});
it('pins the validated DNS result and strips credentials on cross-origin redirects',async()=>{
 state.location='https://other.example/sub.srt';
 const response=await publicFetch('https://cdn.example/sub.srt',{headers:{Authorization:'Bearer secret','Api-Key':'secret',Cookie:'private','X-API-Key':'private'}});
 expect(await response.text()).toBe('ok');expect(state.requests).toHaveLength(2);
 const headers=new Headers(state.requests[1]!.options.headers);expect([...headers.keys()]).toEqual([]);
 const callback=vi.fn();state.requests[1]!.options.lookup('ignored',{all:true},callback);
 // The pinned answer arrives on the next tick, like dns.lookup, so a synchronous connect error can never be uncaught.
 expect(callback).not.toHaveBeenCalled();await new Promise(r=>process.nextTick(r));expect(callback).toHaveBeenCalledWith(null,[{address:'8.8.8.8',family:4}]);
 expect(state.requests[1]!.options.signal).toBe(state.requests[0]!.options.signal);
});
it('rejects a redirect to private DNS before making another request',async()=>{state.location='https://private.example/sub';await expect(publicFetch('https://cdn.example/sub')).rejects.toThrow('Unsafe');expect(state.requests).toHaveLength(1);});
it('rejects malformed redirects without an uncaught callback exception',async()=>{state.location='https://[invalid';await expect(publicFetch('https://cdn.example/sub')).rejects.toThrow();});
it('refuses redirects when requested by the caller',async()=>{state.location='https://other.example/';await expect(publicFetch('https://cdn.example/sub',{redirect:'error'})).rejects.toThrow('redirect refused');expect(state.requests).toHaveLength(1);});
it('rejects an oversized declared body before reading it',async()=>{state.declared='10000001';await expect(publicFetch('https://cdn.example/sub')).rejects.toThrow('too large');expect(state.read).toBe(false);});
it('bounds a chunked response without a Content-Length header',async()=>{state.body=Buffer.alloc(10000001);await expect(publicFetch('https://cdn.example/sub')).rejects.toThrow('too large');});
it('handles bodyless 205 responses and rejects invalid upstream status codes',async()=>{state.status=205;expect((await publicFetch('https://cdn.example/sub')).status).toBe(205);state.status=700;await expect(publicFetch('https://cdn.example/sub')).rejects.toThrow('Invalid remote status');});
