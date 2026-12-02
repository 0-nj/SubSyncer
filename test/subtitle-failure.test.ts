import {expect,it,vi} from 'vitest';
import {subtitleFailure,subtitleFailureMessage} from '../src/subtitle-failure.js';
import {ProviderError} from '../src/provider-error.js';
import {SelectionRecheck} from '../src/selection-recheck.js';
import {VideoTimingService} from '../src/video-sync/service.js';
import {loadConfig} from '../src/config.js';

it.each([
 [new ProviderError(429,'download_quota'),'download_quota'],
 [new ProviderError(429),'rate_limited'],
 [new ProviderError(401),'authentication'],
 [Object.assign(new Error('https://secret.example/key'),{name:'AbortError'}),'timeout'],
 [Object.assign(new Error('private text'),{code:'invalid_subtitle'}),'invalid_subtitle'],
 [new Error('https://secret.example/key'),'download_failed'],
] as const)('classifies failures without exporting upstream content (%s)',(error,reason)=>{
 expect(subtitleFailure(error).reason).toBe(reason);
 expect(JSON.stringify(subtitleFailure(error))+subtitleFailureMessage(reason)).not.toMatch(/secret.example|private text/);
});

it('preserves quota details from a deferred provider download',async()=>{
 const timing=new VideoTimingService(),prepare=vi.spyOn(timing,'prepare').mockResolvedValue({extras:{},reference:null,status:'unavailable'});
 const config=loadConfig({PUBLIC_MODE:'true',AUTO_SHIFT:'true'});
 const selections=new SelectionRecheck(timing,()=>config,undefined,undefined,async()=>({verification:{ok:false,status:502,providerStatus:429,failureCode:'download_quota'},timeline:[],blocked:false}));
 const path=selections.ticket({owner:'q'.repeat(32),mediaId:'tt1',type:'movie',extras:{},original:'',sourceUrl:'https://cdn.example/private-token',fallback:{offset:0,rate:1,flags:''},filename:'Movie.srt',language:'ar'})!;
 try{await expect(selections.download(path.split('/')[2]!.replace('.srt',''))).rejects.toMatchObject({status:429,code:'download_quota'});}finally{prepare.mockRestore();}
});
