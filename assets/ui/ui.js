/* Shared preferences are independent of provider settings and survive navigation. */
// scripts run: pages style their animated parts by this (was an inline script, which the CSP now forbids)
document.documentElement.classList.add('js');
(()=>{
const read=key=>{try{return localStorage.getItem(key);}catch{return null;}},write=(key,value)=>{try{localStorage.setItem(key,value);}catch{}};
let locale=read('subsyncer:ui:locale')||((navigator.language||'').startsWith('ar')?'ar':'en'),theme=read('subsyncer:ui:theme')||'dark';
if(theme==='system')theme=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';if(!['dark','light'].includes(theme))theme='dark';
let token=/^\/u\/([\w-]{32})(?:\/|$)/.exec(location.pathname)?.[1]||read('subsyncer:installation')||'';
try{if(!token)token=JSON.parse(read('subsyncer:settings:v1:draft')||'{}').installToken||'';}catch{}
if(!/^[\w-]{32}$/.test(token))token='';
const icons={sun:'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/></svg>',moon:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.8 14.2A9.1 9.1 0 0 1 9.8 3.1 9.1 9.1 0 1 0 20.8 14.2Z"/></svg>'};
let filePickerId=0;
function updateFilePicker(input){const wrapper=input.parentElement;if(!wrapper?.classList.contains('localized-file-picker'))return;wrapper.querySelector('.file-picker-choice').textContent=locale==='ar'?'اختر ملفًا':'Choose File';const name=wrapper.querySelector('.file-picker-name');name.textContent=input.files?.length?[...input.files].map(file=>file.name).join(', '):locale==='ar'?'لم يتم اختيار ملف':'No file chosen';name.title=input.files?.length?name.textContent:'';}
function localizeFileInputs(root=document){const inputs=root.matches?.('input[type=file]')?[root]:root.querySelectorAll?.('input[type=file]')||[];for(const input of inputs){if(input.parentElement?.classList.contains('localized-file-picker'))continue;const wrapper=document.createElement('span'),choice=document.createElement('span'),name=document.createElement('bdi');wrapper.className='localized-file-picker';choice.className='file-picker-choice';choice.setAttribute('aria-hidden','true');name.className='file-picker-name';name.id='file-picker-name-'+(++filePickerId);name.dir='auto';input.setAttribute('aria-describedby',[input.getAttribute('aria-describedby'),name.id].filter(Boolean).join(' '));input.before(wrapper);wrapper.append(input,choice,name);input.addEventListener('change',()=>updateFilePicker(input));updateFilePicker(input);}}
function refreshFilePickers(){document.querySelectorAll('.localized-file-picker>input[type=file]').forEach(updateFilePicker);}
function apply(){document.documentElement.lang=locale;document.documentElement.dir=locale==='ar'?'rtl':'ltr';document.documentElement.dataset.theme=theme;
const flag=document.getElementById('locale'),button=document.getElementById('theme');if(flag){if(!flag.querySelector('.glyph'))flag.innerHTML='<span class="glyph glyph-ar" aria-hidden="true">ع</span><span class="glyph glyph-en" aria-hidden="true">EN</span>';flag.setAttribute('aria-label',locale==='ar'?'Switch to English':'التبديل إلى العربية');}
if(button){if(!button.querySelector('.theme-icon'))button.innerHTML='<span class="theme-icon theme-sun">'+icons.sun+'</span><span class="theme-icon theme-moon">'+icons.moon+'</span>';button.setAttribute('aria-label',locale==='ar'?(theme==='dark'?'الوضع الفاتح':'الوضع الداكن'):(theme==='dark'?'Use light mode':'Use dark mode'));}
document.querySelectorAll('[data-locale]').forEach(el=>el.hidden=el.dataset.locale!==locale);
for(const [id,en,ar] of [['nav-setup','Setup','الإعداد'],['nav-browse','Browse','تصفح'],['nav-faq','FAQ','الأسئلة الشائعة'],['nav-requests','Requests','الطلبات']]){const el=document.getElementById(id);if(el)el.textContent=locale==='ar'?ar:en;}
refreshFilePickers();
}
// Theme changes fade the colours (warm.css transitions, as in Collections+); language changes crossfade so the RTL flip never jumps.
function transition(kind,origin,change){
 if(kind==='theme'||!document.startViewTransition||matchMedia('(prefers-reduced-motion: reduce)').matches){change();return;}
 const root=document.documentElement;
 if(origin){const r=origin.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;root.style.setProperty('--vt-x',x+'px');root.style.setProperty('--vt-y',y+'px');root.style.setProperty('--vt-r',Math.hypot(Math.max(x,innerWidth-x),Math.max(y,innerHeight-y))+'px');}
 root.dataset.vt=kind;
 document.startViewTransition(change).finished.finally(()=>{delete root.dataset.vt;});
}
const ui=window.SubSyncerUI={refreshPreferences:apply,refreshDropdowns:()=>{},setTheme(value){if(!['dark','light'].includes(value))return;theme=value;write('subsyncer:ui:theme',theme);apply();},get locale(){return locale;},get theme(){return theme;},get token(){return token;},setToken(value){if(!/^[\w-]{32}$/.test(value))return;token=value;write('subsyncer:installation',token);navigation();},clearToken(value){if(read('subsyncer:installation')===value){try{localStorage.removeItem('subsyncer:installation');}catch{}}if(token===value){token='';navigation();}},setLocale(value){locale=value==='ar'?'ar':'en';write('subsyncer:ui:locale',locale);apply();dispatchEvent(new CustomEvent('subsyncer:locale',{detail:locale}));}};
function navigation(){for(const [id,path] of [['nav-setup','configure'],['configure-link','configure'],['nav-browse','latest'],['nav-faq','faq'],['nav-requests','requests']]){const el=document.getElementById(id);if(el)el.href=(token?'/u/'+token:'')+'/'+path;}}
// Fixed header: transparent at the top, frosted once the page scrolls; the page is padded by its real height.
function fixedHeader(){const header=document.querySelector('body>header,.landing-header');if(!header)return;const root=document.documentElement;let ticking=false;
 const measure=()=>root.style.setProperty('--header-h',header.offsetHeight+'px');measure();if(window.ResizeObserver)new ResizeObserver(measure).observe(header);
 const update=()=>{ticking=false;header.classList.toggle('scrolled',scrollY>4);};update();addEventListener('scroll',()=>{if(!ticking){ticking=true;requestAnimationFrame(update);}},{passive:true});}
apply();document.addEventListener('DOMContentLoaded',()=>{apply();navigation();fixedHeader();localizeFileInputs();new MutationObserver(records=>{for(const record of records)for(const node of record.addedNodes)if(node.nodeType===1)localizeFileInputs(node);}).observe(document.body,{childList:true,subtree:true});document.addEventListener('reset',()=>queueMicrotask(refreshFilePickers));document.getElementById('locale')?.addEventListener('click',()=>transition('locale',null,()=>ui.setLocale(locale==='ar'?'en':'ar')));document.getElementById('theme')?.addEventListener('click',event=>transition('theme',event.currentTarget,()=>{theme=theme==='dark'?'light':'dark';write('subsyncer:ui:theme',theme);apply();dispatchEvent(new CustomEvent('subsyncer:theme',{detail:theme}));}));});
})();
