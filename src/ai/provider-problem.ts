/**
 * Why the install's own AI key could not translate, told in the subtitle itself: a player shows one line, while an
 * HTTP error leaves the viewer with an empty track. Times are in Saudi time, where most viewers are.
 */
/** 'builtin-day': this viewer's translations of the day on the server's built-in key are used up (not the provider's refusal). */
export type ProviderProblem='builtin-day'|'quota-day'|'quota'|'busy'|'credit'|'key'|'model';
const RIYADH='Asia/Riyadh',PACIFIC='America/Los_Angeles';

/** 429 with a per-day quota named (Gemini), 429, 5xx "overloaded", 402 no credit, 401/403 rejected key, 404 unknown model.
 *  `kind` is what the provider's error body blamed (an invalid key answers 400, a model without access 403). */
export function problemOf(status:number|undefined,daily=false,kind?:'key'|'model'):ProviderProblem|undefined {
 if(kind)return kind;
 if(status===429)return daily?'quota-day':'quota';
 if(status===402)return 'credit';
 if(status===401||status===403)return 'key';
 if(status===404)return 'model';
 if(status===500||status===502||status===503||status===504||status===529)return 'busy';
 return undefined;
}
/** Google resets per-day quotas at midnight Pacific time: the next one, as a timestamp. */
export function nextPacificMidnight(now=Date.now()):number {
 const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:PACIFIC,year:'numeric',month:'numeric',day:'numeric',hour:'numeric',minute:'numeric',second:'numeric',hourCycle:'h23'}).formatToParts(new Date(now)).map(p=>[p.type,p.value]));
 const wall=Date.UTC(+parts.year!,+parts.month!-1,+parts.day!,+parts.hour!,+parts.minute!,+parts.second!);
 const offset=wall-Math.floor(now/1000)*1000;              // Pacific wall clock minus UTC
 return Date.UTC(+parts.year!,+parts.month!-1,+parts.day!+1)-offset;
}
/** "10:00 AM" / "10:00 ص" in Saudi time. */
export function saudiTime(at:number,locale:string|undefined):string {
 return new Intl.DateTimeFormat(locale==='ar'?'ar-SA-u-nu-latn':'en-US',{timeZone:RIYADH,hour:'numeric',minute:'2-digit'}).format(new Date(at));
}
/** "7 hours" / "7 ساعات" until a time, rounded up; under an hour says so. */
export function hoursUntil(at:number,locale:string|undefined,now=Date.now()):string {
 const left=at-now,h=Math.ceil(left/3600_000);
 if(left<3600_000)return locale==='ar'?'أقل من ساعة':'less than an hour';
 return locale==='ar'?(h===1?'ساعة':h===2?'ساعتين':h<=10?h+' ساعات':h+' ساعة'):h===1?'1 hour':h+' hours';
}
const brand=(provider:string|undefined,ar=false)=>provider==='gemini'?{key:'Gemini',company:'Google'}:provider==='openrouter'?{key:'OpenRouter',company:'OpenRouter'}:provider==='compatible'?(ar?{key:'خدمة الذكاء الاصطناعي',company:'مزوّد الخدمة'}:{key:'AI service',company:'your AI service'}):ar?{key:'الذكاء الاصطناعي',company:'مزوّد الخدمة'}:{key:'AI',company:'AI provider'};

export function providerProblemSubtitle(locale:string|undefined,problem:ProviderProblem,provider:string|undefined,resetAt?:number):string {
 const ar=locale==='ar',b=brand(provider,ar);
 const at=resetAt&&resetAt>Date.now()?saudiTime(resetAt,locale):undefined;
 const text={
  'builtin-day':ar?`انتهت حصتك اليومية من الترجمة بالذكاء الاصطناعي\nعُد بعد ${hoursUntil(resetAt??Date.now()+86400_000,locale)}، أو أضف مفتاح ذكاء اصطناعي في إعدادات SubSyncer`
   :`You have used today's AI translations\nCome back in ${hoursUntil(resetAt??Date.now()+86400_000,locale)}, or add your own AI key in SubSyncer's settings`,
  'quota-day':ar?`مفتاح ${b.key} وصل إلى حدّه اليومي لدى ${b.company}\nحاول بعد ${at?at+' بتوقيت السعودية':'منتصف الليل بتوقيت المحيط الهادئ'}، أو اختر نموذجًا آخر`
   :`Your ${b.key} key reached ${b.company}'s daily limit\nTry again after ${at??'midnight Pacific time'} (Saudi time), or pick another model`,
  quota:ar?`مفتاح ${b.key} أرسل طلبات كثيرة في وقت قصير\nحاول ${at?'بعد '+at+' بتوقيت السعودية':'بعد دقيقة أو دقيقتين'}`
   :`Your ${b.key} key sent too many requests at once\nTry again ${at?'after '+at+' (Saudi time)':'in a minute or two'}`,
  busy:ar?`خوادم الذكاء الاصطناعي لدى ${b.company} مشغولة الآن\nحاول بعد بضع دقائق`
   :`${b.company}'s AI servers are busy right now\nTry again in a few minutes`,
  credit:ar?`لا يوجد رصيد في حساب ${b.key}\nاشحن الرصيد أو استخدم مفتاحًا آخر`
   :`Your ${b.key} account has no credit left\nTop it up or use another AI key`,
  key:ar?`رُفض مفتاح ${b.key}\nراجعه في إعدادات SubSyncer`
   :`Your ${b.key} key was rejected\nCheck it in SubSyncer's settings`,
  model:ar?`النموذج المختار غير متاح لدى ${b.company}\nاختر نموذجًا آخر في إعدادات SubSyncer`
   :`The AI model you picked is not available at ${b.company}\nPick another model in SubSyncer's settings`,
 }[problem];
 return '1\n00:00:00,000 --> 04:00:00,000\n'+text+'\n';
}
