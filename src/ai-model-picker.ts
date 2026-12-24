/** One editable combobox: catalog suggestions and custom model IDs share a value. */
export const aiModelPickerScript = String.raw`
const MODEL_OPTION_LIMIT=500,modelCatalogs={},catalogAttempts=new Set(),providerModels={gemini:'auto',openrouter:'',compatible:''};
// An OpenAI-compatible service's list belongs to its link; it is read only when the model field is used (it needs the key).
const modelCatalogKey=(provider=$('ai-provider').value)=>provider+':'+setupMode+(provider==='compatible'?':'+$('ai-base-url').value.trim():'');
let modelLoading=false,modelError=false,modelIndex=-1;
let keyProvider=$('ai-provider').value;
// Gemini starts on Auto: 3.8 Flash, then Helium when its daily quota runs out, then 3.5 and 3.1 Flash-Lite.
if(keyProvider==='gemini'&&!$('ai-model').value.trim())$('ai-model').value='auto';
const providerKeys={gemini:[],openrouter:'',compatible:''};
function rememberProviderKeys(){if(keyProvider==='gemini')providerKeys.gemini=[$('ai-key').value.trim(),...[...$('gemini-extra-keys').querySelectorAll('input')].map(n=>n.value.trim())];else providerKeys[keyProvider==='compatible'?'compatible':'openrouter']=$('ai-key').value.trim();}
function renderGeminiKeys(){
 const list=$('gemini-extra-keys');list.replaceChildren();
 if(keyProvider==='gemini')for(const [i,key] of providerKeys.gemini.slice(1).entries()){
  const row=document.createElement('div'),input=document.createElement('input'),remove=document.createElement('button');row.className='gemini-key-row';input.type='password';input.maxLength=512;input.autocomplete='off';input.value=key;input.setAttribute('aria-label',modelText('Gemini fallback key ','مفتاح Gemini الاحتياطي ')+(i+2));remove.type='button';remove.className='secondary';remove.textContent=modelText('Remove','احذف');remove.onclick=()=>{rememberProviderKeys();providerKeys.gemini.splice(i+1,1);renderGeminiKeys();$('ai-key').dispatchEvent(new Event('input',{bubbles:true}));};row.append(input,remove);list.append(row);
 }
 providerKeyState();
}
function providerKeyState(){const gemini=$('ai-provider').value==='gemini';$('add-gemini-key').hidden=!gemini;$('gemini-extra-keys').hidden=!gemini;$('add-gemini-key').disabled=$('gemini-extra-keys').children.length>=4;$('add-gemini-key').textContent=modelText('Add Gemini key','أضف مفتاح Gemini');$('gemini-key-hint').hidden=!gemini;$('gemini-key-hint').textContent=modelText('Up to 5 keys. Switches to the next key when the API limit is reached.','حتى 5 مفاتيح. ينتقل SubSyncer إلى المفتاح التالي عند بلوغ حد الاستخدام.');}
function restoreProviderKeys(c,hydrate=false){
 const keys=Array.isArray(c.aiGeminiKeys)?c.aiGeminiKeys: c.aiProvider==='gemini' && c.aiApiKey?[c.aiApiKey]:[];
 if(!hydrate||!providerKeys.gemini.some(Boolean))providerKeys.gemini=keys.slice(0,5);
 if(!hydrate||!providerKeys.openrouter)providerKeys.openrouter=c.aiOpenRouterKey||(c.aiProvider==='openrouter'?c.aiApiKey:'')||'';
 if(!hydrate||!providerKeys.compatible)providerKeys.compatible=c.aiCompatibleKey||(c.aiProvider==='compatible'?c.aiApiKey:'')||'';
 keyProvider=$('ai-provider').value;$('ai-key').value=keyProvider==='gemini'?(providerKeys.gemini[0]||''):providerKeys[keyProvider]||'';renderGeminiKeys();
}
$('add-gemini-key').onclick=()=>{rememberProviderKeys();if(providerKeys.gemini.length<5){providerKeys.gemini.push('');renderGeminiKeys();$('gemini-extra-keys').lastElementChild?.querySelector('input').focus();$('ai-key').dispatchEvent(new Event('input',{bubbles:true}));}};
const modelText=(en,ar)=>locale==='ar'?ar:en;
function closeModelOptions(){ $('ai-model-options').hidden=true;$('ai-model').setAttribute('aria-expanded','false');$('ai-model').removeAttribute('aria-activedescendant');modelIndex=-1; }
// The list opens upward whenever there is room above the field.
function positionModelOptions(){const input=$('ai-model'),list=$('ai-model-options'),rect=input.getBoundingClientRect();list.classList.remove('opens-up');list.style.maxHeight='300px';
 // Always opens downward; scroll the page just enough to show it.
 if(rect.bottom+Math.min(list.scrollHeight,300)+12>innerHeight)requestAnimationFrame(()=>list.scrollIntoView({block:'nearest'}));}
function restoreAIModel(provider,id){if(!id&&provider==='gemini')id='auto';providerModels[provider]=id;$('ai-model').value=id;closeModelOptions();}
function snapshotAIModels(){return {...providerModels};}
function restoreAIModels(saved){if(!saved||typeof saved!=='object')return;for(const provider of ['gemini','openrouter','compatible'])if(typeof saved[provider]==='string'&&saved[provider].length<=160)providerModels[provider]=saved[provider];const active=$('ai-provider').value;if(typeof saved[active]==='string'&&saved[active].length<=160)$('ai-model').value=saved[active];}
function chooseModel(id){$('ai-model').value=id;closeModelOptions();$('ai-model').focus();$('ai-model').dispatchEvent(new Event('input',{bubbles:true}));closeModelOptions();}
function renderModelOptions(show=false){
 const input=$('ai-model'),list=$('ai-model-options'),query=input.value.trim().toLowerCase();list.replaceChildren();modelIndex=-1;
 const catalog=modelCatalogs[modelCatalogKey()]||[];
 // A model already chosen from the list shows the whole list; typing anything else narrows it.
 const matches=catalog.some(m=>m.id.toLowerCase()===query)?catalog:catalog.filter(m=>(m.name+' '+m.id).toLowerCase().includes(query));
 // Large catalogs (OpenRouter: about 300 models, newest first) are shown whole, so every provider can be found by scrolling; typing narrows it.
 for(const [i,m] of matches.slice(0,MODEL_OPTION_LIMIT).entries()){
  const row=document.createElement('li');row.id='model-option-'+i;row.role='option';row.setAttribute('aria-selected',String(m.id===input.value));
  const name=document.createElement('strong'),id=document.createElement('span');name.textContent=m.id==='auto'?modelText('Auto (recommended)','تلقائي (موصى به)'):m.name.replace(/\s*\((?:free|مجاني)\)\s*$/i,'');id.textContent=m.id;row.append(name,id);
  row.addEventListener('click',()=>chooseModel(m.id));list.append(row);
 }
 const expanded=show && matches.length>0;list.hidden=!expanded;input.setAttribute('aria-expanded',String(expanded));input.removeAttribute('aria-activedescendant');if(expanded)positionModelOptions();else list.classList.remove('opens-up');
 $('ai-model-catalog-status').textContent=modelLoading?modelText('Loading models…','جارٍ تحميل النماذج…'):modelError?modelText('Catalog unavailable. Type a model ID.','القائمة غير متاحة. اكتب معرّف النموذج.'):show && !matches.length?modelText('No matches. You can type a model ID.','لا توجد نتائج. يمكنك كتابة معرّف النموذج.'):show && matches.length>MODEL_OPTION_LIMIT?modelText('Showing '+MODEL_OPTION_LIMIT+' of '+matches.length+' models. Type to narrow the list.','يظهر '+MODEL_OPTION_LIMIT+' من أصل '+matches.length+'. اكتب لتضييق القائمة.'):'';
}
// Thinking: only the levels the chosen model takes (its catalog entry); every level while the model is not in a loaded list.
const THINKING_ALL=['minimal','low','medium','high','xhigh','max'];
const thinkingNames={'':['Off','إيقاف'],minimal:['Minimal','أدنى حد'],low:['Low','منخفض'],medium:['Medium','متوسط'],high:['High','عالٍ'],xhigh:['Extra high','عالٍ جدًا'],max:['Max','الأقصى']};
let thinkingWanted='';
function restoreThinking(level){thinkingWanted=THINKING_ALL.includes(level)?level:'';}
function thinkingState(){
 const provider=$('ai-provider').value,id=$('ai-model').value.trim(),known=provider==='openrouter'?(modelCatalogs[modelCatalogKey()]||[]).find(m=>m.id===id):undefined;
 const levels=provider==='gemini'?['low','medium','high']:known?known.thinking?.levels||[]:THINKING_ALL,pick=$('ai-thinking');
 // The choice comes back when a model that takes it is picked again.
 const value=levels.includes(thinkingWanted)?thinkingWanted:'';
 pick.replaceChildren(...['',...levels].map(level=>{const o=document.createElement('option');o.value=level;o.textContent=modelText(...thinkingNames[level]);return o;}));
 pick.value=value;pick.disabled=!levels.length;
 $('ai-thinking-hint').textContent=!levels.length?modelText('This model cannot think before it answers.','هذا النموذج لا يفكّر قبل الإجابة.'):modelText('The AI thinks before it translates. It may be more accurate, but it takes longer and costs more on your AI account. Low is a good start. If thinking takes too long, that part is translated without it.','يفكّر الذكاء الاصطناعي قبل أن يترجم. قد تكون الترجمة أدق، لكنها تحتاج وقتًا أطول وتستهلك من رصيدك أكثر. ابدأ بالمستوى المنخفض. إذا طال التفكير يُترجم ذلك الجزء بدونه.')+(known?.thinking?.always?' '+modelText('This model always thinks a little, even when Off.','هذا النموذج يفكّر قليلًا دائمًا، حتى عند الإيقاف.'):provider==='compatible'?' '+modelText('Not every service takes every level. With Off, some services still use their own default.','لا تتوفر كل المستويات في كل الخدمات. وعند الإيقاف قد تستخدم بعض الخدمات إعدادها التلقائي.'):'');
}
// On input too: the form may redraw this menu on input, before change.
for(const type of ['input','change'])$('ai-thinking').addEventListener(type,()=>{thinkingWanted=$('ai-thinking').value;});
async function compatibleModels(){
 const token=typeof installToken==='string'?installToken:'';
 const response=await fetch('/api/validate/source',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind:'ai-models',values:{aiProvider:'compatible',aiBaseUrl:$('ai-base-url').value.trim(),aiApiKey:$('ai-key').value.trim()},installToken:token||undefined}),signal:AbortSignal.timeout(20000)});
 if(!response.ok)throw Error();const body=await response.json();if(!body.valid||!Array.isArray(body.models)||!body.models.length)throw Error();return body.models;
}
async function loadModels(){
 const provider=$('ai-provider').value,mode=setupMode,catalogKey=modelCatalogKey(provider);
 if(modelLoading)return;
 if(provider==='compatible'&&(!/^https?:\/\/\S+/i.test($('ai-base-url').value.trim())||(!$('ai-key').value.trim()&&document.querySelector('.video-source')?.dataset.homeServer!=='1')))return;
 catalogAttempts.add(catalogKey);modelLoading=true;modelError=false;renderModelOptions();
 try{const models=provider==='compatible'?await compatibleModels():await (async()=>{const response=await fetch('/api/ai/models/'+provider+'?mode='+mode,{headers:{Accept:'application/json'},signal:AbortSignal.timeout(20000)});if(!response.ok)throw Error();const body=await response.json();if(!Array.isArray(body.models)||!body.models.length)throw Error();return body.models;})();modelCatalogs[catalogKey]=models.filter(m=>typeof m.id==='string' && typeof m.name==='string');}
 catch{modelError=true;}finally{modelLoading=false;thinkingState();renderModelOptions(document.activeElement===$('ai-model'));if(catalogKey!==modelCatalogKey() && $('ai-enabled').checked && !catalogAttempts.has(modelCatalogKey()))void loadModels();}
}
function modelPickerState(){
 $('ai-model').required=$('ai-enabled').checked;
 $('ai-model-label').textContent=modelText('Choose a model','اختر نموذجًا');$('ai-model').placeholder=modelText('Search or type a model ID','ابحث أو اكتب معرّف النموذج');
 thinkingState();renderModelOptions(document.activeElement===$('ai-model'));
 if($('ai-enabled').checked && $('ai-provider').value!=='compatible' && !catalogAttempts.has(modelCatalogKey()))void loadModels();
}
$('ai-model').addEventListener('input',()=>{providerModels[$('ai-provider').value]=$('ai-model').value.slice(0,160);thinkingState();renderModelOptions(true);});
$('ai-model').addEventListener('focus',()=>{renderModelOptions(true);if(modelError||($('ai-provider').value==='compatible'&&!catalogAttempts.has(modelCatalogKey())))void loadModels();});
$('ai-base-url').addEventListener('change',()=>{modelError=false;if(document.activeElement===$('ai-model'))void loadModels();});
window.addEventListener('resize',()=>{if(!$('ai-model-options').hidden)positionModelOptions();});
$('ai-model').addEventListener('blur',()=>setTimeout(()=>{if(document.activeElement!==$('ai-model'))closeModelOptions();},120));
$('ai-model').addEventListener('keydown',e=>{
 const list=$('ai-model-options'),input=$('ai-model');
 if(e.key==='Escape'){e.preventDefault();closeModelOptions();return;}
 if(['ArrowDown','ArrowUp'].includes(e.key)){
  e.preventDefault();if(list.hidden)renderModelOptions(true);const rows=[...list.children];if(!rows.length)return;
  modelIndex=(modelIndex+(e.key==='ArrowDown'?1:-1)+rows.length)%rows.length;
  rows.forEach((row,i)=>row.classList.toggle('is-active',i===modelIndex));input.setAttribute('aria-activedescendant',rows[modelIndex].id);rows[modelIndex].scrollIntoView({block:'nearest'});
 }else if(e.key==='Enter' && !list.hidden && modelIndex>=0){e.preventDefault();chooseModel(list.children[modelIndex].querySelector('span').textContent);}
});
$('ai-provider').addEventListener('change',()=>{
 providerModels[keyProvider]=$('ai-model').value;rememberProviderKeys();keyProvider=$('ai-provider').value;
 $('ai-key').value=keyProvider==='gemini'?(providerKeys.gemini[0]||''):providerKeys[keyProvider]||'';
 renderGeminiKeys();$('ai-model').value=providerModels[keyProvider];closeModelOptions();modelError=false;modelPickerState();
});
`;
