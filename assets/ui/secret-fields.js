/* Visibility is local to each field and is never saved with configuration.
 * API keys are not passwords: where the browser can mask text itself, key fields become text fields
 * drawn as dots, so Safari/iCloud and password managers stop offering saved logins for them.
 * The OpenSubtitles password stays a real password field. */
(()=>{
const open='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>';
const closed='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 3 18 18M10.6 5.1A13 13 0 0 1 12 5c6.5 0 10 7 10 7a18 18 0 0 1-3 3.9M6.1 6.1A19 19 0 0 0 2 12s3.5 7 10 7a12 12 0 0 0 5.9-1.9M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
const textMask=typeof CSS!=='undefined'&&CSS.supports('-webkit-text-security','disc');
const fields=[];
const isKey=input=>input.id!=='os-password'&&textMask;
const visible=input=>isKey(input)?!input.classList.contains('masked-key'):input.type==='text';
function refresh(input,button){
 const shown=visible(input),ar=window.SubSyncerUI?.locale==='ar',password=input.id==='os-password';
 const label=ar?(shown?'إخفاء ':'إظهار ')+(password?'كلمة المرور':'مفتاح API'):(shown?'Hide ':'Show ')+(password?'password':'API key');
 button.innerHTML=shown?open:closed;button.title=label;button.setAttribute('aria-label',label);button.setAttribute('aria-pressed',String(shown));
}
function setVisible(input,show){if(isKey(input))input.classList.toggle('masked-key',!show);else input.type=show?'text':'password';}
function hide(){for(const {input,button} of fields){setVisible(input,false);refresh(input,button);}}
function wrap(input){
 if(input.closest('.secret-field'))return;
 if(isKey(input)){
  input.type='text';input.classList.add('masked-key');input.autocomplete='off';
  for(const [name,value] of [['data-1p-ignore',''],['data-lpignore','true'],['data-bwignore','true'],['data-form-type','other'],['autocorrect','off']])input.setAttribute(name,value);
 }
 const wrapper=document.createElement('div'),button=document.createElement('button');
 wrapper.className='secret-field';button.className='secret-visibility';button.type='button';button.setAttribute('aria-controls',input.id||'');
 input.spellcheck=false;input.setAttribute('autocapitalize','off');input.before(wrapper);wrapper.append(input,button);
 button.addEventListener('click',()=>{setVisible(input,!visible(input));refresh(input,button);});
 fields.push({input,button});refresh(input,button);
}
document.addEventListener('DOMContentLoaded',()=>{
 const form=document.getElementById('config');if(!form)return;
 form.querySelectorAll('input[type=password]').forEach(wrap);
 // Extra Gemini keys are added later; treat them the same way.
 new MutationObserver(records=>{for(const r of records)for(const node of r.addedNodes)if(node.nodeType===1)(node.matches('input[type=password]')?[node]:node.querySelectorAll('input[type=password]')).forEach(wrap);}).observe(form,{childList:true,subtree:true});
});
addEventListener('subsyncer:locale',()=>fields.forEach(({input,button})=>refresh(input,button)));
addEventListener('pagehide',hide);
})();
