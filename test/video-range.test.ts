import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const state=vi.hoisted(()=>({status:206,statuses:[] as number[],range:'bytes 0-2/1000',body:Buffer.from('abc'),address:'8.8.8.8',requested:0,read:false,location:undefined as string|undefined,headers:{} as Record<string,string>,responseHeaders:{} as Record<string,string>,dynamicRanges:false}));
vi.mock('node:dns/promises',()=>({lookup:vi.fn(async(host:string)=>[{address:host==='private.example'?'127.0.0.1':state.address,family:4}])}));
vi.mock('node:https',async()=>{
 const {EventEmitter}=await import('node:events');const {Readable}=await import('node:stream');
 return {request:vi.fn((_url:unknown,opts:any,callback:any)=>{
  state.requested++;state.headers=opts.headers;const req=new EventEmitter() as any;
  req.end=()=>{const res=new Readable({read(){state.read=true;this.push(state.body);this.push(null);}}) as any;const redirect=state.location&&state.requested===1;res.statusCode=redirect?302:(state.statuses.shift()??state.status);res.headers=redirect?{location:state.location}:{'content-range':state.range,...state.responseHeaders};if(state.dynamicRanges&&/^bytes=\d+-\d+$/.test(opts.headers.Range))res.headers['content-range']=opts.headers.Range.replace('=',' ')+'/1000';callback(res);};return req;
 })};
});
vi.mock('node:http',async()=>({request:(await import('node:https')).request}));
import {VideoReader,isTorBoxVideo,videoHash,clearVideoReadCache,parseRangeParts,isAioUsenetStream} from '../src/video-sync/range.js';
let reader:VideoReader|undefined;
beforeEach(()=>{clearVideoReadCache();state.responseHeaders={};state.dynamicRanges=false;state.status=206;state.statuses=[];state.range='bytes 0-2/1000';state.body=Buffer.from('abc');state.address='8.8.8.8';state.requested=0;state.read=false;state.location=undefined;});
afterEach(()=>reader?.close());
describe('bounded TorBox video ranges',()=>{
 it('pins a public DNS address and reads only the requested range',async()=>{
  reader=new VideoReader('https://cdn.torbox.app/file');const result=await reader.read(0,2);
  expect(result.bytes.toString()).toBe('abc');expect(result.size).toBe(1000);expect(state.headers.Range).toBe('bytes=0-2');expect(reader.bytesRead).toBe(3);
 });
 it('refuses a host ignoring Range at its response headers, without consuming its body',async()=>{
  state.status=200;reader=new VideoReader('https://cdn.torbox.app/file');await expect(reader.read(0,2)).rejects.toThrow('refused');expect(state.read).toBe(false);expect(reader.bytesRead).toBe(0);
 });
 it('rejects private DNS answers and non-TorBox video URLs before issuing a request',async()=>{
  state.address='127.0.0.1';reader=new VideoReader('https://cdn.torbox.app/file');await expect(reader.read(0,2)).rejects.toThrow('Unsafe');expect(state.requested).toBe(0);
  reader.close();reader=new VideoReader('https://attacker.example/file');await expect(reader.read(0,2)).rejects.toThrow('not TorBox');expect(state.requested).toBe(0);
 });
 it('rejects mismatched content ranges and reads exceeding the total budget',async()=>{
  state.range='bytes 2-4/1000';reader=new VideoReader('https://cdn.torbox.app/file');await expect(reader.read(0,2)).rejects.toThrow('refused');expect(state.read).toBe(false);
  reader.close();state.range='bytes 0-2/1000';reader=new VideoReader('https://cdn.torbox.app/file',[],2);await expect(reader.read(0,2)).rejects.toThrow('budget');expect(state.read).toBe(false);
 });
 it('allows a CDN origin confirmed by the TorBox API and rejects lookalike domains',async()=>{
  reader=new VideoReader('https://new-cdn.example/file',[],1024,5000,['https://new-cdn.example']);expect((await reader.read(0,2)).bytes.toString()).toBe('abc');
  expect(isTorBoxVideo(new URL('https://torbox.app.attacker.example/file'))).toBe(false);expect(isTorBoxVideo(new URL('http://cdn.torbox.app/file'))).toBe(false);
 });
 it('reads an AIOStreams Usenet stream only on its stream path of a confirmed origin',async()=>{
  const url='https://aio.example/api/v1/usenet/stream/abcdefgh1234/Show.S01E01.mkv';
  reader=new VideoReader(url,['https://aio.example'],1024,5000,[],undefined,['https://aio.example']);expect((await reader.read(0,2)).bytes.toString()).toBe('abc');
  // Without the confirmed origin, or off the stream path: the answer is refused before any byte is read.
  reader.close();state.read=false;reader=new VideoReader(url,['https://aio.example']);await expect(reader.read(0,2)).rejects.toThrow();expect(state.read).toBe(false);
  reader.close();state.read=false;reader=new VideoReader('https://aio.example/static/500.mp4',['https://aio.example'],1024,5000,[],undefined,['https://aio.example']);await expect(reader.read(0,2)).rejects.toThrow();expect(state.read).toBe(false);
  expect(isAioUsenetStream(new URL('https://aio.example/api/v1/usenet/stream/abcdefgh1234'))).toBe(true);
  expect(isAioUsenetStream(new URL('http://aio.example/api/v1/usenet/stream/abcdefgh1234/x.mkv'))).toBe(false);
  expect(isAioUsenetStream(new URL('https://aio.example/api/v1/usenet/library/abc/play'))).toBe(false);
  expect(isAioUsenetStream(new URL('https://aio.example/api/v1/usenet/stream/abcdefgh1234/x.mkv?u=https://evil'))).toBe(false);
 });
 it('follows an AIOStreams playback link to its Usenet stream and reads it',async()=>{
  state.location='https://aio.example/api/v1/usenet/stream/'+'a'.repeat(746);
  reader=new VideoReader('https://aio.example/api/v1/debrid/playback/cfg/x/y/z/f.mkv',['https://aio.example'],1024,5000,[],undefined,['https://aio.example']);
  expect((await reader.read(0,2)).bytes.toString()).toBe('abc');expect(state.requested).toBe(2);
 });
 it('follows an AIOStreams playback link to its engine stream (newer AIOStreams builds) and reads it',async()=>{
  state.location='https://aio.example/api/v1/engine/stream/'+'a'.repeat(746);
  reader=new VideoReader('https://aio.example/api/v1/debrid/playback/cfg/x/y/z/f.mkv',['https://aio.example'],1024,5000,[],undefined,['https://aio.example']);
  expect((await reader.read(0,2)).bytes.toString()).toBe('abc');expect(state.requested).toBe(2);
  expect(isAioUsenetStream(new URL('https://aio.example/api/v1/engine/stream/abcdefgh1234'))).toBe(true);
  expect(isAioUsenetStream(new URL('https://aio.example/api/v1/engine/stream/abcdefgh1234?u=https://evil'))).toBe(false);
  expect(isAioUsenetStream(new URL('https://aio.example/api/v1/engine/other/abcdefgh1234'))).toBe(false);
 });
 it('does not follow an AIOStreams Usenet link that redirects to its error placeholder',async()=>{
  state.location='https://aio.example/static/500.mp4';
  reader=new VideoReader('https://aio.example/api/v1/usenet/stream/abcdefgh1234/x.mkv',['https://aio.example'],1024,5000,[],undefined,['https://aio.example']);
  await expect(reader.read(0,2)).rejects.toThrow();expect(state.read).toBe(false);
 });
 it('computes the official file-size plus little-endian chunk hash with 64-bit wrapping',()=>{
  const head=Buffer.alloc(65536),tail=Buffer.alloc(65536);head.writeBigUInt64LE((1n<<64n)-1n);tail.writeBigUInt64LE(5n);
  expect(videoHash(1000000,head,tail)).toBe((1000004n).toString(16).padStart(16,'0'));
 });
});

