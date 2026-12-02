import {it,expect,vi} from 'vitest';
import {readIndexedTextSubtitles,GROUPED_READ_PACE_MS,GROUPED_READ_IN_FLIGHT} from '../src/video-sync/mkvcues.js';
import {embeddedText} from '../src/video-sync/text.js';
import {parseAISubtitles} from '../src/ai/subtitles.js';
import {TimingError} from '../src/video-sync/diagnostics.js';
function id(value:number){const bytes=[];while(value){bytes.unshift(value&255);value=Math.floor(value/256);}return Buffer.from(bytes);}
function element(tag:number,...parts:Buffer[]){const body=Buffer.concat(parts),size=Buffer.alloc(8);size[0]=1;size.writeUIntBE(body.length,2,6);return Buffer.concat([id(tag),size,body]);}
function number(tag:number,value:number){const body=Buffer.alloc(8);body.writeBigUInt64BE(BigInt(value));return element(tag,body);}
function text(tag:number,value:string){return element(tag,Buffer.from(value));}
function fixture(codec='S_TEXT/UTF8'){
 const info=element(0x1549a966,number(0x2ad7b1,1000000)),tracks=element(0x1654ae6b,element(0xae,number(0xd7,1),number(0x83,17),text(0x86,codec),text(0x22b59c,'eng')));
 const timestamp=number(0xe7,10000),block=element(0xa0,element(0xa1,Buffer.from([0x81,0,0,0]),Buffer.from('Hello from the video')),number(0x9b,1500)),cluster=element(0x1f43b675,timestamp,block);
 const seeks=(positions:number[])=>element(0x114d9b74,...[0x1549a966,0x1654ae6b,0x1c53bb6b].map((tag,i)=>element(0x4dbb,element(0x53ab,id(tag)),number(0x53ac,positions[i]!))));
 const seekLength=seeks([0,0,0]).length,clusterPosition=seekLength+info.length+tracks.length,cuesPosition=clusterPosition+cluster.length;
 const cues=element(0x1c53bb6b,element(0xbb,number(0xb3,10000),element(0xb7,number(0xf7,1),number(0xf1,clusterPosition),number(0xf0,timestamp.length),number(0xb2,1500))));
 return Buffer.concat([element(0x1a45dfa3),element(0x18538067,seeks([seekLength,seekLength+info.length,cuesPosition]),info,tracks,cluster,cues,element(0xec,Buffer.alloc(400000)))]);
}
it('extracts actual indexed text without reading the compressed media and preserves millisecond timings',async()=>{const buf=fixture();let bytes=0;const read=vi.fn(async(from:number,to:number)=>{const chunk=buf.subarray(from,Math.min(to+1,buf.length));bytes+=chunk.length;return{bytes:chunk,size:buf.length,url:'https://video.example/file.mkv'};});const tracks=await readIndexedTextSubtitles('https://video.example/file.mkv',{read});expect(tracks[0]?.cues).toEqual([{start:10000,end:11500,text:'Hello from the video'}]);expect(bytes).toBeLessThan(buf.length);const result=await embeddedText({read},'https://video.example/file.mkv',buf.length,{minCues:1,minSpanMs:0});expect(result.language).toBe('en');expect(parseAISubtitles(result.subtitle)[0]).toMatchObject({start:10000,end:11500,text:'Hello from the video'});});
it('never treats a PGS image packet as translatable text',async()=>{const buf=fixture('S_HDMV/PGS'),read=async(from:number,to:number)=>({bytes:buf.subarray(from,Math.min(to+1,buf.length)),size:buf.length,url:'https://video.example/file.mkv'});expect(await readIndexedTextSubtitles('https://video.example/file.mkv',{read})).toEqual([]);});

function languageFixture(specs:Array<{language:string;count?:number;forced?:boolean;name?:string;codec?:string}>){
 const info=element(0x1549a966,number(0x2ad7b1,1000000));
 const tracks=element(0x1654ae6b,...specs.map((s,i)=>element(0xae,number(0xd7,i+1),number(0x83,17),text(0x86,s.codec||'S_TEXT/UTF8'),text(0x22b59c,s.language),text(0x536e,s.name||''),number(0x55aa,s.forced?1:0))));
 const seeks=(positions:number[])=>element(0x114d9b74,...[0x1549a966,0x1654ae6b,0x1c53bb6b].map((tag,i)=>element(0x4dbb,element(0x53ab,id(tag)),number(0x53ac,positions[i]!))));
 const seekLength=seeks([0,0,0]).length,clusters:Buffer[]=[],points:Buffer[]=[];
 let position=seekLength+info.length+tracks.length;
 for(const [i,s]of specs.entries())for(let j=0;j<(s.count??60);j++){
  const time=10000+j*5000,timestamp=number(0xe7,time);
  const block=element(0xa0,element(0xa1,Buffer.from([0x81+i,0,0,0]),Buffer.from('Dialogue '+s.language+' '+j)),number(0x9b,1500));
  const cluster=element(0x1f43b675,timestamp,block);
  points.push(element(0xbb,number(0xb3,time),element(0xb7,number(0xf7,i+1),number(0xf1,position),number(0xf0,timestamp.length),number(0xb2,1500))));
  clusters.push(cluster);position+=cluster.length;
 }
 return Buffer.concat([element(0x1a45dfa3),element(0x18538067,seeks([seekLength,seekLength+info.length,position]),info,tracks,...clusters,element(0x1c53bb6b,...points),element(0xec,Buffer.alloc(400000)))]);
}

