// Landing 2.0. Copy follows the shared language preference; every part works without this script.
(() => {
  const refreshCopy = () => {
    const arabic = window.SubSyncerUI?.locale === 'ar';
    document.querySelectorAll('[data-home-en]').forEach(el => { el.textContent = arabic ? el.dataset.homeAr : el.dataset.homeEn; });
    document.querySelectorAll('[data-home-route]').forEach(el => { el.href = (window.SubSyncerUI?.token ? '/u/' + window.SubSyncerUI.token : '') + '/' + el.dataset.homeRoute; });
    document.title = arabic ? 'SubSyncer · عِش القصة.' : 'SubSyncer — Stay in the story.';
    const scene = document.querySelector('.poster-sphere');
    scene?.setAttribute('aria-label', arabic ? 'كرة ملصقات تفاعلية. اسحب أو استخدم مفاتيح الأسهم للتدوير.' : 'Interactive subtitle poster sphere. Drag or use the arrow keys to rotate.');
    const help = document.querySelector('#motion-help');
    if (help) help.textContent = arabic ? 'اسحب بالفأرة أو مرّر أفقيًا لتحريك الملصقات، أو استخدم مفاتيح الأسهم.' : 'Drag with your mouse or swipe horizontally to move the posters. You can also use the arrow keys.';
    document.querySelector('.landing-brand')?.setAttribute('aria-label', arabic ? 'الصفحة الرئيسية لـ SubSyncer' : 'SubSyncer home');
  };
  refreshCopy();
  document.addEventListener('DOMContentLoaded', refreshCopy);
  window.addEventListener('subsyncer:locale', refreshCopy);
})();

