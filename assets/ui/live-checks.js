/* Checks a connection: red while a key is wrong, green once the provider accepts it.
 * Subtitle sources, TorBox and the streaming add-on check themselves once typing stops, gently, so a provider never blocks the key:
 * only a value that looks complete, 1.2 s after the last keystroke (OpenSubtitles only when you leave its fields: its login
 * blocks repeated failures), never the same value twice, at most AUTO_MAX automatic checks per connection per page.
 * Saved installs are never auto-checked on load. The AI key keeps its Test button; Test is also the retry after a failure.
 * Each check asks /api/validate/source about one connection, one request at a time per visitor.
 * The server remembers each passed check for a while, so Save reuses these answers instead of checking every key again.
 * Keys are also remembered in this browser (never sent anywhere new), so the owner can see and copy them later. */
(()=>{
 const $=id=>document.getElementById(id),ar=()=>window.SubSyncerUI?.locale==='ar';
 const MASK='__subsyncer_saved_secret__',VAULT='subsyncer:keys:';
 // Home servers (admin "Home server") may use their own local AI without a key.
 const homeAI=()=>document.querySelector('.video-source')?.dataset.homeServer==='1';
 const groups={
  subdl:{source:true,inputs:['subdl-key'],pick:c=>({subdlApiKey:c.subdlApiKey})},
  subsource:{source:true,inputs:['subsource-key'],pick:c=>({subsourceApiKey:c.subsourceApiKey})},
  opensubtitles:{source:true,inputs:['opensubtitles-key','os-username','os-password'],pick:c=>({opensubtitlesApiKey:c.opensubtitlesApiKey,opensubtitlesUsername:c.opensubtitlesUsername,opensubtitlesPassword:c.opensubtitlesPassword}),complete:v=>!!(v.opensubtitlesApiKey&&v.opensubtitlesUsername&&v.opensubtitlesPassword)},
  wyzie:{source:true,inputs:['wyzie-key'],pick:c=>({wyzieApiKey:c.wyzieApiKey})},
  titlovi:{source:true,inputs:['titlovi-username','titlovi-password'],pick:c=>({titloviUsername:c.titloviUsername,titloviPassword:c.titloviPassword})},
  subsro:{source:true,inputs:['subsro-key'],pick:c=>({subsroApiKey:c.subsroApiKey})},
  jimaku:{source:true,inputs:['jimaku-key'],pick:c=>({jimakuApiKey:c.jimakuApiKey})},
  altyazidb:{source:true,inputs:['altyazidb-key'],pick:c=>({altyazidbApiKey:c.altyazidbApiKey})},
  torbox:{inputs:['torbox-key'],pick:c=>({torboxApiKey:c.torboxApiKey})},
  premiumize:{inputs:['premiumize-key'],pick:c=>({premiumizeApiKey:c.premiumizeApiKey})},
  realdebrid:{inputs:['realdebrid-key'],pick:c=>({realdebridApiKey:c.realdebridApiKey})},
  alldebrid:{inputs:['alldebrid-key'],pick:c=>({alldebridApiKey:c.alldebridApiKey})},
  'stream-addon':{inputs:['stream-addons'],pick:c=>({streamAddons:c.streamAddons}),many:true},
  ai:{inputs:['ai-key','ai-model','ai-provider','ai-enabled','ai-base-url'],pick:c=>c.aiEnabled?{aiProvider:c.aiProvider,aiApiKey:c.aiApiKey,aiGeminiKeys:c.aiGeminiKeys,aiOpenRouterKey:c.aiOpenRouterKey,aiModel:c.aiModel,...(c.aiProvider==='compatible'?{aiBaseUrl:c.aiBaseUrl,aiCompatibleKey:c.aiCompatibleKey}:{})}:{},complete:v=>!!(v.aiModel&&(v.aiProvider==='compatible'?v.aiBaseUrl&&(v.aiApiKey||homeAI()):v.aiApiKey))},
 };
 // Checked automatically; the rest (AI) only by Test or Save.
 const AUTO=new Set(['subdl','subsource','opensubtitles','wyzie','titlovi','subsro','jimaku','altyazidb','torbox','premiumize','realdebrid','alldebrid','stream-addon']),AUTO_MAX=4,AUTO_WAIT=1200;
 const plausible={
  key:v=>typeof v==='string'&&v.trim().length>=16&&!/\s/.test(v.trim()),
  subdl:v=>plausible.key(v.subdlApiKey),titlovi:v=>String(v.titloviUsername||'').trim().length>=2&&String(v.titloviPassword||'').length>=1,subsro:v=>plausible.key(v.subsroApiKey),jimaku:v=>plausible.key(v.jimakuApiKey),altyazidb:v=>plausible.key(v.altyazidbApiKey),subsource:v=>plausible.key(v.subsourceApiKey),wyzie:v=>plausible.key(v.wyzieApiKey),
  opensubtitles:v=>plausible.key(v.opensubtitlesApiKey)&&String(v.opensubtitlesUsername||'').trim().length>=2&&String(v.opensubtitlesPassword||'').length>=1,
  premiumize:v=>plausible.key(v.premiumizeApiKey),
  realdebrid:v=>plausible.key(v.realdebridApiKey),alldebrid:v=>plausible.key(v.alldebridApiKey),
  torbox:v=>/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(String(v.torboxApiKey||'').trim()),
  'stream-addon':v=>Array.isArray(v.streamAddons)&&v.streamAddons.length>0&&v.streamAddons.every(u=>{try{const x=new URL(u);return /^https?:$/.test(x.protocol)&&/\/manifest\.json$/.test(x.pathname);}catch{return false;}}),
 };
 const autoAsked=new Set(),autoCount={},autoTimers={};
 // Unchanged keys of a saved setup: shown as saved without asking anyone (Save checks them on the server).
 const savedOk=new Set(),refused=new Set();
 // After typing (or leaving a field): one automatic check of this value, if it looks complete and was never asked before.
 function auto(name,now=false){
  clearTimeout(autoTimers[name]);if(!AUTO.has(name))return;
  const run=()=>{
   const v=values(name),key=name+JSON.stringify(v);
   if(state[name]?.status!=='untested'||!plausible[name]?.(v)||autoAsked.has(key)||(autoCount[name]||0)>=AUTO_MAX)return;
   if(Object.values(v).some(x=>x===MASK))return;
   autoAsked.add(key);autoCount[name]=(autoCount[name]||0)+1;test(name);
  };
  if(now)run();else autoTimers[name]=setTimeout(run,AUTO_WAIT);
 }
 const scopes={sources:['subdl','subsource','opensubtitles','wyzie','titlovi','subsro','jimaku','altyazidb'],sync:['torbox','premiumize','realdebrid','alldebrid','stream-addon'],ai:['ai']};
 const words={
  en:{valid:'Connected',checking:'Checking…',unreachable:'Couldn’t verify right now. Press Test to try again.',wrong:'Wrong API key. Check it and try again.',os:'Wrong key, username or password.',torbox:'Wrong TorBox key.',addon:'Not a working streaming add-on manifest.',ai:'Key or model not accepted.',needOs:'Add your key, username and password.',needAi:'Add a key and choose a model.',required:'Required.',oneSource:'Connect at least one subtitle source.',saved:'Saved key. Paste a new one to replace it.',paste:'Paste your API key',busy:'Could not check right now. Retrying…',test:'Test',untested:'Press Test to check it.',incompleteKey:'This doesn’t look like a full key yet. Press Test to check it anyway.',savedOk:'Saved'},
  ar:{valid:'متصل',checking:'جارٍ التحقق…',unreachable:'تعذّر التحقق الآن. اضغط «اختبر» للمحاولة مرة أخرى.',wrong:'مفتاح API غير صحيح. راجعه ثم حاول مرة أخرى.',os:'المفتاح أو اسم المستخدم أو كلمة المرور غير صحيحة.',torbox:'مفتاح TorBox غير صحيح.',addon:'رابط إضافة البث لا يعمل.',ai:'المفتاح أو النموذج غير مقبول.',needOs:'أضف المفتاح واسم المستخدم وكلمة المرور.',needAi:'أضف مفتاحًا واختر نموذجًا.',required:'مطلوب.',oneSource:'اربط مصدر ترجمة واحدًا على الأقل.',saved:'مفتاح محفوظ. الصق مفتاحًا جديدًا لاستبداله.',paste:'الصق مفتاح API',busy:'تعذّر التحقق الآن. جارٍ إعادة المحاولة…',test:'اختبر',untested:'اضغط «اختبر» للتحقق منه.',incompleteKey:'لا يبدو هذا مفتاحًا كاملًا بعد. اضغط «اختبر» للتحقق منه على أي حال.',savedOk:'محفوظ'},
 };
 const w=key=>words[ar()?'ar':'en'][key];
 const state={},cache=new Map(),seen={};let queue=[],running=false,touched=new Set();
 const values=name=>{let c={};try{c=collect();}catch{}return groups[name].pick(c);};
 const filled=v=>Object.values(v).some(x=>Array.isArray(x)?x.length:!!x);
 // One status line under each connection's last field.
 function line(name){
  let p=document.querySelector(`[data-check-for="${name}"]`);if(p)return p;
  const input=$(groups[name].inputs[0]);if(!input)return null;
  const anchor=name==='opensubtitles'?$('account'):input.closest('.secret-field,.ai-key-row')||input;
  p=document.createElement('p');p.className='check-line';p.dataset.checkFor=name;
  const b=document.createElement('button');b.type='button';b.className='secondary check-test';b.addEventListener('click',()=>{touched.add(name);test(name);});
  const t=document.createElement('span');t.className='check-text';t.setAttribute('aria-live','polite');
  p.append(b,t);anchor.after(p);return p;
 }
 function paint(name){
  const s=state[name]||{status:'empty'},p=line(name);if(!p)return;
  const fail={opensubtitles:'os',torbox:'torbox','stream-addon':'addon',ai:'ai'}[name]||'wrong';
  const text={valid:'✓ '+w(s.saved?'savedOk':'valid'),checking:w('checking'),invalid:'✕ '+w(fail),unreachable:'✕ '+w('unreachable'),incomplete:name==='ai'?'':w('needOs'),busy:w('busy'),untested:!AUTO.has(name)?w('untested'):!plausible[name]?.(values(name))?(name==='opensubtitles'?w('needOs'):w('incompleteKey')):(autoCount[name]||0)>=AUTO_MAX||autoAsked.has(name+JSON.stringify(values(name)))?w('untested'):'',
   empty:''}[s.status]||'';
  const b=p.querySelector('.check-test'),canTest=AUTO.has(name)?['invalid','unreachable'].includes(s.status)||(s.status==='untested'&&!!text):['untested','invalid','unreachable','valid','checking','busy'].includes(s.status);
  b.textContent=w('test');b.hidden=!canTest;b.disabled=['checking','busy'].includes(s.status);
  p.querySelector('.check-text').textContent=text;p.dataset.state=s.status;p.hidden=!canTest&&!text;
  for(const id of groups[name].inputs){const el=$(id);if(el&&!['checkbox','select-one'].includes(el.type))el.dataset.check=s.status;}
  const card=document.querySelector(`[data-source="${name}"]`);if(card)card.dataset.validation=s.status==='valid'?'valid':s.status==='invalid'?'invalid':'';
 }
 function settle(){
  const keyLabel=document.querySelector('[data-ai-key-label]'),provider=$('ai-provider')?.value==='openrouter'?'OpenRouter':$('ai-provider')?.value==='compatible'?'':'Gemini';
  if(keyLabel)keyLabel.textContent=provider?(ar()?`مفتاح API لـ ${provider}`:`${provider} API key`):(homeAI()?(ar()?'مفتاح API للخدمة (اختياري)':'Service API key (optional)'):(ar()?'مفتاح API للخدمة':'Service API key'));
  for(const id of ['subdl-key','subsource-key','opensubtitles-key','torbox-key','premiumize-key','realdebrid-key','alldebrid-key']){const el=$(id);if(el)el.placeholder=el.dataset.saved==='1'?w('saved'):w('paste');}
  for(const name of Object.keys(groups))paint(name);
  try{createDisabled();renderActions();}catch{}
  dispatchEvent(new CustomEvent('subsyncer:checks'));
 }
 // Typing only records what the fields hold now: empty, incomplete, a remembered answer, or untested.
 function mark(name){
  const v=values(name),g=groups[name];seen[name]=JSON.stringify(v);
  if(!filled(v)){state[name]={status:'empty'};settle();return false;}
  if(g.complete&&!g.complete(v)){state[name]={status:'incomplete'};settle();return false;}
  const key=name+JSON.stringify(v);
  if(cache.has(key)){state[name]={status:'valid'};settle();return false;}
  if(savedOk.has(key)){state[name]={status:'valid',saved:true};settle();return false;}
  // A value the provider already refused stays red (Test asks again).
  if(refused.has(key)){state[name]={status:'invalid'};settle();return false;}
  state[name]={status:'untested'};settle();return true;
 }
 // The Test button (and Save) ask the server about one connection.
 function test(name){
  refused.delete(name+JSON.stringify(values(name)));
  if(!mark(name)&&!['invalid','valid'].includes(state[name]?.status))return;
  if(['valid','invalid'].includes(state[name]?.status))cache.delete(name+seen[name]);
  state[name]={status:'checking'};settle();
  queue=queue.filter(q=>q!==name);queue.push(name);pump();
 }
 async function check(name){
  const v=values(name),key=name+JSON.stringify(v);if(!filled(v))return;
  const token=typeof installToken==='string'?installToken:'';
  const ask=async body=>{
   try{
    const r=await fetch('/api/validate/source',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,installToken:token||undefined}),signal:AbortSignal.timeout(20000)});
    if(!r.ok)return {valid:false,transient:true};
    const result=await r.json();
    // A proxy or application error is not a provider's credential verdict.
    if(!result||result.kind!==name||typeof result.valid!=='boolean')return {valid:false,transient:true};
    return result;
   }catch{return {valid:false,transient:true};}
  };
  let ok,transient=false;
  if(groups[name].many){ok=true;for(const url of v.streamAddons||[]){const r=await ask({kind:name,values:{streamAddons:[url]}});if(!r.valid){ok=false;transient=!!r.transient;break;}}}
  else{const r=await ask({kind:name,values:v});ok=r.valid===true;transient=!ok&&!!r.transient;}
  // Remember only accepted credentials; every failed check can be retried fresh.
  if(ok)cache.set(key,true);else cache.delete(key);
  if(!ok&&!transient)refused.add(key);else refused.delete(key);
  // The answer only counts if nobody has typed since it was asked.
  if(key===name+JSON.stringify(values(name)))state[name]={status:ok?'valid':transient?'unreachable':'invalid'};
 }
 async function pump(){
  if(running)return;running=true;
  try{
   while(queue.length){
    const name=queue.shift();
    try{await check(name);}catch{state[name]={status:'busy'};settle();await new Promise(r=>setTimeout(r,900));queue.push(name);continue;}
    settle();
   }
  }finally{running=false;}
 }
 // One subtitle source is enough: the others may stay empty, but a filled one must pass its check.
 function anySource(){return scopes.sources.some(name=>state[name]?.status==='valid');}
 // No key is required (2026-12-02): an empty source is fine, a filled one must pass.
 const ok=name=>{const s=state[name]?.status||'empty';return s==='empty'||s==='valid';};
 const titles={titlovi:'Titlovi.com',subsro:'Subs.ro',jimaku:'Jimaku',altyazidb:'AltyaziDB',subdl:'SubDL',subsource:'SubSource',opensubtitles:'OpenSubtitles',wyzie:'Wyzie',torbox:'TorBox',premiumize:'Premiumize',realdebrid:'Real-Debrid',alldebrid:'AllDebrid','stream-addon':()=>ar()?'إضافة البث':'Streaming add-on',ai:()=>($('ai-provider')?.value==='openrouter'?'OpenRouter':'Gemini')};
 // Why a connection blocks saving, in the words its own status line uses.
 const reason=name=>{const s=state[name]?.status||'empty';return s==='invalid'?w({opensubtitles:'os',torbox:'torbox','stream-addon':'addon',ai:'ai'}[name]||'wrong'):s==='unreachable'?w('unreachable'):s==='incomplete'?w(name==='ai'?'needAi':'needOs'):w('required');};
 const pending=()=>Object.keys(groups).some(name=>['checking','busy','untested'].includes(state[name]?.status)||seen[name]!==JSON.stringify(values(name)));
 window.SubSyncerChecks={
  ready(scope='all'){
   const names=scope==='all'?Object.keys(groups):scopes[scope]||[];
   // Autofill and restored forms change fields without an input event; mark whatever changed unseen (Test still checks it).
   const stale=names.filter(name=>seen[name]!==JSON.stringify(values(name)));
   if(stale.length)queueMicrotask(()=>stale.forEach(mark));
   return names.every(name=>!stale.includes(name)&&ok(name));
  },
  state:name=>state[name]?.status||'empty',
  // Save tests every untested connection, then resolves once none is still being checked (or after 20 s).
  settled(){
   if(!pending())return Promise.resolve();
   Object.keys(groups).filter(name=>seen[name]!==JSON.stringify(values(name))||state[name]?.status==='untested').forEach(test);
   return new Promise(resolve=>{const done=()=>{if(pending())return;removeEventListener('subsyncer:checks',done);clearTimeout(timer);resolve();};const timer=setTimeout(()=>{removeEventListener('subsyncer:checks',done);resolve();},20000);addEventListener('subsyncer:checks',done);});
  },
  // Every connection that would stop a save, with the reason shown under it.
  problems(){
   const none=!anySource(),list=Object.keys(groups).filter(name=>!ok(name)&&!(none&&groups[name].source&&(state[name]?.status||'empty')==='empty'));
   const rows=list.map(name=>{const t=titles[name];return {name,title:typeof t==='function'?t():t,reason:reason(name),input:$(groups[name].inputs[0])};});
   // No source connected and none being fixed: one line for the whole group, pointing at the first source.
   return rows;
  },
  touchAll(scope){for(const name of scope==='all'?Object.keys(groups):scopes[scope]||[])touched.add(name);settle();},
 };
 for(const [name,g] of Object.entries(groups))for(const id of g.inputs){
  const el=$(id);if(!el)continue;
  el.addEventListener('input',()=>{touched.add(name);if(el.value){delete el.dataset.saved;delete el.dataset.savedUrls;}if(mark(name)&&name!=='opensubtitles')auto(name);else clearTimeout(autoTimers[name]);});
  // Leaving a field (or a paste settling) checks at once; OpenSubtitles checks only here.
  el.addEventListener('change',()=>{touched.add(name);mark(name);auto(name,true);});
 }
 addEventListener('subsyncer:locale',settle);
 // Saved installs: the server never returns keys, so this browser fills back the ones it remembers.
 const secretIds=['subdl-key','subsource-key','wyzie-key','titlovi-username','titlovi-password','subsro-key','jimaku-key','altyazidb-key','opensubtitles-key','os-username','os-password','torbox-key','premiumize-key','realdebrid-key','alldebrid-key','ai-key'];
 const readVault=token=>{try{return JSON.parse(localStorage.getItem(VAULT+token)||'{}');}catch{return {};}};
 function fillSaved(token){
  const vault=token?readVault(token):{};
  for(const id of secretIds){
   const el=$(id);if(!el||el.value!==MASK)continue;
   if(typeof vault[id]==='string'&&vault[id]){el.value=vault[id];delete el.dataset.saved;}
   else{el.value='';el.dataset.saved='1';el.placeholder=w('saved');}
  }
 }
 // A saved add-on link with a private path cannot be shown; say which host it is instead of the placeholder text.
 function fillSavedUrls(){
  const box=$('stream-addons');if(!box||!box.value.includes(MASK))return;
  const lines=box.value.split('\n').filter(Boolean),hosts=lines.map(u=>{try{return new URL(u).host;}catch{return '';}}).filter(Boolean);
  box.dataset.savedUrls=lines.join('\n');box.value='';
  box.placeholder=(ar()?'إضافة محفوظة':'Saved add-on')+(hosts.length?' ('+hosts.join(', ')+')':'')+(ar()?'. الصق رابطًا جديدًا لاستبدالها.':'. Paste a new link to replace it.');
 }
 document.addEventListener('subsyncer:restored',event=>{
  fillSavedUrls();
  fillSaved(event.detail?.token);
  // The AI key is filled just after the rest of the form.
  setTimeout(()=>{fillSaved(event.detail?.token);for(const name of Object.keys(groups)){const v=values(name);if(AUTO.has(name)&&filled(v)&&(!groups[name].complete||groups[name].complete(v)))savedOk.add(name+JSON.stringify(v));mark(name);}},0);
 });
 const ui=window.SubSyncerUI,setToken=ui.setToken.bind(ui);
 ui.setToken=value=>{
  setToken(value);
  try{const vault=readVault(value);for(const id of secretIds){const v=$(id)?.value.trim();if(v&&v!==MASK)vault[id]=v;}localStorage.setItem(VAULT+value,JSON.stringify(vault));}catch{}
 };
 settle();
})();
