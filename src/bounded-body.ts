export class BodyLimitError extends Error {constructor(){super('Remote response too large');this.name='BodyLimitError';}}
/** Enforce byte limits while reading, including chunked responses with no size header. */
export async function readBoundedBody(response:Response,maxBytes:number):Promise<Buffer>{
 if(Number(response.headers.get('content-length')??0)>maxBytes){void response.body?.cancel().catch(()=>{});throw new BodyLimitError();}
 if(!response.body){const bytes=Buffer.from(await response.arrayBuffer());if(bytes.length>maxBytes)throw new BodyLimitError();return bytes;}
 const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
 try{
  while(true){const chunk=await reader.read();if(chunk.done)break;size+=chunk.value.length;
   if(size>maxBytes){void reader.cancel().catch(()=>{});throw new BodyLimitError();}chunks.push(chunk.value);
  }
  return Buffer.concat(chunks,size);
 }finally{reader.releaseLock();}
}
