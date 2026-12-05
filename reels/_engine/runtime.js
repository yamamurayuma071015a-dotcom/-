// Deterministic animation runtime: window.seek(t) puts every element in its state at time t (seconds).
const TL = window.TL;
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const easeOut = x => 1 - Math.pow(1 - clamp(x), 3);
const backOut = x => { x = clamp(x); const c1 = 1.9, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };
const anims = {
  pop:    u => ({ o: clamp(u / 0.12), tf: `scale(${0.55 + 0.45 * backOut(u / 0.32)})` }),
  fadeUp: u => ({ o: clamp(u / 0.22), tf: `translateY(${(1 - easeOut(u / 0.35)) * 50}px)` }),
  slideL: u => ({ o: clamp(u / 0.18), tf: `translateX(${(1 - easeOut(u / 0.32)) * -140}px)` }),
  stamp:  u => { const k = clamp(u / 0.16), s = 2.1 - 1.1 * k * k;
                 const sh = u > 0.16 && u < 0.36 ? Math.sin(u * 90) * 6 * (1 - (u - 0.16) / 0.2) : 0;
                 return { o: clamp(u / 0.06), tf: `translate(${sh}px,0) scale(${u < 0.16 ? s : 1})` }; },
  tick:   u => ({ o: clamp(u / 0.08), tf: `scale(${0.3 + 0.7 * backOut(u / 0.25)})` }),
};
const els = [...document.querySelectorAll('[data-t0]')].map(el => ({ el, t0: parseFloat(el.dataset.t0), anim: el.dataset.anim }));
const hls = [...document.querySelectorAll('[data-hl]')].map(el => ({ el, t0: parseFloat(el.dataset.hl) }));
const SC = Object.fromEntries(TL.scenes.map(s => [s.name, s]));
const scenes = [...document.querySelectorAll('.scene')].map(el => ({ el, s: SC[el.dataset.scene] }));
const lastScene = TL.scenes[TL.scenes.length - 1].name;
const chunks = TL.lines.flatMap(l => l.chunks);
const subbox = document.getElementById('subbox');
let lastSub = null;

window.seek = function (t) {
  document.getElementById('grid').style.transform = `translate(${(t * 6) % 90}px, ${(t * 9) % 90}px)`;
  document.getElementById('b1').style.transform = `translate(${Math.sin(t * 0.35) * 80}px, ${Math.cos(t * 0.27) * 60}px)`;
  document.getElementById('b2').style.transform = `translate(${Math.cos(t * 0.3) * 70}px, ${Math.sin(t * 0.22) * 90}px)`;
  document.getElementById('prog').style.width = (1080 * clamp(t / TL.total)) + 'px';
  for (const { el, s } of scenes) {
    const tin = t - s.start, tout = s.end - t;
    let o = 0, tf = '';
    if (tin >= 0 && tout > -0.001) {
      o = Math.min(s.start === 0 ? 1 : clamp(tin / 0.18), s.name === lastScene ? 1 : clamp(tout / 0.14));
      tf = `scale(${1 + 0.02 * clamp(tin / Math.max(1, s.end - s.start))}) translateY(${s.start === 0 ? 0 : (1 - easeOut(tin / 0.3)) * 30}px)`;
    }
    el.style.opacity = o; el.style.transform = tf; el.style.display = o > 0 ? 'block' : 'none';
  }
  for (const { el, t0, anim } of els) {
    const u = t - t0;
    if (u < 0) { el.style.opacity = 0; continue; }
    const r = anims[anim](u); el.style.opacity = r.o; el.style.transform = r.tf;
  }
  for (const { el, t0 } of hls) {
    const on = t >= t0;
    el.style.borderColor = on ? 'var(--red)' : 'transparent';
    const tag = el.querySelector('.tag'); if (tag) tag.style.opacity = on ? 1 : 0;
    el.style.transform = on ? `scale(${1 + 0.05 * Math.sin(clamp((t - t0) / 0.3) * Math.PI)})` : '';
  }
  let cur = null;
  for (let i = 0; i < chunks.length; i++) {
    const next = chunks[i + 1];
    if (t >= chunks[i].start - 0.05 && (!next || t < next.start - 0.05)) { cur = chunks[i]; break; }
  }
  if (cur) {
    if (cur !== lastSub) {
      subbox.innerHTML = cur.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\[\[(.+?)\]\]/g, '<em>$1</em>');
      lastSub = cur;
    }
    const u = t - (cur.start - 0.05);
    subbox.style.opacity = clamp(u / 0.08);
    subbox.style.transform = `scale(${0.94 + 0.06 * easeOut(u / 0.14)})`;
  } else subbox.style.opacity = 0;
};
window.READY = true;
