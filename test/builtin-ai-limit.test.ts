import {afterEach,expect,it,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AISubtitleHTTP} from '../src/ai-http.js';
import {loadConfig,type Config} from '../src/config.js';
import {ProviderHub} from '../src/providers.js';
import {DailyLimitError} from '../src/daily-budget.js';
import {hoursUntil,providerProblemSubtitle} from '../src/ai/provider-problem.js';

const dirs:string[]=[];
afterEach(()=>{vi.unstubAllEnvs();for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});
const viewer=(ip:string)=>createHash('sha256').update('ip:'+ip).digest('hex');
const ai=(builtin:boolean):Config=>({...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),ai:{provider:'openrouter',apiKey:'k',model:'m',sourceLanguage:'auto',targetLanguage:'ar',sharePublic:true,...(builtin?{builtin:true}:{})}});
function handler(){const dir=mkdtempSync(join(tmpdir(),'builtin-ai-'));dirs.push(dir);return new AISubtitleHTTP(ai(true),new ProviderHub(),{resolve:()=>null,stateDir:dir,dailyLimit:0});}
const spend=(h:AISubtitleHTTP,config:Config,owner:string,ip?:string)=>(h as any).spend(config,owner,ip?viewer(ip):undefined);
/** Has this install and address some of the day's allowance left? */
const open=(h:AISubtitleHTTP,owner:string,ip:string)=>['install:'+owner,'viewer:'+viewer(ip)].every(k=>(h as any).builtinBudget.status(k).remaining>0);
const A='a'.repeat(32),B='b'.repeat(32);

it('allows three built-in translations a day per install',()=>{
 const h=handler();
 for(let i=0;i<3;i++){expect(open(h,A,'1.1.1.'+i)).toBe(true);spend(h,ai(true),A,'1.1.1.'+i);}
 expect(open(h,A,'9.9.9.9')).toBe(false);
 expect(()=>spend(h,ai(true),A,'9.9.9.9')).toThrow(DailyLimitError);
 expect(open(h,B,'9.9.9.9')).toBe(true);
});
it('shares the allowance across installs on the same address',()=>{
 const h=handler();
 spend(h,ai(true),A,'2.2.2.2');spend(h,ai(true),B,'2.2.2.2');spend(h,ai(true),'c'.repeat(32),'2.2.2.2');
 expect(open(h,'d'.repeat(32),'2.2.2.2')).toBe(false);
 expect(()=>spend(h,ai(true),'d'.repeat(32),'2.2.2.2')).toThrow(DailyLimitError);
 expect(open(h,'d'.repeat(32),'3.3.3.3')).toBe(true);
});
it('never limits the install\'s own OpenRouter key this way',()=>{
 const h=handler();
 for(let i=0;i<10;i++)spend(h,ai(false),A,'4.4.4.4');
 expect(open(h,A,'4.4.4.4')).toBe(true);
});
it('follows the admin daily AI limit when it is set',()=>{
 vi.stubEnv('AI_DAILY_LIMIT','5');const h=handler();
 for(let i=0;i<5;i++)spend(h,ai(true),A,'7.7.7.'+i);
 expect(open(h,A,'8.8.8.8')).toBe(false);
});
it('reads BUILTIN_AI_DAILY_LIMIT while the admin limit is unlimited',()=>{
 vi.stubEnv('BUILTIN_AI_DAILY_LIMIT','1');const h=handler();
 spend(h,ai(true),A,'5.5.5.5');expect(open(h,A,'6.6.6.6')).toBe(false);
});
it('has no shared cap unless BUILTIN_AI_TOTAL_DAILY_LIMIT is set',()=>{
 const h=handler();for(let i=0;i<150;i++)spend(h,ai(true),String(i).padStart(32,'x'),'10.0.'+(i>>8)+'.'+(i&255));
 vi.stubEnv('BUILTIN_AI_TOTAL_DAILY_LIMIT','2');const capped=handler();
 spend(capped,ai(true),A,'1.2.3.4');spend(capped,ai(true),B,'1.2.3.5');
 expect(()=>spend(capped,ai(true),'c'.repeat(32),'1.2.3.6')).toThrow(DailyLimitError);
});
it('tells the viewer how many hours are left and that an own key goes on',()=>{
 const at=Date.parse('2026-12-31T00:00:00Z'),h=3600_000;
 expect([0.5,1,2,7,10.2,24].map(n=>hoursUntil(at+n*h,'ar',at))).toEqual(['أقل من ساعة','ساعة','ساعتين','7 ساعات','11 ساعة','24 ساعة']);
 expect([0.5,1,6.1].map(n=>hoursUntil(at+n*h,'en',at))).toEqual(['less than an hour','1 hour','7 hours']);
 const ar=providerProblemSubtitle('ar','builtin-day','openrouter',Date.now()+6.5*h);
 expect(ar).toContain('عُد بعد 7 ساعات');expect(ar).toContain('مفتاح ذكاء اصطناعي');
 expect(providerProblemSubtitle('en','builtin-day','openrouter',Date.now()+6.5*h)).toContain('Come back in 7 hours, or add your own AI key');
});
it('answers a pick over the allowance with that line, not an error',async()=>{
 const h=handler(),config=ai(true);(h as any).options.resolve=()=>config;
 for(let i=0;i<3;i++)spend(h,config,A,'6.6.6.6');
 const translate=vi.fn(async(r:any)=>{r.beforeGenerate();throw Error('must not start');});
 (h as any).service=()=>({translate,lookup:async()=>null,publicForMedia:async()=>[],ownForMedia:async()=>[]});
 const id=(h as any).ticket(A,config,{mediaId:'tt1',mediaType:'movie'},async()=>'1\n00:00:01,000 --> 00:00:02,000\nhi\n');
 const job=(h as any).jobs.get(id);expect(job).toBeTruthy();
 await expect((h as any).run(job)).rejects.toThrow();
 expect(job.problem).toBe('builtin-day');expect(job.retryAt).toBeGreaterThan(Date.now());
});
