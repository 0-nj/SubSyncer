/* Formatter guide: "Copy for AI" copies /formatter.txt, and the topic list follows the reading position. */
(()=>{
 for(const button of document.querySelectorAll('[data-copy-guide]')){
  const label=button.textContent;
  button.addEventListener('click',async()=>{
   try{const text=await (await fetch('/formatter.txt',{cache:'no-store'})).text();await navigator.clipboard.writeText(text);button.textContent=button.dataset.done;}
   catch{location.href='/formatter.txt';return;}
   setTimeout(()=>{button.textContent=label;},1800);
  });
 }
 if(!('IntersectionObserver' in window))return;
 for(const page of document.querySelectorAll('.fmt[data-locale]')){
  const links=[...page.querySelectorAll('.faq-topics a')];
  const seen=new IntersectionObserver(entries=>{for(const e of entries){if(!e.isIntersecting)continue;for(const a of links)a.setAttribute('aria-current',String(a.dataset.topic===e.target.id));}},{rootMargin:'-20% 0px -70% 0px'});
  page.querySelectorAll('.faq-group').forEach(g=>seen.observe(g));
 }
})();
