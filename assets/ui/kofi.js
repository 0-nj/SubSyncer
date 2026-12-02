/* Ko-fi's donation panel inside SubSyncer. The header link still opens ko-fi.com without script.
 * The frame is never told this page's address (install pages carry a private token) and may
 * only open Ko-fi's own payment windows, never navigate this page. */
(()=>{
 // The page is the operator's (KOFI_URL), taken from the header link; without one there is no link and nothing to do.
 const link=document.querySelector('a[data-kofi]'),PAGE=link&&/^https:\/\/ko-fi\.com\/[\w-]+\/?$/.test(link.href)?link.href.replace(/\/$/,''):'';
 if(!PAGE)return;
 const EMBED=PAGE+'/?hidefeed=true&widget=true&embed=true&preview=true';
 const copy={en:{title:'Support SubSyncer',body:'SubSyncer will always be free. Tips are just a way to say thank you.',close:'Close',frame:'Ko-fi donation panel',open:'Open Ko-fi'},
  ar:{title:'ادعم SubSyncer',body:'سيبقى SubSyncer مجانيًا دائمًا. الإكرامية مجرد طريقة لقول شكرًا.',close:'إغلاق',frame:'لوحة التبرع في Ko-fi',open:'افتح Ko-fi'}};
 let dialog=null;
 const text=()=>copy[window.SubSyncerUI?.locale==='ar'?'ar':'en'];
 function localize(){
  if(!dialog)return;const t=text();
  dialog.querySelector('h2').textContent=t.title;dialog.querySelector('.kofi-body').textContent=t.body;
  dialog.querySelector('.kofi-close').setAttribute('aria-label',t.close);dialog.querySelector('iframe').title=t.frame;
  dialog.querySelector('.kofi-open').firstChild.textContent=t.open+' ';
 }
 function build(){
  dialog=document.createElement('dialog');dialog.className='kofi-dialog';dialog.setAttribute('aria-labelledby','kofi-title');
  dialog.innerHTML='<div class="kofi-head"><h2 id="kofi-title"></h2><button class="kofi-close" type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div><p class="kofi-body"></p><iframe class="kofi-frame" loading="lazy" referrerpolicy="no-referrer" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"></iframe><a class="kofi-open" href="'+PAGE+'" target="_blank" rel="noopener noreferrer">x <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8"/></svg></a>';
  dialog.querySelector('.kofi-close').addEventListener('click',()=>close());
  // A click on the dimmed backdrop lands on the dialog element itself.
  dialog.addEventListener('click',event=>{if(event.target===dialog)close();});
  dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
  // Ko-fi's first screen is ~560px; once someone starts donating, give it the 712px of its own embed.
  dialog.addEventListener('focusin',event=>{if(event.target.tagName==='IFRAME')event.target.classList.add('is-open');});
  addEventListener('blur',()=>setTimeout(()=>{if(document.activeElement?.classList?.contains('kofi-frame'))document.activeElement.classList.add('is-open');},0));
  document.body.append(dialog);localize();
 }
 function open(){
  if(!dialog)build();
  const frame=dialog.querySelector('iframe');if(!frame.src)frame.src=EMBED;
  localize();dialog.showModal();dialog.dataset.state='open';
 }
 function close(){
  if(!dialog?.open)return;
  if(matchMedia('(prefers-reduced-motion: reduce)').matches){dialog.close();return;}
  // Exit the way it entered: fade and settle back, then close.
  dialog.dataset.state='closing';
  setTimeout(()=>{dialog.close();dialog.dataset.state='';},200);
 }
 document.addEventListener('click',event=>{
  const link=event.target.closest?.('[data-kofi]');
  if(!link||event.metaKey||event.ctrlKey||event.shiftKey||event.button!==0)return;
  event.preventDefault();open();
 });
 addEventListener('subsyncer:locale',localize);
 window.SubSyncerKofi={open};
})();