// Entrances: each section's parts rise once as it arrives.
(() => {
  const hero = document.querySelector('.hero');
  requestAnimationFrame(() => requestAnimationFrame(() => hero?.classList.add('is-open')));
  // The hero logo flies into the header as soon as the visitor scrolls or presses a chapter button.
  const logo = document.querySelector('.hero-logo'), mark = document.querySelector('.landing-brand .brand-mark');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  // A fixed copy makes the flight, above the sticky header, so page scrolling never adds speed to it.
  let flyer = null;
  const dock = (on, still) => {
    if (on === document.body.classList.contains('is-docked')) return;
    const from = flyer?.getBoundingClientRect() || (on ? logo : mark)?.getBoundingClientRect();
    flyer?.remove(); flyer = null;
    document.body.classList.toggle('is-docked', on);
    if (still || !logo || !mark || reduced.matches || !from?.width) return;
    const to = (on ? mark : logo).getBoundingClientRect();
    const dx = to.left + to.width / 2 - (from.left + from.width / 2), dy = to.top + to.height / 2 - (from.top + from.height / 2);
    const fly = flyer = logo.cloneNode();
    fly.className = 'logo-flyer';
    Object.assign(fly.style, { left: from.left + 'px', top: from.top + 'px', width: from.width + 'px', height: from.height + 'px' });
    document.body.append(fly);
    document.body.classList.add('is-flying');
    const run = fly.animate([{ transform: 'none' }, { transform: `translate(${dx}px,${dy}px) scale(${to.width / from.width})` }],
      { duration: 900, easing: 'cubic-bezier(.45,0,.15,1)', fill: 'forwards' });
    run.onfinish = () => {
      if (flyer !== fly) return;
      // Land without the entrance fade: the copy and the real logo swap in the same frame.
      logo.style.transition = 'none';
      fly.remove(); flyer = null; document.body.classList.remove('is-flying');
      requestAnimationFrame(() => requestAnimationFrame(() => { logo.style.transition = ''; }));
    };
  };
  addEventListener('scroll', () => dock(scrollY > 24), { passive: true });
  dock(scrollY > 24, true);
  // A slow, even glide: the section being left dissolves, the arriving one sharpens in once the page settles.
  let gliding = 0;
  const glide = (from, to, top) => {
    cancelAnimationFrame(gliding);
    from?.classList.add('is-leaving'); to.classList.add('is-arriving');
    const start = scrollY, distance = top - start, began = performance.now(), span = 1400;
    const ease = p => p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
    const stop = () => { removeEventListener('wheel', stop); removeEventListener('touchstart', stop); cancelAnimationFrame(gliding); to.classList.remove('is-arriving'); setTimeout(() => from?.classList.remove('is-leaving'), 700); };
    // Any wheel or touch hands control back to the visitor at once.
    addEventListener('wheel', stop, { passive: true }); addEventListener('touchstart', stop, { passive: true });
    const step = now => {
      const p = Math.min(1, (now - began) / span);
      scrollTo(0, start + distance * ease(p));
      // The arriving section starts to sharpen while the page is still settling, so the screen is never blank.
      if (p >= .6) to.classList.remove('is-arriving');
      if (p < 1) gliding = requestAnimationFrame(step); else stop();
    };
    // Let the leaving text start to dissolve before the page moves.
    setTimeout(() => { gliding = requestAnimationFrame(step); }, 150);
  };
  // Chapter buttons glide to the next screen instead of jumping.
  document.querySelectorAll('.next-link').forEach(link => link.addEventListener('click', event => {
    const target = document.querySelector(link.getAttribute('href'));
    if (!target) return;
    event.preventDefault(); dock(true);
    // Scroll to an exact spot under the header: scroll-padding and scroll-margin from shared styles would stack.
    const header = document.querySelector('.landing-header')?.getBoundingClientRect().height || 0;
    const top = Math.max(0, target.getBoundingClientRect().top + scrollY - header);
    if (reduced.matches) { scrollTo(0, top); return; }
    glide(link.closest('section'), target, top);
  }));
  const parts = document.querySelectorAll('[data-reveal]');
  if (!('IntersectionObserver' in window)) { parts.forEach(el => el.classList.add('is-in')); return; }
  const seen = new IntersectionObserver(entries => entries.forEach(entry => {
    if (!entry.isIntersecting) return;
    entry.target.classList.add('is-in'); seen.unobserve(entry.target);
  }), { rootMargin: '0px 0px -12% 0px' });
  parts.forEach(el => seen.observe(el));
  // Films only play while on screen; the scene's copy is fetched when it comes near.
  const films = new IntersectionObserver(entries => entries.forEach(entry => {
    const video = entry.target;
    if (entry.isIntersecting) {
      if (video.dataset.lazy !== undefined) { delete video.dataset.lazy; video.preload = 'auto'; video.load(); }
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches || video.classList.contains('scene-film')) video.play().catch(() => {});
    } else video.pause();
  }), { rootMargin: '200px 0px' });
  document.querySelectorAll('video.film,video.scene-film').forEach(v => films.observe(v));
})();

