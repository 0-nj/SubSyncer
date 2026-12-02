import {afterEach,expect,it,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AISubtitleHTTP} from '../src/ai-http.js';
import {loadConfig,type Config} from '../src/config.js';
import {ProviderHub} from '../src/providers.js';
import {DailyLimitError} from '../src/daily-budget.js';

const dirs:string[]=[];
afterEach(()=>{vi.unstubAllEnvs();for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});
const viewer=(ip:string)=>createHash('sha256').update('ip:'+ip).digest('hex');
const ai=(builtin:boolean):Config=>({...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),ai:{provider:'openrouter',apiKey:'k',model:'m',sourceLanguage:'auto',targetLanguage:'ar',sharePublic:true,...(builtin?{builtin:true}:{})}});
function handler(){const dir=mkdtempSync(join(tmpdir(),'builtin-ai-'));dirs.push(dir);return new AISubtitleHTTP(ai(true),new ProviderHub(),{resolve:()=>null,stateDir:dir,dailyLimit:0});}
const spend=(h:AISubtitleHTTP,config:Config,owner:string,ip?:string)=>(h as any).spend(config,owner,ip?viewer(ip):undefined);
const A='a'.repeat(32),B='b'.repeat(32);

it('allows three built-in translations a day per install',()=>{
 const h=handler();
 for(let i=0;i<3;i++){expect(h.builtinRemaining(A,'1.1.1.'+i)).toBe(true);spend(h,ai(true),A,'1.1.1.'+i);}
 expect(h.builtinRemaining(A,'9.9.9.9')).toBe(false);
 expect(()=>spend(h,ai(true),A,'9.9.9.9')).toThrow(DailyLimitError);
 expect(h.builtinRemaining(B,'9.9.9.9')).toBe(true);
});
it('shares the allowance across installs on the same address',()=>{
 const h=handler();
 spend(h,ai(true),A,'2.2.2.2');spend(h,ai(true),B,'2.2.2.2');spend(h,ai(true),'c'.repeat(32),'2.2.2.2');
 expect(h.builtinRemaining('d'.repeat(32),'2.2.2.2')).toBe(false);
 expect(()=>spend(h,ai(true),'d'.repeat(32),'2.2.2.2')).toThrow(DailyLimitError);
 expect(h.builtinRemaining('d'.repeat(32),'3.3.3.3')).toBe(true);
});
it('never limits the install\'s own OpenRouter key this way',()=>{
 const h=handler();
 for(let i=0;i<10;i++)spend(h,ai(false),A,'4.4.4.4');
 expect(h.builtinRemaining(A,'4.4.4.4')).toBe(true);
});
it('follows the admin daily AI limit when it is set',()=>{
 vi.stubEnv('AI_DAILY_LIMIT','5');const h=handler();
 for(let i=0;i<5;i++)spend(h,ai(true),A,'7.7.7.'+i);
 expect(h.builtinRemaining(A,'8.8.8.8')).toBe(false);
});
it('reads BUILTIN_AI_DAILY_LIMIT while the admin limit is unlimited',()=>{
 vi.stubEnv('BUILTIN_AI_DAILY_LIMIT','1');const h=handler();
 spend(h,ai(true),A,'5.5.5.5');expect(h.builtinRemaining(A,'6.6.6.6')).toBe(false);
});
