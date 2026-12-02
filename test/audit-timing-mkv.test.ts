import {expect,it} from 'vitest';
import {readIndexedSubtitles,readIndexedTextSubtitles} from '../src/video-sync/mkvcues.js';
import {pacingKey,pacedBacklogMs,pacedSlot} from '../src/video-sync/pacer.js';

const idBytes=(id:number)=>{const b:number[]=[];for(let v=id;v>0;v=Math.floor(v/256))b.unshift(v&0xff);return Buffer.from(b);};
const el=(id:number,...parts:Buffer[])=>{const payload=Buffer.concat(parts),size=Buffer.alloc(8);size[0]=1;size.writeUIntBE(payload.length,2,6);return Buffer.concat([idBytes(id),size,payload]);};
const uint=(id:number,value:number)=>{const b=Buffer.alloc(8);b.writeBigUInt64BE(BigInt(value));return el(id,b);};
const text=(id:number,value:string)=>el(id,Buffer.from(value));
const memoryReader=(file:Buffer)=>({read:async(from:number,to:number)=>({bytes:file.subarray(from,to+1),size:file.length,url:'x'})});
/** An element header whose declared size runs far past its parent and the file. */
const forged=(id:number,exp:number)=>{const size=Buffer.alloc(8);size[0]=1;let v=BigInt(2**exp);for(let i=7;i>=1;i--){size[i]=Number(v&0xffn);v>>=8n;}return Buffer.concat([idBytes(id),size]);};
const segmentHead=Buffer.from([0x18,0x53,0x80,0x67,0x01,0xff,0xff,0xff,0xff,0xff,0xff,0xff]);

it('rejects forged EBML sizes in constant time instead of looping to the declared end',async()=>{
 for(const exp of [32,40,52]){
  // Seek{SeekID with a 2^exp size}: the integer reader used to loop to the declared end.
  const seek=el(0x4dbb,forged(0x53ab,exp));
  const file=Buffer.concat([el(0x1a45dfa3),segmentHead,el(0x114d9b74,seek),Buffer.alloc(64)]);
  const started=performance.now();
  expect(await readIndexedSubtitles('x',memoryReader(file))).toBeNull();
  expect(await readIndexedTextSubtitles('x',memoryReader(file))).toEqual([]);
  expect(performance.now()-started).toBeLessThan(50);
 }
 // Forged sizes inside the track list, info and index are skipped, not trusted.
 const tracks=el(0x1654ae6b,el(0xae,Buffer.concat([uint(0xd7,2),uint(0x83,17),text(0x86,'S_TEXT/UTF8'),forged(0x536e,40)])));
 const info=el(0x1549a966,Buffer.concat([uint(0x2ad7b1,1_000_000),forged(0x4489,40)]));
 const body=Buffer.concat([info,tracks]);
 const cues=el(0x1c53bb6b,el(0xbb,Buffer.concat([uint(0xb3,1000),forged(0xb7,48)])));
 const seekHead=el(0x114d9b74,el(0x4dbb,el(0x53ab,idBytes(0x1c53bb6b)),uint(0x53ac,0)));
 const seekLength=seekHead.length;
 const fixedSeek=el(0x114d9b74,el(0x4dbb,el(0x53ab,idBytes(0x1c53bb6b)),uint(0x53ac,seekLength+body.length)));
 const file=Buffer.concat([el(0x1a45dfa3),segmentHead,fixedSeek,body,cues]);
 const started=performance.now();
 const result=await readIndexedSubtitles('x',memoryReader(file));
 expect(performance.now()-started).toBeLessThan(50);
 expect(result?.[0]?.cues??[]).toEqual([]);
});

it('reads the video frame rate from the track list DefaultDuration',async()=>{
 const tracks=el(0x1654ae6b,el(0xae,uint(0xd7,1),uint(0x83,1),text(0x86,'V_MPEG4/ISO/AVC'),uint(0x23e383,41_708_333)),el(0xae,uint(0xd7,2),uint(0x83,17),text(0x86,'S_TEXT/UTF8')));
 const info=el(0x1549a966,uint(0x2ad7b1,1_000_000));
 const points:Buffer[]=[];for(let i=0;i<60;i++)points.push(el(0xbb,uint(0xb3,10_000+i*5000),el(0xb7,uint(0xf7,2),uint(0xf1,0),uint(0xb2,1500))));
 const cues=el(0x1c53bb6b,...points);
 const seek=(position:number)=>el(0x114d9b74,el(0x4dbb,el(0x53ab,idBytes(0x1c53bb6b)),uint(0x53ac,position)));
 const head=seek(0).length;
 const file=Buffer.concat([el(0x1a45dfa3),segmentHead,seek(head+info.length+tracks.length),info,tracks,cues]);
 const result=await readIndexedSubtitles('x',memoryReader(file));
 expect(result?.[0]?.cues).toHaveLength(60);
 expect(result?.[0]?.fps).toBeCloseTo(23.976,2);
});

it('paces by registrable domain, including two-level country suffixes',async()=>{
 expect(pacingKey('https://a.cdn.example.co.uk/x')).toBe('example.co.uk');
 expect(pacingKey('https://b.other.co.uk/x')).not.toBe(pacingKey('https://a.example.co.uk/x'));
 expect(pacingKey('https://x.host.com.au/v')).toBe('host.com.au');
 expect(pacingKey('https://store-1.tb-cdn.st/v')).toBe('tb-cdn.st');
 expect(pacingKey('https://10.0.0.1/v')).toBe('10.0.0.1');
 const key='backlog.example';
 expect(pacedBacklogMs(key)).toBe(0);
 await pacedSlot(key,1000);
 expect(pacedBacklogMs(key)).toBeGreaterThan(900);
});