it.each([
 {tracks:[{language:'ron'},{language:'en-US'}],original:'en',expected:'en'},
 {tracks:[{language:'fra'},{language:'en_GB'}],original:'en',expected:'en'},
 {tracks:[{language:'spa'},{language:'rus'},{language:'eng'}],original:'ru',expected:'en'},
 {tracks:[{language:'spa'},{language:'rus'}],original:'ru',expected:'ru'},
 {tracks:[{language:'spa'},{language:'fra'}],original:'ru',expected:'es'},
 {tracks:[{language:'eng',forced:true},{language:'rus',count:5},{language:'spa'}],original:'ru',expected:'es'},
 {tracks:[{language:'eng',name:'Signs and songs'},{language:'spa'}],original:'ru',expected:'es'},
 {tracks:[{language:'eng',codec:'S_HDMV/PGS'},{language:'spa'}],original:'ru',expected:'es'},
 {tracks:[{language:'und'},{language:'rus'}],original:'ru',expected:'ru'},
])('selects usable embedded $expected text in English/original/broad order',async({tracks,original,expected})=>{
 const buf=languageFixture(tracks),read=async(from:number,to:number)=>({bytes:buf.subarray(from,Math.min(to+1,buf.length)),size:buf.length,url:'https://video.example/file.mkv'});
 const result=await embeddedText({read},'https://video.example/file.mkv',buf.length,{originalLanguage:original});
 expect(result.language).toBe(expected);expect(parseAISubtitles(result.subtitle)).toHaveLength(60);
});

it('prefers full regional English over an earlier SDH track and reports the actual choice',async()=>{
 const buf=languageFixture([{language:'ron'},{language:'en-US',name:'SDH'},{language:'en-US',name:'Full dialogue'}]);
 let active=0,maxActive=0;
 const read=async(from:number,to:number)=>{active++;maxActive=Math.max(maxActive,active);await new Promise(resolve=>setImmediate(resolve));active--;return {bytes:buf.subarray(from,Math.min(to+1,buf.length)),size:buf.length,url:'https://video.example/file.mkv'};};
 const onDiagnostic=vi.fn(),result=await embeddedText({read},'https://video.example/file.mkv',buf.length,{originalLanguage:'en',onDiagnostic});
 expect(result.language).toBe('en');expect(result.name).toBe('Full dialogue');expect(maxActive).toBeLessThanOrEqual(4);
 expect(onDiagnostic).toHaveBeenCalledWith(expect.objectContaining({stage:'track',code:'selected',language:'en',codec:'S_TEXT/UTF8',cues:60}));
});

it('propagates a video rate limit instead of trying more tracks or scanning the video with ffmpeg',async()=>{
 const read=vi.fn(async()=>{throw new TimingError('Video host rate limited','rate_limited',true,429,144000);}),onDiagnostic=vi.fn();
 await expect(embeddedText({read},'https://video.example/file.mkv',1000000,{onDiagnostic})).rejects.toMatchObject({code:'rate_limited',status:429});
 expect(read).toHaveBeenCalledTimes(1);expect(onDiagnostic).toHaveBeenCalledWith(expect.objectContaining({code:'rate_limited'}));
});

it('extracts a complete indexed track using batched cluster headers and packet reads',async()=>{
 const buf=languageFixture([{language:'en-US'}]),url='https://video.example/file.mkv';
 const read=async(from:number,to:number)=>({bytes:buf.subarray(from,Math.min(to+1,buf.length)),size:buf.length,url});
 const readMany=vi.fn(async(ranges:Array<{from:number;to:number}>)=>Promise.all(ranges.map(r=>read(r.from,r.to))));
 const tracks=await readIndexedTextSubtitles(url,{read,readMany} as any,{firstUsable:true,minCues:30,minSpanMs:120000});
 expect(tracks).toHaveLength(1);expect(tracks[0]!.cues).toHaveLength(60);expect(readMany).toHaveBeenCalledTimes(2);
 expect(tracks[0]!.cues[59]).toEqual({start:305000,end:306500,text:'Dialogue en-US 59'});
});