it('retries a temporary CDN failure once, without downloading its error body',async()=>{
 state.statuses=[503,206];const report=vi.fn();
 reader=new VideoReader('https://cdn.torbox.app/private-token',[],1024,5000,[],report);
 expect((await reader.read(0,2)).bytes.toString()).toBe('abc');expect(state.requested).toBe(2);
 expect(reader.bytesRead).toBe(3);expect(report).toHaveBeenCalledWith(expect.objectContaining({event:'video_timing_retry',status:503,attempt:2}));
 expect(JSON.stringify(report.mock.calls)).not.toContain('private-token');
});
it.each([401,403,429,200])('does not immediately retry a refused or rate-limited HTTP %s range',async status=>{
 state.status=status;reader=new VideoReader('https://cdn.torbox.app/file');
 await expect(reader.read(0,2)).rejects.toMatchObject({status});expect(state.requested).toBe(1);expect(state.read).toBe(false);
});
it('bounds repeated temporary failures to two requests',async()=>{
 state.status=503;reader=new VideoReader('https://cdn.torbox.app/file');
 await expect(reader.read(0,2)).rejects.toMatchObject({status:503,retryable:true});expect(state.requested).toBe(2);
});
it('coalesces duplicate reads and reuses bounded chunks without charging the byte budget twice',async()=>{
 reader=new VideoReader('https://cdn.torbox.app/file',[],3);
 const [a,b]=await Promise.all([reader.read(0,2),reader.read(0,2)]);expect(a).toEqual(b);
 expect((await reader.read(0,2)).bytes.toString()).toBe('abc');expect(state.requested).toBe(1);expect(reader.bytesRead).toBe(3);
 expect((await reader.read(1,2)).bytes.toString()).toBe('bc');expect(state.requested).toBe(1);
});