// Poster sphere: golden-angle distribution and trackball rotation, with depth blur and momentum.
(() => {
  const scene = document.querySelector('.poster-sphere');
  if (!scene) return;
  const cards = Array.from(scene.querySelectorAll('.poster'));
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const points = cards.map((_, i) => {
    const y = 1 - 2 * (i + 0.5) / cards.length;
    const r = Math.sqrt(1 - y * y), a = i * Math.PI * (3 - Math.sqrt(5));
    return { x: r * Math.cos(a), y, z: r * Math.sin(a) };
  });
  let width = scene.clientWidth, height = scene.clientHeight, cardWidth = parseFloat(getComputedStyle(cards[0]).width);
  let frame = 0, previous = 0, visible = true;
  let drag = null, velocityX = 0, velocityY = 0;
  const rotate = (yaw, pitch) => {
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    for (const p of points) {
      const x = p.x * cy + p.z * sy, z = p.z * cy - p.x * sy;
      const y = p.y * cp - z * sp;
      p.z = p.y * sp + z * cp; p.x = x; p.y = y;
    }
  };
  const draw = () => {
    // Match the reference's scene density, while containing the mobile edges.
    const radius = Math.min(width * (width < 620 ? 0.43 : 0.62), height * 0.42, 300, Math.max(0, (height / 2 - cardWidth * 0.9 - 8) / 1.1));
    points.forEach((p, i) => {
      const depth = (p.z + 1) / 2, perspective = 0.82 + depth * 0.28;
      const x = p.x * radius * perspective, y = p.y * radius * perspective;
      const style = cards[i].style, blur = `blur(${(Math.round(Math.pow(Math.max(0, (0.76 - depth) / 0.76), 1.35) * 20) / 2)}px)`, z = String(Math.round(depth * 100));
      style.transform = `translate(-50%, -50%) translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${(0.66 + depth * 0.53).toFixed(3)})`;
      // Blur and stacking change rarely; rewriting them every frame costs a repaint each time.
      if (style.zIndex !== z) style.zIndex = z;
      if (style.filter !== blur) style.filter = blur;
    });
  };
  const canAnimate = () => !reduced.matches && visible && !document.hidden;
  const tick = now => {
    frame = 0;
    if (!canAnimate()) { previous = 0; return; }
    const dt = previous ? Math.min((now - previous) / 1000, 0.05) : 0;
    previous = now;
    if (!drag) {
      rotate((0.135 + velocityX) * dt, velocityY * dt);
      velocityX *= Math.exp(-2 * dt); velocityY *= Math.exp(-2 * dt);
    }
    draw(); frame = requestAnimationFrame(tick);
  };
  const sync = () => {
    cancelAnimationFrame(frame); frame = 0; previous = 0;
    if (canAnimate()) frame = requestAnimationFrame(tick);
  };
  scene.addEventListener('pointerdown', e => {
    if (drag || (e.pointerType === 'mouse' && e.button !== 0)) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, time: e.timeStamp };
    velocityX = velocityY = 0; scene.classList.add('is-dragging'); scene.setPointerCapture(e.pointerId);
  });
  scene.addEventListener('pointermove', e => {
    if (!drag || drag.id !== e.pointerId) return;
    const yaw = (e.clientX - drag.x) / width * 2.3, pitch = -(e.clientY - drag.y) / height * 1.75;
    const dt = Math.max(0.016, (e.timeStamp - drag.time) / 1000);
    rotate(yaw, pitch); velocityX = Math.max(-3, Math.min(3, yaw / dt)); velocityY = Math.max(-3, Math.min(3, pitch / dt));
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, time: e.timeStamp }; draw();
  });
  const release = e => {
    if (!drag || drag.id !== e.pointerId) return;
    if (e.type !== 'pointerup' || e.timeStamp - drag.time > 120) velocityX = velocityY = 0;
    drag = null; scene.classList.remove('is-dragging');
  };
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(type => scene.addEventListener(type, release));
  scene.addEventListener('keydown', e => {
    const turn = { ArrowLeft: [-0.16, 0], ArrowRight: [0.16, 0], ArrowUp: [0, 0.16], ArrowDown: [0, -0.16] }[e.key];
    if (!turn || e.target !== scene) return;
    e.preventDefault(); rotate(...turn); draw();
  });
  new ResizeObserver(() => { width = scene.clientWidth; height = scene.clientHeight; cardWidth = parseFloat(getComputedStyle(cards[0]).width); draw(); }).observe(scene);
  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync(); }).observe(scene);
  document.addEventListener('visibilitychange', sync);
  reduced.addEventListener('change', () => { velocityX = velocityY = 0; sync(); });
  window.addEventListener('pagehide', () => { cancelAnimationFrame(frame); frame = 0; });
  window.addEventListener('pageshow', sync);
  // Local images are present in the initial HTML, including without scripts.
  cards.forEach(card => { card.addEventListener('error', () => { card.hidden = true; }); if(card.complete && card.naturalWidth===0)card.hidden=true; });
  rotate(0.85, 0); scene.classList.add('is-ready'); draw(); sync();
})();