it('extracts a complete track using grouped ordinary ranges when multipart is unsupported',async()=>{
 const buf=languageFixture([{language:'eng'}]);
 const read=vi.fn(async(from:number,to:number)=>({bytes:buf.subarray(from,Math.min(to+1,buf.length)),size:buf.length,url:'https://video.example/file.mkv'}));
 const diagnostics:any[]=[];
 const reader={read,supportsMultipart:false};
 const tracks=await readIndexedTextSubtitles('https://video.example/file.mkv',reader,{firstUsable:true,minCues:30,minSpanMs:120000,onDiagnostic:e=>diagnostics.push(e)});
 expect(tracks[0]?.cues).toHaveLength(60);
 expect(diagnostics).toContainEqual(expect.objectContaining({code:'grouped_read_plan',plannedRequests:1}));
 expect(read.mock.calls.length).toBeLessThan(10);
});

// Real videos put megabytes of picture between subtitle packets, so a packet is far from its cluster header.
function spreadFixture(headerSizes:number[]){
 const vint=(value:number,n:number)=>{const b=Buffer.alloc(n);b.writeUIntBE(value,n-Math.min(n,6),Math.min(n,6));b[0]!|=0x80>>(n-1);return b;};
 const info=element(0x1549a966,number(0x2ad7b1,1000000));
 const tracks=element(0x1654ae6b,element(0xae,number(0xd7,1),number(0x83,17),text(0x86,'S_TEXT/UTF8'),text(0x22b59c,'eng')));
 const seeks=(positions:number[])=>element(0x114d9b74,...[0x1549a966,0x1654ae6b,0x1c53bb6b].map((tag,i)=>element(0x4dbb,element(0x53ab,id(tag)),number(0x53ac,positions[i]!))));
 const seekLength=seeks([0,0,0]).length,clusters:Buffer[]=[],points:Buffer[]=[],padding=element(0xec,Buffer.alloc(200000));
 let position=seekLength+info.length+tracks.length;
 for(let j=0;j<60;j++){
  const time=10000+j*5000,timestamp=number(0xe7,time);
  const block=element(0xa0,element(0xa1,Buffer.from([0x81,0,0,0]),Buffer.from('Line '+j)),number(0x9b,1500));
  const body=Buffer.concat([timestamp,padding,block]),size=headerSizes[j%headerSizes.length]!;
  const cluster=Buffer.concat([id(0x1f43b675),vint(body.length,size),body]);
  points.push(element(0xbb,number(0xb3,time),element(0xb7,number(0xf7,1),number(0xf1,position),number(0xf0,timestamp.length+padding.length),number(0xb2,1500))));
  clusters.push(cluster);position+=cluster.length;
 }
 return Buffer.concat([element(0x1a45dfa3),element(0x18538067,seeks([seekLength,seekLength+info.length,position]),info,tracks,...clusters,element(0x1c53bb6b,...points),element(0xec,Buffer.alloc(400000)))]);
}

it('infers cluster header sizes so paced range-only reads need one request per subtitle packet',async()=>{
 vi.useFakeTimers();
 const settle=async<T>(promise:Promise<T>)=>{let done=false;promise.finally(()=>{done=true;}).catch(()=>{});while(!done)await vi.advanceTimersByTimeAsync(GROUPED_READ_PACE_MS);return promise;};
 try{
  for(const sizes of [[8],[4],[3,8,4]]){
   const buf=spreadFixture(sizes),url='https://video.example/file.mkv',diagnostics:any[]=[];
   const read=vi.fn(async(from:number,to:number)=>({bytes:buf.subarray(from,Math.min(to+1,buf.length)),size:buf.length,url}));
   const tracks=await settle(readIndexedTextSubtitles(url,{read,supportsMultipart:false} as any,{firstUsable:true,minCues:30,minSpanMs:120000,onDiagnostic:e=>diagnostics.push(e)}));
   expect(tracks[0]?.cues).toHaveLength(60);
   expect(tracks[0]!.cues[59]).toEqual({start:305000,end:306500,text:'Line 59'});
   // Previously 120 planned requests (header + packet per line); now one window per line and no extra header reads.
   expect(diagnostics.find(e=>e.code==='grouped_read_plan')?.plannedRequests).toBe(60);
   expect(read.mock.calls.length).toBeLessThan(60+10);
  }
 }finally{vi.useRealTimers();}
});

