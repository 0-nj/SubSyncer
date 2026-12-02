import type {IncomingMessage} from 'node:http';
export class RequestBodyLimitError extends Error {constructor(){super('Request too large');}}
/** Count raw bytes and decode once, preserving UTF-8 characters across chunk boundaries. */
export async function readRequestBody(req:IncomingMessage,maxBytes:number):Promise<string>{
 const chunks:Buffer[]=[];let bytes=0;
 for await(const part of req){const chunk=Buffer.isBuffer(part)?part:Buffer.from(part);bytes+=chunk.length;if(bytes>maxBytes)throw new RequestBodyLimitError();chunks.push(chunk);}
 return Buffer.concat(chunks,bytes).toString('utf8');
}
export async function readJsonBody(req:IncomingMessage,maxBytes:number):Promise<any>{return JSON.parse(await readRequestBody(req,maxBytes));}
