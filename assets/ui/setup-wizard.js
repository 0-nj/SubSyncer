/* Guided first setup: Mode (Beginner with picture steps, Advanced) → Connect your sources → Sync to your video → AI subtitles → Install.
 * It only shows and hides the existing form's sections, so every field, draft and validation rule
 * behaves exactly as on the full settings page. Returning visitors (an install exists, or the guide
 * was finished or skipped) get the full page; ?guided=1 runs the guide again, ?full=1 skips it. */
(()=>{
 const ui=window.SubSyncerUI,body=document.body,DONE='subsyncer:setup:guided',STEP='subsyncer:setup:step';
 const read=(s,k)=>{try{return s.getItem(k);}catch{return null;}},write=(s,k,v)=>{try{s.setItem(k,v);}catch{}};
 const steps=['mode','sources','customize','sync','ai','install'];
 // Customize is its own step, only in Advanced mode.
 const advanced=()=>document.getElementById('mode-advanced')?.getAttribute('aria-pressed')==='true';
 const usable=()=>true; // every step, Customize included, in both modes
 const nextUsable=(i,d)=>{let j=i+d;while(j>=0&&j<steps.length&&!usable(j))j+=d;return j;};
 const anchors={sources:'sources-heading',sync:'timing-heading',ai:'ai-heading',install:'install-panel'};
 const words={
  en:{modeTitle:'How much do you want to set?',modeIntro:'You can switch at any time; nothing you enter is lost.',simpleTitle:'Beginner',simpleText:'Connect sources, choose your subtitle settings, then sync and AI, with picture steps for every key. Right for most people.',advancedTitle:'Advanced',advancedText:'Everything in Beginner, plus your streaming addon\'s own sorting and formatter, and the full AI model lists.',stepMode:'Mode',stepSources:'Connect your sources',stepCustomize:'Customize',stepSync:'Sync to your video',stepAI:'AI subtitles',stepInstall:'Install',back:'Back',next:'Continue',skipStep:'Skip',finish:'Finish',skip:'Show all settings',rerun:'Guided setup',progress:'Setup steps',legendRequired:'Required',babyHow:'Step by step',babyAIHow:'Get a key from either one',babyIntro:'Each source below has picture steps. Open the site, follow the pictures, then paste the key in its box. A box turns green when the key works.',legendOptional:'Optional',locked:'Connect at least one subtitle source, and fix any key marked in red. A source turns green when it works.',legendOneSource:'Optional: the built-in sources work with no key. Each key you add brings more results.'},
  ar:{modeTitle:'ما مقدار ما تريد ضبطه؟',modeIntro:'يمكنك التبديل في أي وقت، ولن تفقد ما أدخلته.',simpleTitle:'مبتدئ',simpleText:'اربط المصادر واختر إعدادات الترجمة، ثم التزامن والذكاء الاصطناعي، مع خطوات بالصور لكل مفتاح. مناسب لمعظم الناس.',advancedTitle:'متقدم',advancedText:'كل ما في وضع المبتدئ، مع ترتيب إضافة البث وتنسيقها الخاصين بك، وقوائم نماذج الذكاء الاصطناعي الكاملة.',stepMode:'الوضع',stepSources:'اربط مصادرك',stepCustomize:'التخصيص',stepSync:'زامنها مع الفيديو',stepAI:'ترجمة بالذكاء الاصطناعي',stepInstall:'التثبيت',back:'رجوع',next:'متابعة',skipStep:'تخطٍّ',finish:'إنهاء',skip:'عرض كل الإعدادات',rerun:'الإعداد الموجّه',progress:'خطوات الإعداد',legendRequired:'مطلوب',babyHow:'خطوة بخطوة',babyAIHow:'احصل على مفتاح من أيٍّ منهما',babyIntro:'تحت كل مصدر خطوات بالصور. افتح الموقع واتبع الصور، ثم الصق المفتاح في خانته. تتحول الخانة إلى الأخضر عندما يعمل المفتاح.',legendOptional:'اختياري',locked:'اربط مصدر ترجمة واحدًا على الأقل، وأصلح أي مفتاح باللون الأحمر. يتحول المصدر إلى الأخضر عندما يعمل.',legendOneSource:'اختياري: المصادر المدمجة تعمل بلا أي مفتاح. كل مفتاح تضيفه يجلب نتائج أكثر.'},
 };
 const t=key=>words[ui.locale==='ar'?'ar':'en'][key];
 const params=new URLSearchParams(location.search);
 const guided=params.has('guided')||(!params.has('full')&&!ui.token&&read(localStorage,DONE)!=='done');
 const localize=()=>{
  document.querySelectorAll('[data-w]').forEach(el=>{const v=t(el.dataset.w);if(typeof v==='string')el.textContent=v;});
  document.querySelector('.wiz-progress')?.setAttribute('aria-label',t('progress'));
  if(guided)render(false);
 };
 // The landing page links straight to a part of setup; the full page scrolls there.
 if(!guided){
  body.classList.add('wiz-regular');
  const id=anchors[params.get('step')];
  if(id)addEventListener('load',()=>document.getElementById(id)?.scrollIntoView({block:'start'}));
  localize();addEventListener('subsyncer:locale',localize);
  return;
 }
 body.classList.add('wizard');
 // Beginner shows picture steps for every key (the old «من الصفر» guides); Advanced hides them.
 const pictures=()=>body.classList.toggle('wiz-baby',document.getElementById('mode-simple')?.getAttribute('aria-pressed')==='true');
 const guides={
  'subdl-key':[{img:'subdl',en:'Sign in to SubDL, open the Account menu (your initial at the top) and choose API. Press Copy API key, then paste it in the box above.',ar:'سجّل الدخول في SubDL، ثم افتح قائمة Account (الحرف الأول من اسمك في الأعلى) واختر API. اضغط Copy API key، ثم الصقه في الخانة أعلاه.'}],
  'subsource-key':[{img:'subsource',en:'Sign in to SubSource, press your avatar at the top right and choose Settings, then open API & Plans in the side menu. Under Credentials press Create key, copy the key and paste it above.',ar:'سجّل الدخول في SubSource، اضغط على صورتك أعلى الصفحة واختر Settings، ثم افتح API & Plans من القائمة الجانبية. في قسم Credentials اضغط Create key، وانسخ المفتاح والصقه أعلاه.'}],
  'altyazidb-key':[
   {img:'altyazidb-1',en:'Create a free account at AltyazıDB and sign in. Press your name at the top right to open your profile, then press Developer API.',ar:'أنشئ حسابًا مجانيًا في AltyazıDB وسجّل الدخول. اضغط اسمك في أعلى اليمين لفتح ملفك الشخصي، ثم اضغط Developer API.'},
   {img:'altyazidb-2',en:'Your API key (it starts with sk_altyazidb) is shown. Press the copy button next to it and paste it in the box above.',ar:'يظهر مفتاح API الخاص بك (يبدأ بـ sk_altyazidb). اضغط زر النسخ بجانبه والصقه في الخانة أعلاه.'}],
  'jimaku-key':[{img:'jimaku',en:'Create a free account at Jimaku and sign in. Press your name at the top right to open Account Settings. Under Developer Access, under API Key, press Copy and paste the key in the box above.',ar:'أنشئ حسابًا مجانيًا في Jimaku وسجّل الدخول. اضغط اسمك في أعلى اليمين لفتح Account Settings. تحت Developer Access وAPI Key اضغط Copy والصق المفتاح في الخانة أعلاه.'}],
  'subsro-key':[{img:'subsro',en:'Create a free account at Subs.ro and sign in. Press your name at the top right, choose Profile, then open the API tab. Copy the key under Your API key and paste it in the box above.',ar:'أنشئ حسابًا مجانيًا في Subs.ro وسجّل الدخول. اضغط اسمك في أعلى اليمين واختر Profile، ثم افتح تبويب API. انسخ المفتاح تحت Your API key والصقه في الخانة أعلاه.'}],
  'opensubtitles-key':[
   {img:'opensubtitles-1',en:'Create a free account at OpenSubtitles.com and sign in. Open the consumers page and press NEW CONSUMER.',ar:'أنشئ حسابًا مجانيًا في OpenSubtitles.com وسجّل الدخول. افتح صفحة المستهلكين (Consumers) واضغط NEW CONSUMER.'},
   {img:'opensubtitles-2',en:'Type SubSyncer as the name, tick Allow anonymous downloads and Under dev, then press SAVE. Copy the API key it shows into the Key box, and type your OpenSubtitles username and password in the boxes below it.',ar:'اكتب SubSyncer في خانة الاسم، وفعّل الخيارين Allow anonymous downloads وUnder dev، ثم اضغط SAVE. انسخ مفتاح API الذي يظهر إلى خانة المفتاح، واكتب اسم المستخدم وكلمة المرور لحسابك في OpenSubtitles في الخانتين تحتها.'}],
  'wyzie-key':[
   {img:'wyzie',en:'Type your email and press Send Verification Code, then enter the 6-digit code you receive.',ar:'اكتب بريدك الإلكتروني واضغط Send Verification Code، ثم أدخل الرمز المكوّن من 6 أرقام الذي يصلك.'},
   {img:'wyzie-2',en:'Your free API key appears right away (it starts with wyzie-). Press the copy button next to it and paste it in the box above. A copy is also emailed to you from noreply@wyzie.io. Each email gets one free key.',ar:'يظهر مفتاح API المجاني مباشرة (يبدأ بـ wyzie-). اضغط زر النسخ بجانبه والصقه في الخانة أعلاه. تصلك نسخة منه أيضًا على بريدك من noreply@wyzie.io. كل بريد يحصل على مفتاح مجاني واحد.'}],
  'stream-addons':[
   {guide:'/aiostreams',en:'Setting up AIOStreams for the first time? It is easier with this guide: it walks you through a ready template step by step. Then copy your AIOStreams manifest link and paste it in the box above.',ar:'أول مرة تعدّ AIOStreams؟ الأسهل أن تتبع هذا الدليل: يشرح قالبًا جاهزًا خطوة بخطوة. بعدها انسخ رابط إضافة AIOStreams والصقه في الخانة أعلاه.',label:{en:'AIOStreams guide ↗',ar:'دليل AIOStreams ↗'}}],
  'ai-key':[
   {img:'gemini',provider:'gemini',en:'Gemini (free tier): in Google AI Studio open API Keys and press Create API key. Copy the key, turn on Enable AI translation below and paste it.',ar:'Gemini (فئة مجانية): في Google AI Studio افتح API Keys واضغط Create API key. انسخ المفتاح، ثم فعّل الترجمة بالذكاء الاصطناعي في الأسفل والصقه.'},
   {img:'openrouter-credits',provider:'openrouter',en:'OpenRouter: first top up your balance with $5. Sign in, open Credits, press + under Buy Credits, type 5 as the Amount and press Continue to Stripe to pay (about $6 with fees). $5 lasts for months of subtitles, and OpenRouter is more consistent than Gemini\'s free tier.',ar:'OpenRouter: اشحن رصيدك أولًا بـ 5$. سجّل الدخول وافتح Credits، اضغط + تحت Buy Credits، اكتب 5 في خانة Amount، ثم اضغط Continue to Stripe للدفع (نحو 6$ مع الرسوم). الـ 5$ تكفي لأشهر من الترجمة، وOpenRouter أكثر ثباتًا من فئة Gemini المجانية.'},
   {img:'openrouter',provider:'openrouter',en:'Then open API Keys in your account and press New Key. Copy the key (it is shown only once), turn on Enable AI translation below, choose OpenRouter and paste it.',ar:'ثم افتح API Keys في حسابك واضغط New Key. انسخ المفتاح (يظهر مرة واحدة فقط)، ثم فعّل الترجمة بالذكاء الاصطناعي في الأسفل واختر OpenRouter والصقه.'}],
  'torbox-key':[
   {guide:'/apple',referral:{en:' When you subscribe, use my referral code below.',ar:' عند الاشتراك استخدم رمز الإحالة الخاص بي في الأسفل.'},en:'No TorBox subscription yet? This guide shows how to subscribe and where to find your API key. Then copy the key and paste it in the box above.',ar:'ليس لديك اشتراك TorBox بعد؟ يشرح هذا الدليل طريقة الاشتراك وأين تجد مفتاح API. ثم انسخ المفتاح والصقه في الخانة أعلاه.',label:{en:'How to subscribe to TorBox ↗',ar:'طريقة الاشتراك في TorBox ↗'}}],
 };
 const drawGuides=()=>{
  const ar=ui.locale==='ar';
  for(const [id,shots] of Object.entries(guides)){
   const input=document.getElementById(id);if(!input)continue;
   // The guide goes under the source's "Get key" link; AI's goes under the Gemini/OpenRouter tiles and shows
   // only the picked provider's steps (each step names its provider; the CSS hides the other one's).
   const ai=id==='ai-key';let box=input.parentElement;
   if(ai)box=document.querySelector('.ai-providers')?.parentElement;
   else while(box&&box!==document.body&&!box.querySelector(':scope>.getkey'))box=box.parentElement;
   const link=box?.querySelector(ai?':scope>.ai-providers':':scope>.getkey');if(!link)continue;
   let guide=box.querySelector(':scope>.baby-guide');
   if(!guide){guide=document.createElement('div');guide.className='baby-guide';link.after(guide);}
   const title=document.createElement('h4');title.textContent=t('babyHow');
   const list=document.createElement('ol');
   for(let shot of shots){
    const li=document.createElement('li'),p=document.createElement('p'),a=document.createElement('a'),img=document.createElement('img');
    if(shot.provider)li.className='only-'+shot.provider;
    p.textContent=(ar?shot.ar:shot.en)+(shot.referral&&document.getElementById('setup-links')?.dataset.referral?(ar?shot.referral.ar:shot.referral.en):'');
    // A step without a picture points to an outside guide instead.
    // Guide links point at the operator's guide site (GUIDE_BASE_URL); a server without one skips those steps.
    if(shot.guide){const base=document.getElementById('setup-links')?.dataset.guideBase;if(!base)continue;shot={...shot,link:base+shot.guide};}
    if(shot.link){a.className='guide-link';a.href=shot.link;a.target='_blank';a.rel='noreferrer';a.textContent=ar?shot.label.ar:shot.label.en;li.append(p,a);list.append(li);continue;}
    a.className='shot';a.href='/ui/guide/'+shot.img+'.webp?v=2.7.1';a.target='_blank';a.rel='noreferrer';
    img.src=a.href;img.alt='';img.loading='lazy';img.decoding='async';
    a.append(img);li.append(p,a);list.append(li);
   }
   guide.replaceChildren(title,list);
  }
  const sources=document.querySelector('[data-wiz="sources"]');
  if(sources){
   let intro=sources.querySelector('.baby-intro');
   if(!intro){intro=document.createElement('p');intro.className='baby-intro';intro.dataset.w='babyIntro';sources.querySelector('.section-heading')?.after(intro);}
   intro.textContent=t('babyIntro');
  }
 };
 drawGuides();addEventListener('subsyncer:locale',drawGuides);
 const finish=()=>write(localStorage,DONE,'done');
 let lockedTried=false;
 let index=Math.max(0,steps.indexOf(params.get('step')||read(sessionStorage,STEP)||'mode'));
 const sections=[...document.querySelectorAll('[data-wiz]')];
 const progress=document.querySelector('.wiz-progress ol'),meter=document.querySelector('.wiz-meter>span');
 const back=document.getElementById('wiz-back'),next=document.getElementById('wiz-next'),skip=document.getElementById('wiz-skip');
 const reduced=matchMedia('(prefers-reduced-motion: reduce)');
 // Steps become buttons: back to fix something, or ahead once everything before it is done.
 progress.querySelectorAll('li').forEach((li,i)=>{
  const b=document.createElement('button');b.type='button';b.dataset.w=li.dataset.w;b.textContent=li.textContent;
  b.addEventListener('click',()=>go(i));li.removeAttribute('data-w');li.replaceChildren(b);
 });
 const installed=()=>getComputedStyle(document.getElementById('output')).display!=='none';
 // A pill behind the step names slides to the current step, like the Beginner/Advanced switch.
 const pill=document.createElement('span');pill.className='wiz-pill';pill.setAttribute('aria-hidden','true');progress.prepend(pill);
 // Measured against the button on screen, so a row scrolled sideways or turned right-to-left still lines up.
 // It only slides between steps; a language switch or resize puts it in place at once.
 const placePill=(slide=false)=>{
  const b=progress.querySelector('button[aria-current=step]');if(!b)return;
  const from=pill.getBoundingClientRect().left;
  pill.style.transition='none';pill.style.transform='none';
  const base=pill.getBoundingClientRect().left,target=b.getBoundingClientRect().left-base;
  if(slide&&pill.offsetWidth){pill.style.transform=`translateX(${from-base}px)`;void pill.offsetWidth;pill.style.transition='';}
  pill.style.width=b.offsetWidth+'px';pill.style.transform=`translateX(${target}px)`;
  if(!slide){void pill.offsetWidth;pill.style.transition='';}
 };
 // Back and Continue live in the footer row, level with X and the avatar, and scroll with the page.
 const nav=document.querySelector('.wiz-nav'),foot=document.querySelector('body>.foot');if(nav&&foot)foot.append(nav);
 addEventListener('resize',()=>placePill());
 // Labels change width when the language or its font arrives; the pill follows the button it sits behind.
 if('ResizeObserver' in window){const sizes=new ResizeObserver(()=>placePill());progress.querySelectorAll('button').forEach(b=>sizes.observe(b));}
 new MutationObserver(()=>requestAnimationFrame(()=>placePill())).observe(document.documentElement,{attributes:true,attributeFilter:['dir']});
 // Sync and AI are optional: with nothing filled in, Continue reads Skip.
 const filled=id=>{const el=document.getElementById(id);return !!el&&!!(el.value.trim()||el.dataset.saved==='1'||el.dataset.savedUrls);};
 const SOURCE_INPUTS=['subdl-key','subsource-key','opensubtitles-key','wyzie-key','titlovi-username','subsro-key','jimaku-key','altyazidb-key'];
 const optionalEmpty=step=>step==='sources'?!SOURCE_INPUTS.some(filled):step==='sync'?!filled('torbox-key')&&!filled('premiumize-key')&&!filled('realdebrid-key')&&!filled('alldebrid-key')&&!filled('stream-addons'):step==='ai'?!document.getElementById('ai-enabled')?.checked:false;
 const relabel=()=>{const step=steps[index];if(index<steps.length-1)next.textContent=optionalEmpty(step)?t('skipStep'):t('next');};
 for(const id of [...SOURCE_INPUTS,'torbox-key','premiumize-key','realdebrid-key','alldebrid-key','stream-addons','ai-enabled'])document.getElementById(id)?.addEventListener(id==='ai-enabled'?'change':'input',relabel);
 // A later step opens from the top bar once every step before it passes the same check Continue uses.
 const stepReady=j=>{const scope={sources:'sources',sync:'sync',ai:'ai'}[steps[j]];return !scope||!!window.SubSyncerChecks?.ready(scope);};
 const reachable=i=>{for(let j=index;j<i;j++)if(usable(j)&&!stepReady(j))return false;return true;};
 function render(focus,direction=0){
  const step=steps[index];
  for(const el of sections){
   const on=el.dataset.wiz===step;
   el.classList.toggle('wiz-hide',!on);
   // Steps slide in from the side they come from; this is where you are, not decoration.
   if(on&&direction&&!reduced.matches&&el.animate){
    const from=(document.dir==='rtl'?-1:1)*direction*24;
    el.animate([{opacity:0,transform:`translateX(${from}px)`},{opacity:1,transform:'none'}],{duration:260,easing:'cubic-bezier(.23,1,.32,1)'});
   }
  }
  progress.querySelectorAll('li').forEach((li,i)=>{
   li.hidden=!usable(i);
   li.classList.toggle('is-done',i<index);
   const b=li.firstElementChild;b.disabled=i>index&&!reachable(i);
   if(i===index){b.setAttribute('aria-current','step');const r=b.getBoundingClientRect(),o=progress.getBoundingClientRect();if(r.left<o.left||r.right>o.right)progress.scrollBy({left:r.left-o.left-(o.width-r.width)/2,behavior:reduced.matches||!direction?'auto':'smooth'});}else b.removeAttribute('aria-current');
  });
  const shown=steps.filter((_,i)=>usable(i)).length,position=steps.slice(0,index+1).filter((_,i)=>usable(i)).length;
  meter.style.transform=`scaleX(${position/shown})`;
  requestAnimationFrame(()=>placePill(!!direction));
  back.classList.toggle('is-away',index===0);back.setAttribute('aria-hidden',String(index===0));back.tabIndex=index===0?-1:0;
  const last=index===steps.length-1;
  next.textContent=last?t('finish'):optionalEmpty(step)?t('skipStep'):t('next');
  const scope={sources:'sources',sync:'sync',ai:'ai'}[step],locked=!!scope&&!window.SubSyncerChecks?.ready(scope);
  next.disabled=last&&!installed();next.setAttribute('aria-disabled',String(locked));next.classList.toggle('is-locked',locked);
  const hint=document.getElementById('wiz-locked');if(hint)hint.textContent=locked&&lockedTried?t('locked'):'';
  pictures();
  document.querySelectorAll('.wiz-choice').forEach(c=>c.setAttribute('aria-pressed',String(document.getElementById('mode-'+c.dataset.mode)?.getAttribute('aria-pressed')==='true')));
  write(sessionStorage,STEP,step);
  if(focus){
   const target=document.querySelector(`[data-wiz="${step}"]:not([hidden]) :is(h2,h3)`);
   if(target){target.tabIndex=-1;target.focus({preventScroll:true});}
   document.querySelector('.setup-hero')?.scrollIntoView({block:'start',behavior:reduced.matches?'auto':'smooth'});
  }
 }
 function go(i){
  if(i<0||i>=steps.length||i===index)return;
  const direction=i>index?1:-1;index=i;render(true,direction);
 }
 back.addEventListener('click',()=>go(nextUsable(index,-1)));
 next.addEventListener('click',()=>{
  const scope={sources:'sources',sync:'sync',ai:'ai'}[steps[index]];
  if(scope&&!window.SubSyncerChecks?.ready(scope)){
   // Show what is missing instead of moving on.
   lockedTried=true;window.SubSyncerChecks?.touchAll(scope);render(false);
   document.querySelector(`[data-wiz="${steps[index]}"] [data-check=invalid],[data-wiz="${steps[index]}"] [data-check=empty],[data-wiz="${steps[index]}"] [data-check=incomplete]`)?.focus();
   return;
  }
  // Subtitle language and Result descriptions are required: say so here, not later by the install buttons.
  if(steps[index]==='customize'&&window.SubSyncerCustomize?.missing())return;
  lockedTried=false;
  if(index<steps.length-1)return go(nextUsable(index,1));
  finish();try{sessionStorage.removeItem(STEP);}catch{}
  location.href=(ui.token?'/u/'+ui.token:'')+'/configure?full=1';
 });
 skip.addEventListener('click',finish);
 // Saving found something missing on an earlier step: go back to it.
 addEventListener('subsyncer:goto',e=>{const i=steps.indexOf(e.detail);if(i>=0)go(i);});
 document.querySelectorAll('.wiz-choice').forEach(choice=>choice.addEventListener('click',()=>{
  document.getElementById('mode-'+choice.dataset.mode)?.click();
  render(false);setTimeout(()=>go(nextUsable(0,1)),reduced.matches?0:160);
 }));
 // Creating the install link completes the guide; the Finish button then opens the full page.
 const setToken=ui.setToken.bind(ui);
 ui.setToken=value=>{setToken(value);finish();render(false);};
 new MutationObserver(()=>render(false)).observe(document.getElementById('output'),{attributes:true,attributeFilter:['style']});
 addEventListener('subsyncer:locale',localize);
 addEventListener('subsyncer:checks',()=>render(false));
 localize();render(false);
})();
