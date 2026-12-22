/* FAQ: search narrows the questions as you type, the topic list follows the reading position,
   and topics below the first screen rise in once. Without this script every question is still listed. */
(()=>{
 const pages=[...document.querySelectorAll('.faq[data-locale]')];
 const fold=s=>s.toLowerCase().normalize('NFKD').replace(/[ً-ٰٟ̀-ͯ]/g,'').replace(/[أإآ]/g,'ا').replace(/ة/g,'ه').replace(/ى/g,'ي');
 const escape=s=>s.replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
 for(const page of pages){
  const ar=page.dataset.locale==='ar',input=page.querySelector('.faq-search input'),empty=page.querySelector('.faq-empty');
  const items=[...page.querySelectorAll('.faq-q')].map(q=>{const label=q.querySelector('summary>span'),answer=q.querySelector('.faq-answer p');return {q,label,answer,labelText:label.textContent,answerText:answer.textContent,text:fold(label.textContent+' '+answer.textContent)};});
  const mark=(text,words)=>{if(!words.length)return escape(text);const folded=fold(text);if(folded.length!==text.length)return escape(text);let out='',i=0;const re=new RegExp(words.map(w=>w.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|'),'g');for(const m of folded.matchAll(re)){out+=escape(text.slice(i,m.index))+'<mark>'+escape(text.slice(m.index,m.index+m[0].length))+'</mark>';i=m.index+m[0].length;}return out+escape(text.slice(i));};
  const filter=()=>{
   const words=fold(input.value).split(/\s+/).filter(Boolean);let shown=0;
   for(const item of items){const hit=words.every(w=>item.text.includes(w));item.q.hidden=!hit;if(hit)shown++;item.label.innerHTML=mark(item.labelText,words);item.answer.innerHTML=mark(item.answerText,words);if(words.length&&hit&&item.answerText&&fold(item.answerText).includes(words[0])&&!fold(item.labelText).includes(words[0]))item.q.open=true;}
   for(const group of page.querySelectorAll('.faq-group')){const any=[...group.querySelectorAll('.faq-q')].some(q=>!q.hidden);group.hidden=!any;const link=page.querySelector(`.faq-topics a[data-topic="${group.id}"]`);if(link)link.hidden=!any;}
   const n=String(shown),arabic=shown===1?'سؤال واحد يطابق بحثك.':shown===2?'سؤالان يطابقان بحثك.':n+(shown%100>=3&&shown%100<=10?' أسئلة تطابق بحثك.':' سؤالًا يطابق بحثك.');
   empty.textContent=!words.length?'':shown?(ar?arabic:`${n} question${shown===1?'':'s'} match.`):(ar?'لا يوجد سؤال يطابق بحثك. جرّب كلمة أقصر.':'No question matches. Try a shorter word.');
  };
  input.addEventListener('input',filter);
  input.addEventListener('keydown',e=>{if(e.key==='Escape'&&input.value){input.value='';filter();}});
  // The topic you are reading is the filled one.
  const links=[...page.querySelectorAll('.faq-topics a')];
  const current=id=>links.forEach(a=>{const on=a.dataset.topic===id;a.setAttribute('aria-current',String(on));if(on&&a.parentElement.scrollWidth>a.parentElement.clientWidth)a.parentElement.scrollTo({left:a.offsetLeft-16,behavior:'smooth'});});
  if('IntersectionObserver' in window){
   const seen=new Map();
   const spy=new IntersectionObserver(entries=>{for(const e of entries)seen.set(e.target.id,e.isIntersecting?e.boundingClientRect.top:Infinity);const top=[...seen].filter(([,y])=>y!==Infinity).sort((a,b)=>a[1]-b[1])[0];if(top)current(top[0]);},{rootMargin:'-20% 0px -60% 0px'});
   page.querySelectorAll('.faq-group').forEach(g=>spy.observe(g));
   if(!matchMedia('(prefers-reduced-motion: reduce)').matches){
    const rise=new IntersectionObserver(entries=>entries.forEach(e=>{if(e.isIntersecting){e.target.classList.remove('is-waiting');rise.unobserve(e.target);}}),{rootMargin:'0px 0px -10% 0px'});
    page.querySelectorAll('.faq-group').forEach(g=>{if(g.getBoundingClientRect().top>innerHeight){g.classList.add('is-waiting');rise.observe(g);}});
   }
  }
  // A link to one question opens it.
  // no hash leaves target null (an empty string has no .matches), and a hash that isn't a valid selector is ignored
  const open=()=>{let target=null;try{target=location.hash?page.querySelector(location.hash):null;}catch{}if(target?.matches('.faq-q'))target.open=true;};
  open();addEventListener('hashchange',open);
 }
})();
