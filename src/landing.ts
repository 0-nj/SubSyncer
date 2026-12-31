import {settingsGearSvg} from './icons.js';
import {footerSocial,footerCredit,kofiLink,adminLink,warmAssets} from './site-shell.js';
import {landingPosters} from './landing-posters.js';
const words=(en:string,ar:string)=>`data-home-en="${en}" data-home-ar="${ar}"`;
const film=(cls:string)=>`<video class="${cls}" muted loop playsinline preload="none" data-lazy poster="/film/moon-landing.jpg" aria-hidden="true" tabindex="-1"><source src="/film/moon-landing.webm" type="video/webm"><source src="/film/moon-landing.mp4" type="video/mp4"></video>`;

/** Interface fragments for "Before you press play": real controls drawn at real size, never screenshots. */
const cursor='<svg class="ui-cursor" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3l14 8-6.2 1.6L10 19z"/></svg>';
/** "Before you press play": three cards, each a live crop of the real setup controls, never a screenshot. */
const stages=[
 {route:'configure?step=sources',en:'Connect your sources.',ar:'اربط مصادرك.',
  pen:'Add the keys you already have for SubDL, SubSource, OpenSubtitles and Wyzie. SubSyncer searches all of them at once and keeps them behind one add-on link.',par:'أضف المفاتيح التي لديك لـ SubDL وSubSource وOpenSubtitles وWyzie. يبحث SubSyncer فيها كلها معًا ويجمعها خلف رابط إضافة واحد.',
  ui:`<div class="ui-key-box" data-ui><span class="ui-key-source"><img src="/providers/subdl.png?v=1.5.5" alt="" width="28" height="28" data-typing-icon></span><span class="ui-typing" data-typing aria-hidden="true">Paste your SubDL key…</span><span class="ui-caret"></span></div>
<div class="ui-chips" data-ui><span class="is-on"><img src="/providers/subdl.png?v=1.5.5" alt="" width="22" height="22">SubDL</span><span><img src="/providers/subsource.png?v=1.5.5" alt="" width="22" height="22">SubSource</span><span><img src="/providers/opensubtitles.svg?v=1.6.1" alt="" width="22" height="22">OpenSubtitles</span><span><img src="/providers/wyzie.png?v=1.5.5" alt="" width="22" height="22">Wyzie</span></div>`},
 {route:'configure?step=sync',en:'Sync to your video.',ar:'زامن الترجمة مع الفيديو.',
  pen:'TorBox or your streaming add-on names the exact file that is playing. Every subtitle is checked against it and shifted until it lands on the frame.',par:'يحدد TorBox أو إضافة البث الملف الذي يعمل بالضبط. وتُقارن به كل ترجمة ويُضبط توقيتها حتى تقع على اللقطة.',
  ui:`<div class="ui-window" data-ui><div class="ui-tabs"><span class="is-on"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="m8.5 12.5 2.5 2.5 4.5-5"/></svg><span ${words('Synced','متزامنة')}>Synced</span></span><span><img src="/providers/torbox.png?v=2.0.0" alt="" width="18" height="18">TorBox</span><span><img class="dark-tile" src="/providers/aiostreams.png?v=2.0.0" alt="" width="18" height="18">AIOStreams</span></div>
<div class="ui-results"><div class="ui-result is-top"><span><b ${words('Your language · synced to this video','لغتك · متزامنة مع هذا الفيديو')}>Your language · synced to this video</b><small>SubDL · Dune.Part.Two.2160p.WEB-DL</small></span><span class="ui-score">100%</span><span class="ui-select" aria-hidden="true"></span><span class="ui-tag" aria-hidden="true">#1</span>${cursor}</div>
<div class="ui-result"><span><b ${words('Your language · timing corrected','لغتك · صُحّح توقيتها')}>Your language · timing corrected</b><small ${words('OpenSubtitles · shifted −1.8 s','OpenSubtitles · أُزيحت −1.8 ث')}>OpenSubtitles · shifted −1.8 s</small></span><span class="ui-score">97%</span></div>
<div class="ui-result is-faint"><span><b ${words('Your language · syncs when picked','لغتك · تتزامن عند اختيارها')}>Your language · syncs when picked</b><small>SubSource · BluRay.1080p</small></span><span class="ui-score">—</span></div></div></div>`},
 {route:'configure?step=ai',en:'Translate when none exist.',ar:'ترجم ما لا تجده.',
  pen:'No subtitle in your language for this release? Gemini or OpenRouter writes one from the best source, with your own key, and it is timed like the rest.',par:'لا توجد ترجمة بلغتك لهذا الإصدار؟ يكتب Gemini أو OpenRouter واحدة من أفضل مصدر، بمفتاحك أنت، ويُضبط توقيتها كالبقية.',
  ui:`<div class="ui-menu" data-ui data-cycle><span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.2 5.6L20 11l-5.8 2.4L12 19l-2.2-5.6L4 11l5.8-2.4z"/></svg>Google Gemini</span><span><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.3 11l7.4-4M8.3 13l7.4 4"/></svg>OpenRouter</span><span><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9 9h6v6H9z"/></svg>gemini-3.8-flash</span><span><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="m11 12 8-8m-3 3 3 3"/></svg><span ${words('API keys · 2','مفاتيح API · 2')}>API keys · 2</span></span><span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h10M9 4v2c0 5-3 8-5 9m2-5c1 2 4 4 7 5M13 20l4-9 4 9m-6.5-3h5"/></svg><span ${words('From English','من الإنجليزية')}>From English</span></span><span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M5 12h14M5 17h9"/></svg><span ${words('175 lines per request','175 سطرًا لكل طلب')}>175 lines per request</span></span></div>`},
];