it('refuses paced reads that cannot finish before the deadline instead of timing out midway',async()=>{
 const buf=spreadFixture([8]),url='https://video.example/file.mkv';
 const read=vi.fn(async(from:number,to:number)=>({bytes:buf.subarray(from,Math.min(to+1,buf.length)),size:buf.length,url}));
 const started=Date.now();
 await expect(readIndexedTextSubtitles(url,{read,supportsMultipart:false} as any,{firstUsable:true,minCues:30,minSpanMs:120000,deadlineAt:Date.now()+2000})).rejects.toMatchObject({code:'sample_budget'});
 expect(Date.now()-started).toBeLessThan(1500);
});

it('overlaps paced reads with a bounded number in flight',async()=>{
 vi.useFakeTimers();
 try{
  const buf=spreadFixture([8]),url='https://overlap.example/file.mkv';let active=0,peak=0;
  const read=vi.fn(async(from:number,to:number)=>{active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,400));active--;return {bytes:buf.subarray(from,Math.min(to+1,buf.length)),size:buf.length,url};});
  const pending=readIndexedTextSubtitles(url,{read,supportsMultipart:false} as any,{firstUsable:true,minCues:30,minSpanMs:120000});
  let done=false;pending.finally(()=>{done=true;}).catch(()=>{});
  while(!done)await vi.advanceTimersByTimeAsync(GROUPED_READ_PACE_MS);
  expect((await pending)[0]?.cues).toHaveLength(60);
  // A 400 ms response time overlaps instead of stretching each request slot.
  expect(peak).toBeGreaterThan(1);expect(peak).toBeLessThanOrEqual(GROUPED_READ_IN_FLIGHT);
 }finally{vi.useRealTimers();}
});

it('reads a slice of a track by cue order and reports the whole track size',async()=>{
 const buf=languageFixture([{language:'en-US'}]),url='https://video.example/file.mkv';
 const read=async(from:number,to:number)=>({bytes:buf.subarray(from,Math.min(to+1,buf.length)),size:buf.length,url});
 const readMany=vi.fn(async(ranges:Array<{from:number;to:number}>)=>Promise.all(ranges.map(r=>read(r.from,r.to))));
 const head=await readIndexedTextSubtitles(url,{read,readMany} as any,{firstUsable:true,minCues:30,minSpanMs:120000,cueRange:[0,20]});
 const rest=await readIndexedTextSubtitles(url,{read,readMany} as any,{firstUsable:true,minCues:30,minSpanMs:120000,cueRange:[20,Infinity]});
 expect(head[0]!.cues).toHaveLength(20);expect(head[0]!.totalCues).toBe(60);expect(rest[0]!.cues).toHaveLength(40);
 expect(head[0]!.cues[19]!.text).toBe('Dialogue en-US 19');expect(rest[0]!.cues[0]!.text).toBe('Dialogue en-US 20');
});


it('hands over the opening lines first, then returns the whole track',async()=>{
 const buf=languageFixture([{language:'en-US'}]),url='https://video.example/file.mkv';
 const read=async(from:number,to:number)=>({bytes:buf.subarray(from,Math.min(to+1,buf.length)),size:buf.length,url});
 const readMany=async(ranges:Array<{from:number;to:number}>)=>Promise.all(ranges.map(r=>read(r.from,r.to)));
 const prefixes:Array<[string,string]>=[];
 const result=await embeddedText({read,readMany} as any,url,buf.length,{prefixCues:25,onPrefix:(srt,language)=>prefixes.push([srt,language])});
 expect(prefixes).toHaveLength(1);expect(prefixes[0]![1]).toBe('en');
 expect(parseAISubtitles(prefixes[0]![0])).toHaveLength(25);
 const all=parseAISubtitles(result.subtitle);expect(all).toHaveLength(60);expect(all[25]!.text).toBe('Dialogue en-US 25');
});

it('refuses to read the opening lines first when the whole track cannot be read in time, before they go out to translate',async()=>{
 const buf=spreadFixture([8]),url='https://prefix-budget.example/file.mkv';
 const read=vi.fn(async(from:number,to:number)=>({bytes:buf.subarray(from,Math.min(to+1,buf.length)),size:buf.length,url}));
 // two packets fit in this budget, the track's sixty do not
 const deadlineAt=Date.now()+GROUPED_READ_PACE_MS*20;
 await expect(readIndexedTextSubtitles(url,{read,supportsMultipart:false} as any,{firstUsable:true,minCues:30,minSpanMs:120000,cueRange:[0,2],deadlineAt})).rejects.toMatchObject({code:'sample_budget'});
 const prefixes:string[]=[];
 await expect(embeddedText({read,supportsMultipart:false} as any,url,buf.length,{deadlineAt:Date.now()+GROUPED_READ_PACE_MS*20,maxDemuxBytes:1,prefixCues:2,onPrefix:srt=>prefixes.push(srt)})).rejects.toMatchObject({code:'sample_budget'});
 expect(prefixes).toEqual([]);
});