it.each(['http','https'])('never reads %s video from a host that is not TorBox',async protocol=>{
 reader=new VideoReader(protocol+'://media.example/movie.mp4');
 await expect(reader.read(0,2)).rejects.toThrow('not TorBox');expect(state.requested).toBe(0);
});
it('follows a stream addon redirect only when it lands on TorBox',async()=>{
 for(const target of ['https://cdn.torbox.app/file.mp4','https://cdn.example/file.mp4','http://private.example/file.mp4','https://download.real-debrid.com/file','https://cdn.alldebrid.com/file','https://premiumize.me/file','https://debrid-link.com/file','https://offcloud.com/file']){
  clearVideoReadCache();state.requested=0;state.location=target;reader?.close();reader=new VideoReader('https://addon.example/play',['https://addon.example']);
  if(target.includes('torbox')){expect((await reader.read(0,2)).bytes.toString()).toBe('abc');expect(state.requested).toBe(2);}
  else{await expect(reader.read(0,2)).rejects.toThrow();expect(state.requested).toBe(1);}
 }
});
it('refuses video served by the addon itself and debrid even with an explicitly supplied origin',async()=>{
 reader=new VideoReader('https://addon.example/movie.mp4',['https://addon.example']);await expect(reader.read(0,2)).rejects.toThrow('refused');expect(state.read).toBe(false);
 reader.close();state.requested=0;reader=new VideoReader('https://download.real-debrid.com/file',[],1024,5000,['https://download.real-debrid.com']);await expect(reader.read(0,2)).rejects.toThrow();expect(state.requested).toBe(0);
});

it('shares bounded metadata between sync and AI readers and still enforces each reader budget',async()=>{
 reader=new VideoReader('https://cdn.torbox.app/file');await reader.read(0,2);
 const other=new VideoReader('https://cdn.torbox.app/file',[],3),tooSmall=new VideoReader('https://cdn.torbox.app/file',[],2);
 try{expect((await other.read(0,2)).bytes.toString()).toBe('abc');expect(state.requested).toBe(1);expect(other.bytesRead).toBe(3);await expect(tooSmall.read(0,2)).rejects.toMatchObject({code:'read_budget'});}finally{other.close();tooSmall.close();}
});

it('a 429 pauses the whole host (every file link), not other hosts',async()=>{
 state.status=429;reader=new VideoReader('https://cdn.torbox.app/private-token');
 await expect(reader.read(0,2)).rejects.toMatchObject({code:'rate_limited'});
 state.status=206;
 const ai=new VideoReader('https://cdn.torbox.app/private-token'),sameHost=new VideoReader('https://cdn.torbox.app/other-account'),other=new VideoReader('https://cdn2.torbox.app/other-account');
 try{await expect(ai.read(0,2)).rejects.toMatchObject({code:'rate_limited',host:'cdn.torbox.app'});await expect(sameHost.read(0,2)).rejects.toMatchObject({code:'rate_limited'});expect(state.requested).toBe(1);expect((await other.read(0,2)).bytes.toString()).toBe('abc');expect(state.requested).toBe(2);}finally{ai.close();other.close();}
});