/** Public welcome page. It never reads installation settings or provider keys. */
export function landingPage(): string {
  const images = landingPosters.map((poster,index) => {
    const y = 1 - 2 * (index + 0.5) / landingPosters.length;
    const radius = Math.sqrt(1 - y * y);
    const angle = Math.PI * (3 - Math.sqrt(5)) * index;
    return `<img class="poster" src="${poster.poster}" width="384" height="576" alt="" draggable="false" decoding="async" loading="lazy" style="--x:${(Math.cos(angle) * radius * 31).toFixed(3)}%;--y:${(y * 35).toFixed(3)}%">`;
  }).join('');
  const steps = stages.map(s=>`<li class="play-card" data-reveal><a class="play-link" data-home-route="${s.route}" href="/${s.route}"><div class="play-ui" aria-hidden="true">${s.ui}</div><h3 ${words(s.en,s.ar)}>${s.en}</h3><p ${words(s.pen,s.par)}>${s.pen}</p></a></li>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#0f1113"><meta name="description" content="Subtitles in your language for your addon client, found across your sources and timed to the exact video you are watching."><title>SubSyncer — Stay in the story.</title><link rel="icon" href="/brand/subsyncer-icon.png"><link rel="stylesheet" href="/ui/fonts.css?v=3.0.0-serif"><link rel="stylesheet" href="/ui/footer.css?v=3.0.0-serif"><link rel="stylesheet" href="/ui/design-system.css?v=3.0.0-serif"><link rel="stylesheet" href="/ui/landing.css?v=3.0.0-serif"><link rel="stylesheet" href="/ui/mono.css?v=3.0.0-serif"><script src="/ui/ui.js?v=2.3.0-ar"></script><script defer src="/ui/kofi.js?v=2.2.1-ar"></script><script defer src="/ui/landing.js?v=2.8.4-ar"></script>${warmAssets}</head>
<body class="landing"><a class="skip-link" href="#main" ${words('Skip to content','انتقل إلى المحتوى')}>Skip to content</a>
<header class="landing-header"><a class="landing-brand" href="/" aria-label="SubSyncer home"><img class="brand-mark" src="/brand/subsyncer-icon.png" width="36" height="36" alt=""><span>SubSyncer</span></a><div class="landing-tools">${adminLink}<button id="theme" type="button" aria-label="Use light mode"></button>${kofiLink}<button id="locale" type="button" aria-label="Switch to Arabic">ع</button></div></header>
<main id="main">
<section class="hero" aria-labelledby="hero-title">
<h1 id="hero-title" class="sentence"><span class="sentence-words" ${words('Stay in the','عِش')}>Stay in the</span> <span class="logo-slot"><img class="hero-logo" src="/brand/subsyncer-icon.png" width="320" height="320" alt="" draggable="false"></span> <span class="sentence-words" ${words('story.','القصة.')}>story.</span></h1>
<div class="hero-foot"><p class="hero-lede" ${words('Subtitles in your language for your addon client, found across your sources and timed to the exact video you are watching.','ترجمات بلغتك في تطبيقك، تُجمع من مصادرك ويُضبط توقيتها على الفيديو الذي تشاهده بالضبط.')}>Subtitles in your language for your addon client, found across your sources and timed to the exact video you are watching.</p><a class="hero-jump next-link" href="#try"><span ${words('Try the timing','جرّب التوقيت')}>Try the timing</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14m-6-6 6 6 6-6"/></svg></a></div>
</section>

<section class="timing" id="try" aria-labelledby="try-title">
<div class="timing-copy" data-reveal><h2 id="try-title" ${words('Try the timing.','جرّب التوقيت.')}>Try the timing.</h2><p ${words('A subtitle is only right at the right moment. Push these lines out of sync, then let SubSyncer land them back on the frame.','قيمة الترجمة في توقيتها. أخّر هذه السطور أو قدّمها، ثم دع SubSyncer يعيدها إلى لحظتها.')}>A subtitle is only right at the right moment. Push these lines out of sync, then let SubSyncer land them back on the frame.</p></div>
<div class="theatre" data-ui>
<div class="stage3d" aria-hidden="true"><div class="screen">${film('scene-film')}<p class="cue" id="scene-cue"></p></div></div>
<div class="console">
<div class="console-top"><span class="console-title" ${words('Le Voyage dans la Lune · 1902','رحلة إلى القمر · 1902')}>Le Voyage dans la Lune · 1902</span><span class="demo-state" id="demo-state" role="status" aria-live="polite">2.5s late</span></div>
<div class="lanes" aria-hidden="true"><div class="lane"><span class="lane-name" ${words('Video','الفيديو')}>Video</span><div class="lane-track" id="lane-video"><span class="playhead"></span></div></div><div class="lane"><span class="lane-name" ${words('Subtitle','الترجمة')}>Subtitle</span><div class="lane-track"><div class="lane-shift" id="lane-subtitle"></div><span class="playhead"></span></div></div></div>
<label class="demo-label" for="timing-offset"><span ${words('Subtitle delay','تأخير الترجمة')}>Subtitle delay</span><output id="timing-value" for="timing-offset">+2.5s</output></label>
<input id="timing-offset" type="range" min="-4" max="4" value="2.5" step="0.1" aria-label="Subtitle delay">
<div class="demo-actions"><button id="match-timing" class="solid" type="button" ${words('Match timing','زامن التوقيت')}>Match timing</button><button id="shift-timing" type="button" ${words('Shift it again','أزحها مرة أخرى')}>Shift it again</button></div>
<p class="film-credit" ${words('Le Voyage dans la Lune, Georges Méliès, 1902. Public domain.','رحلة إلى القمر، جورج ميلييس، 1902. ملك عام.')}>Le Voyage dans la Lune, Georges Méliès, 1902. Public domain.</p>
</div></div>
<a class="next-link section-next" href="#workflow"><span ${words('See the simple guide','شاهد الدليل المختصر')}>See the simple guide</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14m-6-6 6 6 6-6"/></svg></a>
</section>

<section class="workflow" id="workflow" aria-labelledby="workflow-title">
<div class="workflow-head" data-reveal><h2 id="workflow-title" ${words('Before you press play.','قبل أن تبدأ المشاهدة.')}>Before you press play.</h2><p ${words('Three things to set once. After that, every film and episode arrives with its subtitles already on time.','ثلاثة أمور تضبطها مرة واحدة. بعدها تأتيك ترجمة كل فيلم وحلقة في وقتها.')}>Three things to set once. After that, every film and episode arrives with its subtitles already on time.</p></div>
<ol class="play-cards">${steps}</ol>
<a class="next-link section-next" href="#sources"><span ${words('Configure add-on','إعداد الإضافة')}>Configure add-on</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14m-6-6 6 6 6-6"/></svg></a>
</section>

<section class="home-sources" id="sources" aria-labelledby="sources-title"><div class="source-story" data-reveal><h2 id="sources-title" ${words('Your sources, together.','مصادرك في مكان واحد.')}>Your sources, together.</h2><p ${words('OpenSubtitles, SubDL, SubSource, Wyzie, and compatible subtitle add-ons. Connect the sources you use, then let SubSyncer check the available files.','OpenSubtitles وSubDL وSubSource وWyzie وإضافات الترجمة المتوافقة. اربط المصادر التي تستخدمها، وسيفحص SubSyncer الملفات المتاحة.')}>OpenSubtitles, SubDL, SubSource, Wyzie, and compatible subtitle add-ons. Connect the sources you use, then let SubSyncer check the available files.</p></div><div class="poster-sphere" tabindex="0" role="group" aria-label="Interactive subtitle poster sphere. Drag or use the arrow keys to rotate." aria-describedby="motion-help"><div class="poster-art" aria-hidden="true">${images}<img class="sphere-icon" src="/brand/subsyncer-icon.png" width="160" height="160" alt="" draggable="false"></div></div><p id="motion-help" class="visually-hidden">Drag with your mouse or swipe horizontally to move the posters. You can also use the arrow keys.</p></section>
<footer class="home-footer"><div class="footer-me">${footerSocial}${footerCredit}</div><a id="configure-bottom-link" class="configure-button" data-home-route="configure?guided=1" href="/configure?guided=1"><span ${words('Configure','الإعداد')}>Configure</span>${settingsGearSvg}</a></footer>
</main>
</body></html>`;
}