// Try the timing. A local example over a public-domain film; it never reads or changes a user's files.
(() => {
  const slider = document.getElementById('timing-offset'), video = document.querySelector('.scene-film');
  if (!slider || !video) return;
  const LENGTH = 18, IMPACT = 7.0;
  const cues = [
    [0.4, 3.6, 'There it is. The Moon.', 'ها هو القمر.'],
    [4.0, 6.6, 'Closer… closer…', 'أقرب… أقرب…'],
    [IMPACT, 9.8, 'Right in the eye!', 'في العين تمامًا!'],
    [10.8, 14.2, 'Every story has its moment.', 'لكل قصة لحظتها.'],
    [14.8, 17.6, 'We made it.', 'وصلنا.'],
  ];
  const cueEl = document.getElementById('scene-cue'), state = document.getElementById('demo-state'), value = document.getElementById('timing-value');
  const laneVideo = document.getElementById('lane-video'), laneSub = document.getElementById('lane-subtitle');
  const playheads = document.querySelectorAll('.playhead'), screen = document.querySelector('.screen');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const pct = s => (s / LENGTH * 100).toFixed(3) + '%';
  for (const [start, end] of cues) {
    for (const lane of [laneVideo, laneSub]) {
      const b = document.createElement('span'); b.className = 'block'; b.style.left = pct(start); b.style.width = pct(end - start); lane.prepend(b);
    }
  }
  const mark = document.createElement('span'); mark.className = 'mark'; mark.style.left = pct(IMPACT); laneVideo.append(mark);
  let shown = -1, frame = 0, tween = 0;
  const arabic = () => window.SubSyncerUI?.locale === 'ar';
  const render = () => {
    const delay = Number(slider.value), ar = arabic(), synced = Math.abs(delay) < 0.05;
    const n = new Intl.NumberFormat(ar ? 'ar-u-nu-latn' : 'en', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Math.abs(delay));
    const label = synced ? (ar ? 'متزامنة' : 'In sync') : ar ? (delay > 0 ? 'متأخرة ' : 'مبكرة ') + n + ' ث' : n + 's ' + (delay > 0 ? 'late' : 'early');
    laneSub.style.transform = `translateX(${(delay / LENGTH * 100).toFixed(3)}%)`;
    state.textContent = label; state.classList.toggle('is-synced', synced); screen?.closest('.theatre')?.classList.toggle('is-synced', synced);
    value.textContent = (delay > 0 ? '+' : delay < 0 ? '−' : '') + n + (ar ? ' ث' : 's');
    slider.setAttribute('aria-label', ar ? 'تأخير الترجمة' : 'Subtitle delay'); slider.setAttribute('aria-valuetext', label);
    shown = -2; tick(false);
  };
  // The cue on screen is the one whose shifted window holds the film's current time.
  function tick(loop = true) {
    const t = video.currentTime || 0, delay = Number(slider.value), ar = arabic();
    let index = -1;
    cues.forEach(([s, e], i) => { const a = s + delay, b = e + delay; if ((t >= a && t < b) || (t + LENGTH >= a && t + LENGTH < b) || (t - LENGTH >= a && t - LENGTH < b)) index = i; });
    if (index !== shown) {
      shown = index;
      if (index >= 0) { cueEl.textContent = cues[index][ar ? 3 : 2]; cueEl.dir = ar ? 'rtl' : 'ltr'; cueEl.lang = ar ? 'ar' : 'en'; }
      cueEl.classList.toggle('is-on', index >= 0);
    }
    const x = (t / LENGTH);
    playheads.forEach(p => { p.style.transform = `translateX(${(x * p.parentElement.clientWidth).toFixed(1)}px)`; });
    if (loop) frame = requestAnimationFrame(tick);
  }
  const run = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(tick); };
  const stop = () => { cancelAnimationFrame(frame); frame = 0; };
  video.addEventListener('play', run); video.addEventListener('pause', stop); video.addEventListener('seeked', () => tick(false));
  // Match timing glides the subtitles back onto the frame.
  const glide = target => {
    cancelAnimationFrame(tween);
    const from = Number(slider.value), began = performance.now(), span = reduced.matches ? 0 : 700;
    const ease = p => p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
    const step = now => {
      const p = span ? Math.min(1, (now - began) / span) : 1;
      slider.value = String(Math.round((from + (target - from) * ease(p)) * 10) / 10); render();
      if (p < 1) tween = requestAnimationFrame(step);
    };
    tween = requestAnimationFrame(step);
  };
  slider.addEventListener('input', () => { cancelAnimationFrame(tween); render(); });
  document.getElementById('match-timing').addEventListener('click', () => glide(0));
  document.getElementById('shift-timing').addEventListener('click', () => {
    const size = 1.5 + Math.random() * 2; glide(Math.round((Math.random() < .5 ? -size : size) * 10) / 10);
  });
  window.addEventListener('subsyncer:locale', render);
  // The screen leans toward the pointer; touch and reduced motion keep it still.
  const stage = document.querySelector('.stage3d');
  // Eased every frame toward the pointer, so the tilt never restarts mid-move.
  if (matchMedia('(hover: hover) and (pointer: fine)').matches) {
    const rest = { x: 5, y: -16 }, aim = { ...rest }, now = { ...rest };
    let tiltFrame = 0;
    const tilt = () => {
      now.x += (aim.x - now.x) * 0.12; now.y += (aim.y - now.y) * 0.12;
      screen.style.transform = `rotateY(${now.y.toFixed(2)}deg) rotateX(${now.x.toFixed(2)}deg)`;
      tiltFrame = Math.abs(aim.x - now.x) + Math.abs(aim.y - now.y) > 0.02 ? requestAnimationFrame(tilt) : 0;
    };
    const go = () => { if (!tiltFrame) tiltFrame = requestAnimationFrame(tilt); };
    const theatre = document.querySelector('.theatre');
    theatre.addEventListener('pointermove', e => {
      if (reduced.matches) return;
      const r = stage.getBoundingClientRect(), px = (e.clientX - r.left) / r.width - .5, py = (e.clientY - r.top) / r.height - .5;
      aim.y = rest.y + px * 18; aim.x = rest.x - py * 8; go();
    });
    theatre.addEventListener('pointerleave', () => { aim.x = rest.x; aim.y = rest.y; go(); });
  }
  render();
})();