it('reads multiple binary subtitle packets in a single bounded HTTP request',async()=>{
 const boundary='test-boundary',packet=Buffer.from([0,255,13,10]);
 state.responseHeaders={'content-type':'multipart/byteranges; boundary="'+boundary+'"'};
 state.body=Buffer.concat([Buffer.from('--'+boundary+'\r\nContent-Type: application/octet-stream\r\nContent-Range: bytes 10-13/1000\r\n\r\n'),packet,Buffer.from('\r\n--'+boundary+'\r\nContent-Range: bytes 0-2/1000\r\n\r\nabc\r\n--'+boundary+'--\r\n')]);
 reader=new VideoReader('https://cdn.torbox.app/file',[],7);
 const parts=await reader.readMany([{from:0,to:2},{from:10,to:13}]);
 expect(parts.map(p=>p.bytes)).toEqual([Buffer.from('abc'),packet]);expect(reader.bytesRead).toBe(7);expect(state.requested).toBe(1);expect(state.headers.Range).toBe('bytes=0-2,10-13');
});

it('rejects incomplete multipart responses rather than returning partial subtitle text',()=>{
 const body=Buffer.from('--b\r\nContent-Range: bytes 0-2/1000\r\n\r\nabc\r\n--b--\r\n');
 expect(()=>parseRangeParts(body,'multipart/byteranges; boundary=b',[{from:0,to:2},{from:10,to:12}],'https://cdn.torbox.app/file')).toThrow('Incomplete multipart');
 expect(()=>parseRangeParts(body,'multipart/byteranges; boundary=b',[{from:0,to:1}],'https://cdn.torbox.app/file')).toThrow('Mismatched multipart');
});

it('falls back to bounded ordinary reads if a host does not support multipart ranges',async()=>{
 state.dynamicRanges=true;reader=new VideoReader('https://cdn.torbox.app/file');
 const parts=await reader.readMany([{from:0,to:2},{from:10,to:12}]);
 expect(parts.map(p=>p.bytes.toString())).toEqual(['abc','abc']);expect(state.requested).toBe(3);expect(reader.supportsMultipart).toBe(false);
 await reader.readMany([{from:20,to:22},{from:30,to:32}]);expect(state.requested).toBe(5);
});

it('honors a multipart 429 without falling back to more requests',async()=>{
 state.status=429;state.responseHeaders={'retry-after':'144'};reader=new VideoReader('https://cdn.torbox.app/file');
 await expect(reader.readMany([{from:0,to:2},{from:10,to:12}])).rejects.toMatchObject({status:429,retryAfterMs:144000});
 state.status=206;const next=new VideoReader('https://cdn.torbox.app/file');
 try{await expect(next.read(0,2)).rejects.toMatchObject({status:429});expect(state.requested).toBe(1);}finally{next.close();}
});

it('names a stream from another debrid "not_torbox", not an unsafe address',async()=>{
 state.location='https://download.real-debrid.com/d/file';reader=new VideoReader('https://addon.example/file',['https://addon.example']);
 await expect(reader.readMany([{from:0,to:2},{from:10,to:12}])).rejects.toMatchObject({code:'not_torbox'});expect(state.requested).toBe(1);
 reader.close();state.location=undefined;
 reader=new VideoReader('https://other-debrid.example/file');await expect(reader.read(0,2)).rejects.toMatchObject({code:'not_torbox'});
});

it('refuses private redirects and oversized multipart bodies before downloading them',async()=>{
 state.location='http://private.example/file';reader=new VideoReader('https://addon.example/file',['https://addon.example']);
 await expect(reader.readMany([{from:0,to:2},{from:10,to:12}])).rejects.toMatchObject({code:'unsafe_address'});expect(state.requested).toBe(1);
 reader.close();state.location=undefined;state.read=false;
 state.responseHeaders={'content-type':'multipart/byteranges; boundary=b','content-length':'99999999'};
 reader=new VideoReader('https://cdn.torbox.app/file');
 await expect(reader.readMany([{from:0,to:2},{from:10,to:12}])).rejects.toMatchObject({code:'range_refused'});expect(state.read).toBe(false);expect(reader.bytesRead).toBe(0);
});
it('keeps a short stated 4xx reason for the log',async()=>{
 state.status=400;state.body=Buffer.from('{"error":"LINK_EXPIRED"}');state.responseHeaders={'content-length':String(state.body.length)};reader=new VideoReader('https://cdn.torbox.app/file');
 await expect(reader.read(0,2)).rejects.toMatchObject({status:400,code:'range_refused',detail:'LINK_EXPIRED'});
});
