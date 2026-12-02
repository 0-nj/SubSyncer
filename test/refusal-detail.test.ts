import {describe,expect,it} from 'vitest';
import {sourceJson} from '../src/video-sync/sources.js';
import {TimingError,timingFailure,refusalDetail} from '../src/video-sync/diagnostics.js';

const reply=(body:string,status:number)=>(async()=>new Response(body,{status,headers:{'content-type':'application/json'}})) as typeof fetch;
describe('what a refusing service said',()=>{
 it('keeps the service message on an HTTP refusal, without links or keys',async()=>{
  const error=await sourceJson('https://api.example/x',{},reply(JSON.stringify({success:false,error:'BAD_TOKEN',detail:'Invalid API key https://x.example/?k=abc'}),403)).catch(e=>e);
  expect(error).toBeInstanceOf(TimingError);
  expect(timingFailure(error)).toMatchObject({code:'http_error',status:403,detail:'BAD_TOKEN'});
  expect(await refusalDetail(new Response(JSON.stringify({detail:'Key abcdefghijklmnopqrstuvwxyz0123 expired at https://a.b/c'}),{status:403}))).toBe('Key <token> expired at <url>');
 });
 it('says so for a non-text refusal and survives an empty body',async()=>{
  expect(await refusalDetail(new Response('<html>blocked</html>',{status:403}))).toBe('non-text response');
  expect(await refusalDetail(new Response('',{status:403}))).toBeUndefined();
  const error=await sourceJson('https://api.example/x',{},reply('',403)).catch(e=>e);
  expect(timingFailure(error)).toMatchObject({code:'http_error',status:403});expect(timingFailure(error).detail).toBeUndefined();
 });
 it('keeps the message of a success=false rejection',async()=>{
  const error=await sourceJson('https://api.example/x',{},reply(JSON.stringify({success:false,error:'ACTIVE_LIMIT'}),200)).catch(e=>e);
  expect(timingFailure(error)).toMatchObject({code:'connection_rejected',detail:'ACTIVE_LIMIT'});
 });
});