// Before you press play: each card's interface does its one job on a loop, only while on screen.
(() => {
  const cards = document.querySelectorAll('.play-ui');
  if (!cards.length) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const ar = () => window.SubSyncerUI?.locale === 'ar';
  const sources = [
    ['SubDL', '/providers/subdl.png?v=1.5.5'], ['SubSource', '/providers/subsource.png?v=1.5.5'],
    ['OpenSubtitles', '/providers/opensubtitles.svg?v=1.6.1'], ['Wyzie', '/providers/wyzie.png?v=1.5.5'],
  ];
  const phrase = name => ar() ? `الصق مفتاح ${name}…` : `Paste your ${name} key…`;
  const [keyCard, syncCard, aiCard] = cards;
  const typing = keyCard.querySelector('[data-typing]'), icon = keyCard.querySelector('[data-typing-icon]'), chips = keyCard.querySelectorAll('.ui-chips span');
  const menu = aiCard.querySelectorAll('.ui-menu>span');
  let source = 0, chars = 0, beat = 0, item = 0, timer = 0, visible = false;
  const still = () => {
    typing.textContent = phrase(sources[0][0]); syncCard.classList.add('is-live');
    menu.forEach((m, i) => m.classList.toggle('is-on', i === 0));
  };
  const step = () => {
    timer = 0;
    if (!visible || document.hidden || reduced.matches) return;
    const text = phrase(sources[source][0]);
    if (chars < text.length) { chars++; typing.textContent = text.slice(0, chars); timer = setTimeout(step, 45); return; }
    // A full phrase is a beat: the result is picked, the menu moves on, then the next source.
    beat++;
    syncCard.classList.toggle('is-live', beat % 2 === 1);
    item = (item + 1) % 4; menu.forEach((m, i) => m.classList.toggle('is-on', i === item));
    timer = setTimeout(() => {
      source = (source + 1) % sources.length; chars = 0;
      icon.src = sources[source][1]; chips.forEach((c, i) => c.classList.toggle('is-on', i === source));
      step();
    }, 1500);
  };
  const sync = () => { clearTimeout(timer); timer = 0; if (reduced.matches) still(); else if (visible) step(); };
  new IntersectionObserver(entries => { visible = entries.some(e => e.isIntersecting); sync(); }).observe(document.querySelector('.play-cards'));
  document.addEventListener('visibilitychange', sync);
  reduced.addEventListener('change', sync);
  window.addEventListener('subsyncer:locale', () => { chars = 0; typing.textContent = phrase(sources[source][0]); sync(); });
  still();
})();
