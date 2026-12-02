import {it,expect} from 'vitest';
import {BodyLimitError,readBoundedBody} from '../src/bounded-body.js';
it('rejects a declared oversized body without reading it',async()=>{
 let reads=0;const response=new Response(new ReadableStream({pull(){reads++;}},{highWaterMark:0}),{headers:{'content-length':'101'}});
 await expect(readBoundedBody(response,100)).rejects.toBeInstanceOf(BodyLimitError);expect(reads).toBe(0);
});
it('cancels chunked bodies as soon as they exceed the limit',async()=>{
 let cancelled=false,reads=0;
 const response=new Response(new ReadableStream({pull(c){reads++;c.enqueue(new Uint8Array(40));},cancel(){cancelled=true;}},{highWaterMark:0}));
 await expect(readBoundedBody(response,100)).rejects.toBeInstanceOf(BodyLimitError);expect(cancelled).toBe(true);expect(reads).toBeLessThanOrEqual(4);
});
it('counts UTF-8 bytes and accepts a body exactly at its bound',async()=>{
 const value='مرحبا';const size=Buffer.byteLength(value);expect((await readBoundedBody(new Response(value),size)).toString()).toBe(value);
 await expect(readBoundedBody(new Response(value),size-1)).rejects.toBeInstanceOf(BodyLimitError);
});
